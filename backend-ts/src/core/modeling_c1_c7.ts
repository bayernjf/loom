import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit } from './audit.js';

type Actor = { id: string; roles: string[] };

function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

function pyList(values: string[]): string {
  return `[${values.map((value) => `'${value}'`).join(', ')}]`;
}

async function knobNumber(
  client: { query: Pool['query'] },
  key: string,
  fallback: number,
): Promise<number> {
  const result = await client.query<{ value: unknown }>(
    'SELECT value FROM config_items WHERE key = $1',
    [key],
  );
  const raw = result.rows[0]?.value;
  if (raw === undefined || raw === null) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export interface CategoryCandidate {
  category_id: string;
  conf: number;
}

export interface C1RecognitionResult {
  record_id: string;
  conf: number;
  industry: string;
  branch: string;
  top_gap: number | null;
  intake_status: string;
  todo_id: string | null;
}

export async function submitC1Recognition(
  pool: Pool,
  intakeId: string,
  body: {
    signals: Record<string, number>;
    candidates: CategoryCandidate[];
    industry?: string | null | undefined;
    category_pending_id?: string | null | undefined;
    actor: Actor;
  },
): Promise<C1RecognitionResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const intakeResult = await client.query<{
      intake_id: string;
      tenant_id: string;
      status: string;
      profile: Record<string, unknown>;
      category_pending_id: string | null;
    }>(
      `SELECT intake_id, tenant_id, status, profile, category_pending_id
         FROM product_intake_applications WHERE intake_id = $1 FOR UPDATE`,
      [intakeId],
    );
    const intake = intakeResult.rows[0];
    if (!intake) throw new AppError(404, 'intake not found');
    if (intake.status !== 'ai_recognizing') {
      throw new AppError(
        409,
        `C1 recognition only allowed in ai_recognizing, current ${intake.status}`,
      );
    }
    const weightsRows = await client.query<{ signal: string; weight: number }>(
      `SELECT signal, weight FROM c1_signal_weights WHERE enabled = TRUE`,
    );
    const weights: Record<string, number> = {};
    for (const row of weightsRows.rows) weights[row.signal] = Number(row.weight);
    const total = round4(Object.values(weights).reduce((sum, value) => sum + value, 0));
    if (total !== 1.0) {
      throw new AppError(
        422,
        `enabled signal weights must sum to 1.0 exactly, got ${String(total)}`,
      );
    }
    const missing = Object.keys(weights)
      .filter((key) => !(key in body.signals))
      .sort();
    if (missing.length) {
      throw new AppError(422, `missing scores for enabled signals: ${pyList(missing)}`);
    }
    let conf = 0;
    for (const [signal, weight] of Object.entries(weights)) {
      conf += weight * Number(body.signals[signal]);
    }
    conf = round4(conf);

    const industries = await client.query<{
      industry: string;
      keywords: string[];
      threshold: number;
      sensitive: boolean;
      enabled: boolean;
      is_default: boolean;
    }>(
      `SELECT industry, keywords, threshold, sensitive, enabled, is_default
         FROM c1_industry_thresholds WHERE enabled = TRUE`,
    );
    const rows = industries.rows;
    const byName = new Map(rows.map((row) => [row.industry, row]));
    let industryRow = body.industry ? byName.get(body.industry) ?? null : null;
    if (!industryRow) {
      const haystack = Object.values(intake.profile ?? {})
        .map((value) => String(value))
        .join(' ')
        .toLowerCase();
      for (const row of rows) {
        if (row.is_default) continue;
        const keywords = Array.isArray(row.keywords) ? row.keywords : [];
        if (keywords.some((keyword) => haystack.includes(String(keyword).toLowerCase()))) {
          industryRow = row;
          break;
        }
      }
    }
    if (!industryRow) {
      industryRow = rows.find((row) => row.is_default) ?? null;
    }
    if (!industryRow) {
      throw new AppError(422, 'default industry threshold tier is missing (Q7 requires general)');
    }
    const coldFloor = await knobNumber(client, 'c1.cold_start_floor', 0.6);
    const topGapLine = await knobNumber(client, 'c1.mid_confidence_top_gap', 0.1);
    const ranked = body.candidates
      .map((candidate) => Number(candidate.conf))
      .sort((a, b) => b - a);
    let topGap: number | null = null;
    let contradiction = false;
    if (ranked.length >= 2) {
      topGap = round4(ranked[0]! - ranked[1]!);
      contradiction = topGap < topGapLine;
    }
    let branch: string;
    if (conf < coldFloor) branch = 'cold_start';
    else if (conf < Number(industryRow.threshold) || contradiction) branch = 'ops_assist';
    else branch = 'direct_approve';

    const recordId = randomUUID();
    const candidatesJson = body.candidates.map((candidate) => ({
      category_id: candidate.category_id,
      conf: candidate.conf,
    }));
    await client.query(
      `INSERT INTO c1_records
         (record_id, tenant_id, intake_id, signals, conf, industry, branch,
          top_candidates, top_gap, created_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8::jsonb, $9, now())`,
      [
        recordId,
        intake.tenant_id,
        intakeId,
        JSON.stringify(body.signals),
        conf,
        industryRow.industry,
        branch,
        JSON.stringify(candidatesJson),
        topGap,
      ],
    );
    let status = intake.status;
    let todoId: string | null = null;
    let categoryPendingId = intake.category_pending_id;
    if (branch === 'direct_approve') {
      status = 'submitted';
    } else if (branch === 'ops_assist') {
      status = 'pending_confirm';
      const slaHours = await knobNumber(client, 'c1.ops_assist_sla_hours', 72);
      const todoRes = await client.query<{ todo_id: string }>(
        `INSERT INTO ops_todos
           (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role,
            detail, due_at, created_at)
         VALUES (gen_random_uuid(), $1, 'ops_assist_category', 'product_intake_application',
                 $2, 'open', 'operations', $3::jsonb, $4, now())
         RETURNING todo_id`,
        [
          intake.tenant_id,
          intakeId,
          JSON.stringify({
            record_id: recordId,
            conf,
            top_candidates: candidatesJson,
            reason: conf < Number(industryRow.threshold) ? 'mid_confidence' : 'contradiction',
          }),
          new Date(Date.now() + slaHours * 3600 * 1000),
        ],
      );
      todoId = todoRes.rows[0]!.todo_id;
    } else {
      if (!body.category_pending_id) {
        throw new AppError(422, 'cold_start branch requires a B2 category_pending_id');
      }
      categoryPendingId = body.category_pending_id;
      status = 'category_creating';
    }
    await client.query(
      `UPDATE product_intake_applications
          SET status = $2, category_pending_id = $3 WHERE intake_id = $1`,
      [intakeId, status, categoryPendingId],
    );
    await appendAudit(client, {
      tenantId: intake.tenant_id,
      actorId: body.actor.id,
      actorRoles: body.actor.roles,
      action: 'c1.recognize',
      entityType: 'product_intake_application',
      entityId: intakeId,
      detail: {
        record_id: recordId,
        conf,
        industry: industryRow.industry,
        branch,
        to: status,
      },
      via: 'declared',
    });
    await client.query('COMMIT');
    return {
      record_id: recordId,
      conf,
      industry: industryRow.industry,
      branch,
      top_gap: topGap,
      intake_status: status,
      todo_id: todoId,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface C7Proposal {
  field_name?: string;
  definition?: string | null;
  source_route?: string | null;
  confidence?: number | null;
  fid?: string;
  [key: string]: unknown;
}

export async function resolveC7(
  pool: Pool,
  intakeId: string,
  body: {
    category_id: string;
    required_fids: string[];
    l4_proposals: C7Proposal[];
    actor: Actor;
  },
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const intakeResult = await client.query<{ intake_id: string; tenant_id: string }>(
      `SELECT intake_id, tenant_id FROM product_intake_applications WHERE intake_id = $1`,
      [intakeId],
    );
    const intake = intakeResult.rows[0];
    if (!intake) throw new AppError(404, 'intake not found');
    const categoryResult = await client.query<{
      category_id: string;
      parent_id: string | null;
    }>(
      `SELECT category_id, parent_id FROM g1_categories WHERE category_id = $1`,
      [body.category_id],
    );
    const category = categoryResult.rows[0];
    if (!category) throw new AppError(404, 'category not found');
    for (const proposal of body.l4_proposals) {
      if (proposal.fid === '-') {
        throw new AppError(422, "Layer4 proposal must not carry fid:'-' (Q68)");
      }
      if (!proposal.field_name) {
        throw new AppError(422, 'Layer4 proposal requires field_name');
      }
    }
    let layer: number;
    let fieldList: unknown[];
    let detail: Record<string, unknown>;
    const own = await client.query<{ field_list: unknown; status: string }>(
      `SELECT field_list, status FROM g1_category_templates WHERE category_id = $1`,
      [body.category_id],
    );
    const ownRow = own.rows[0];
    if (ownRow && ownRow.status === 'approved') {
      layer = 1;
      fieldList = Array.isArray(ownRow.field_list) ? [...(ownRow.field_list as unknown[])] : [];
      detail = { via: 'cache' };
    } else {
      const siblingParams: unknown[] = [body.category_id];
      let siblingSql = `SELECT c.category_id, c.product_count, t.status, t.field_list
                          FROM g1_categories c
                          JOIN g1_category_templates t ON t.category_id = c.category_id
                         WHERE t.status = 'approved' AND c.category_id != $1`;
      if (category.parent_id === null) {
        siblingSql += ' AND c.parent_id IS NULL';
      } else {
        siblingParams.push(category.parent_id);
        siblingSql += ' AND c.parent_id = $2';
      }
      siblingSql += ' ORDER BY c.created_at';
      const siblings = (
        await client.query<{
          category_id: string;
          product_count: number;
          status: string;
          field_list: unknown;
        }>(siblingSql, siblingParams)
      ).rows;
      const chosen = siblings.length
        ? siblings.reduce((best, item) =>
            Number(item.product_count) > Number(best.product_count) ? item : best,
          )
        : null;
      if (chosen) {
        layer = 2;
        fieldList = Array.isArray(chosen.field_list) ? [...(chosen.field_list as unknown[])] : [];
        detail = { via: 'sibling', inherited_from: chosen.category_id };
      } else {
        const active = await client.query<{ fid: string }>(
          `SELECT fid FROM g2_fields WHERE status = 'active'`,
        );
        const activeFids = active.rows.map((row) => row.fid);
        const activeSet = new Set(activeFids);
        for (const fid of body.required_fids) {
          if (!fid || fid === '-') {
            throw new AppError(
              422,
              `illegal fid '${fid}': every field must carry a real G2 fid`,
            );
          }
        }
        const matched = body.required_fids.filter((fid) => activeSet.has(fid));
        const ratio = body.required_fids.length
          ? round4(matched.length / body.required_fids.length)
          : 1.0;
        const floor = await knobNumber(client, 'c1.layer3_coverage_floor', 0.6);
        if (ratio >= floor) {
          layer = 3;
          fieldList = matched;
          detail = { via: 'g2_pick', coverage: ratio };
        } else {
          const candidateIds: string[] = [];
          const dueDays = await knobNumber(client, 'fieldpool.candidate_gate_sla_days', 7);
          const dueAt = new Date(Date.now() + dueDays * 86400 * 1000);
          for (const proposal of body.l4_proposals) {
            const fieldName = String(proposal.field_name);
            const existing = await client.query<{ candidate_id: string }>(
              `SELECT candidate_id FROM g2_field_candidates
                WHERE source_layer = 'c7_layer4' AND field_name = $1 LIMIT 1`,
              [fieldName],
            );
            if (existing.rows[0]) {
              candidateIds.push(existing.rows[0].candidate_id);
              continue;
            }
            const candidateId = randomUUID();
            await client.query(
              `INSERT INTO g2_field_candidates
                 (candidate_id, tenant_id, field_name, definition, source_layer, source_route,
                  confidence, dup, status, created_at)
               VALUES ($1, $2, $3, $4, 'c7_layer4', $5, $6, FALSE, 'pending_gate', now())`,
              [
                candidateId,
                intake.tenant_id,
                fieldName,
                proposal.definition ?? null,
                proposal.source_route ?? null,
                proposal.confidence ?? null,
              ],
            );
            await client.query(
              `INSERT INTO ops_todos
                 (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role,
                  detail, due_at, created_at)
               VALUES (gen_random_uuid(), $1, 'field_candidate_gate', 'g2_field_candidate',
                       $2, 'open', 'dictionary_admin', $3::jsonb, $4, now())`,
              [
                intake.tenant_id,
                candidateId,
                JSON.stringify({
                  field_name: fieldName,
                  source_layer: 'c7_layer4',
                  source_route: proposal.source_route ?? null,
                  confidence: proposal.confidence ?? null,
                  intake_id: intakeId,
                }),
                dueAt,
              ],
            );
            candidateIds.push(candidateId);
          }
          layer = 4;
          fieldList = [...matched, ...candidateIds.map((id) => ({ candidate_id: id }))];
          detail = { via: 'llm_new', coverage: ratio, candidate_ids: candidateIds };
        }
      }
    }
    const runId = randomUUID();
    await client.query(
      `INSERT INTO c7_runs
         (run_id, tenant_id, intake_id, category_id, layer, field_list, detail, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, now())`,
      [
        runId,
        intake.tenant_id,
        intakeId,
        body.category_id,
        layer,
        JSON.stringify(fieldList),
        JSON.stringify(detail),
      ],
    );
    await appendAudit(client, {
      tenantId: intake.tenant_id,
      actorId: body.actor.id,
      actorRoles: body.actor.roles,
      action: 'c7.run',
      entityType: 'product_intake_application',
      entityId: intakeId,
      detail: { layer, category_id: body.category_id },
      via: 'declared',
    });
    await client.query('COMMIT');
    const candidateIds = Array.isArray(detail.candidate_ids)
      ? (detail.candidate_ids as string[])
      : [];
    return { run_id: runId, layer, field_list: fieldList, candidate_ids: candidateIds };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
