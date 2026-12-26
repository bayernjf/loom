import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';

type Actor = { id: string; roles: string[] };

export interface DimensionInput {
  field_name: string;
  role: string;
  source_route: string;
  confidence: number;
  source_ref?: string | null | undefined;
  fid?: string | null | undefined;
  similarity?: number | null | undefined;
  related_fid?: string | null | undefined;
  definition?: string | null | undefined;
}

async function knob(client: PoolClient, key: string, fallback: number): Promise<number> {
  const result = await client.query<{ value: unknown }>(
    `SELECT value FROM config_items WHERE key = $1`,
    [key],
  );
  if (result.rows.length === 0) return fallback;
  const value = Number(result.rows[0]!.value);
  return Number.isFinite(value) ? value : fallback;
}

interface StoredDim extends DimensionInput {
  fid: string | null;
  candidate_id: string | null;
  needs_detail: boolean;
  dup: boolean;
  status: string;
  sort_order: number;
  dimension_id: string;
}

function dimView(dim: {
  dimension_id: string;
  role: string;
  source_route: string;
  source_ref: string;
  field_name: string;
  definition: string | null;
  fid: string | null;
  candidate_id: string | null;
  confidence: number;
  needs_detail: boolean;
  dup: boolean;
  related_fid: string | null;
  status: string;
  sort_order: number;
}) {
  return {
    dimension_id: dim.dimension_id,
    role: dim.role,
    source_route: dim.source_route,
    source_ref: dim.source_ref,
    field_name: dim.field_name,
    definition: dim.definition,
    fid: dim.fid,
    candidate_id: dim.candidate_id,
    confidence: dim.confidence,
    needs_detail: dim.needs_detail,
    dup: dim.dup,
    related_fid: dim.related_fid,
    status: dim.status,
    sort_order: dim.sort_order,
  };
}

export async function submitFieldPool(
  pool: Pool,
  productSpaceId: string,
  body: {
    dimensions: DimensionInput[];
    target_atom_min?: number | null | undefined;
    target_atom_max?: number | null | undefined;
  },
  actor: Actor,
  via: CredentialVia,
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const psResult = await client.query<{
      tenant_id: string;
      sensitive_industry: boolean;
    }>(
      `SELECT tenant_id, sensitive_industry FROM product_spaces WHERE product_space_id = $1`,
      [productSpaceId],
    );
    const ps = psResult.rows[0];
    if (!ps) throw new AppError(404, 'product space not found');

    const existingResult = await client.query<{
      pool_id: string;
      gate: string;
    }>(
      `SELECT pool_id, gate FROM field_pools
        WHERE product_space_id = $1 ORDER BY created_at ASC LIMIT 1`,
      [productSpaceId],
    );
    const existing = existingResult.rows[0];
    if (existing && existing.gate !== 'rejected') {
      throw new AppError(
        409,
        `FieldPool is ${existing.gate}; only rejected pools may be resubmitted`,
      );
    }

    const min =
      body.target_atom_min ?? (await knob(client, 'fieldpool.target_atom_min', 15));
    const max =
      body.target_atom_max ?? (await knob(client, 'fieldpool.target_atom_max', 30));
    if (min > max) {
      throw new AppError(409, 'target_atom_min must be <= target_atom_max');
    }

    const routes = await client.query<{ route: string }>(
      `SELECT route FROM fp_source_routes WHERE enabled = TRUE`,
    );
    const enabledRoutes = new Set(routes.rows.map((row) => row.route));
    const fields = await client.query<{ fid: string }>(
      `SELECT fid FROM g2_fields WHERE status = 'active'`,
    );
    const activeFids = new Set(fields.rows.map((row) => row.fid));
    const needsDetailConf = await knob(client, 'fieldpool.needs_detail_conf', 0.85);
    const dupLine = await knob(client, 'fieldpool.dup_similarity_line', 0.9);
    const dimMin = await knob(client, 'fieldpool.dim_min', 3);
    const dimMax = await knob(client, 'fieldpool.dim_max', 8);

    const violations: string[] = [];
    const marked = body.dimensions.map((input) => {
      const dim: StoredDim = {
        ...input,
        fid: input.fid ?? null,
        candidate_id: null,
        needs_detail: input.confidence < needsDetailConf,
        dup: input.similarity !== null && input.similarity !== undefined && input.similarity >= dupLine,
        status: 'selected',
        sort_order: 0,
        dimension_id: '',
      };
      return dim;
    });
    for (const dim of marked) {
      if (!['product_attribute', 'risk_control'].includes(dim.role)) {
        violations.push('unknown_role');
      }
      if (!enabledRoutes.has(dim.source_route)) violations.push('unknown_route');
      if (!(dim.source_ref ?? '').trim()) violations.push('missing_evidence');
      if (dim.fid !== null && !activeFids.has(dim.fid)) violations.push('illegal_fid');
    }
    const ordered = [...marked].sort((a, b) => b.confidence - a.confidence);
    const selected = ordered.slice(0, dimMax);
    const backup = ordered.slice(dimMax);
    const selectedRoles = new Set(selected.map((dim) => dim.role));
    if (!selectedRoles.has('product_attribute')) violations.push('missing_product_attribute');
    if (ps.sensitive_industry && !selectedRoles.has('risk_control')) {
      violations.push('missing_risk_control');
    }
    if (selected.length < dimMin) violations.push('below_min');
    const compliant = violations.length === 0;

    let poolId: string;
    if (!existing) {
      poolId = randomUUID();
      await client.query(
        `INSERT INTO field_pools
           (pool_id, tenant_id, product_space_id, gate, compliant, violations,
            target_atom_min, target_atom_max, submitted_by, created_at)
         VALUES ($1, $2, $3, 'pending_gate', $4, $5::jsonb, $6, $7, $8, now())`,
        [
          poolId,
          ps.tenant_id,
          productSpaceId,
          compliant,
          JSON.stringify(violations),
          min,
          max,
          actor.id,
        ],
      );
    } else {
      poolId = existing.pool_id;
      await client.query('DELETE FROM fp_dimensions WHERE pool_id = $1', [poolId]);
      await client.query(
        `UPDATE field_pools
            SET gate = 'pending_gate', compliant = $2, violations = $3::jsonb,
                target_atom_min = $4, target_atom_max = $5, submitted_by = $6,
                decided_by = NULL, reject_reason = NULL, decided_at = NULL
          WHERE pool_id = $1`,
        [poolId, compliant, JSON.stringify(violations), min, max, actor.id],
      );
    }

    const slaDays = await knob(client, 'fieldpool.candidate_gate_sla_days', 7);
    const persist = async (items: StoredDim[], status: string) => {
      for (let order = 0; order < items.length; order += 1) {
        const dim = items[order]!;
        let candidateId: string | null = null;
        let fid = dim.fid;
        if (fid === null) {
          const existingCandidate = await client.query<{
            candidate_id: string;
            status: string;
          }>(
            `SELECT candidate_id, status FROM g2_field_candidates
              WHERE source_layer = 'wf02_dim_source' AND field_name = $1
              ORDER BY created_at ASC LIMIT 1`,
            [dim.field_name],
          );
          if (existingCandidate.rows[0]) {
            candidateId = existingCandidate.rows[0].candidate_id;
            if (existingCandidate.rows[0].status === 'approved') {
              const promoted = await client.query<{ fid: string }>(
                `SELECT fid FROM g2_fields
                  WHERE field_name = $1 AND status = 'active'
                  ORDER BY fid ASC LIMIT 1`,
                [dim.field_name],
              );
              if (promoted.rows[0]) fid = promoted.rows[0].fid;
            }
          } else {
            candidateId = randomUUID();
            await client.query(
              `INSERT INTO g2_field_candidates
                 (candidate_id, tenant_id, field_name, definition, source_layer,
                  source_route, confidence, dup, related_fid, status, created_at)
               VALUES ($1, $2, $3, $4, 'wf02_dim_source', $5, $6, $7, $8,
                       'pending_gate', now())`,
              [
                candidateId,
                ps.tenant_id,
                dim.field_name,
                dim.definition ?? null,
                dim.source_route,
                dim.confidence,
                dim.dup,
                dim.related_fid ?? null,
              ],
            );
            const openTodo = await client.query(
              `SELECT 1 FROM ops_todos
                WHERE todo_type = 'field_candidate_gate'
                  AND entity_type = 'g2_field_candidate'
                  AND entity_id = $1 AND status = 'open' LIMIT 1`,
              [candidateId],
            );
            if (openTodo.rows.length === 0) {
              await client.query(
                `INSERT INTO ops_todos
                   (todo_id, tenant_id, todo_type, entity_type, entity_id, status,
                    assignee_role, detail, due_at, created_at)
                 VALUES ($1, $2, 'field_candidate_gate', 'g2_field_candidate', $3,
                         'open', 'dictionary_admin', $4::jsonb, $5, now())`,
                [
                  randomUUID(),
                  ps.tenant_id,
                  candidateId,
                  JSON.stringify({
                    field_name: dim.field_name,
                    source_layer: 'wf02_dim_source',
                    source_route: dim.source_route,
                  }),
                  new Date(Date.now() + slaDays * 86400 * 1000),
                ],
              );
            }
          }
        }
        const dimensionId = randomUUID();
        await client.query(
          `INSERT INTO fp_dimensions
             (dimension_id, pool_id, role, source_route, source_ref, field_name,
              definition, fid, candidate_id, confidence, needs_detail, dup,
              related_fid, status, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [
            dimensionId,
            poolId,
            dim.role,
            dim.source_route,
            dim.source_ref ?? '',
            dim.field_name,
            dim.definition ?? null,
            fid,
            candidateId,
            dim.confidence,
            dim.needs_detail,
            dim.dup,
            dim.related_fid ?? null,
            status,
            order,
          ],
        );
      }
    };
    await persist(selected, 'selected');
    await persist(backup, 'backup');

    await appendAudit(client, {
      tenantId: ps.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'fp.plan_submit',
      entityType: 'field_pool',
      entityId: poolId,
      detail: {
        selected: selected.length,
        backup: backup.length,
        violations,
        sensitive: Boolean(ps.sensitive_industry),
      },
      via,
    });

    const dims = await client.query<{
      dimension_id: string;
      role: string;
      source_route: string;
      source_ref: string;
      field_name: string;
      definition: string | null;
      fid: string | null;
      candidate_id: string | null;
      confidence: number;
      needs_detail: boolean;
      dup: boolean;
      related_fid: string | null;
      status: string;
      sort_order: number;
    }>(
      `SELECT dimension_id, role, source_route, source_ref, field_name, definition,
              fid, candidate_id, confidence, needs_detail, dup, related_fid, status,
              sort_order
         FROM fp_dimensions WHERE pool_id = $1 ORDER BY status, sort_order`,
      [poolId],
    );
    await client.query('COMMIT');
    return {
      pool_id: poolId,
      product_space_id: productSpaceId,
      gate: 'pending_gate',
      compliant,
      violations,
      target_atom_min: min,
      target_atom_max: max,
      reject_reason: null,
      dimensions: dims.rows.map(dimView),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
