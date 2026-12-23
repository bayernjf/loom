import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import { activeWordlistEntries, evaluateCcr } from './compliance_read.js';
import {
  DETECTOR_COMPLIANCE_WORDLIST,
  goalsIntersect,
  overlapRatio,
  pwcDetectors,
  pwcKnob,
  pwcPrefilterRules,
  scoreCombo,
} from './pwc_rules.js';

type Actor = { id: string; roles: string[] };

interface ComboInput {
  atom_ids: string[];
  goals?: string[] | undefined;
  weight?: number | null | undefined;
  logic_score?: number | null | undefined;
  fit_score?: number | null | undefined;
  strategy_refs?: string[] | undefined;
  structure_refs?: string[] | undefined;
  expression_refs?: string[] | undefined;
}

interface AtomRow {
  atom_id: string;
  tenant_id: string;
  product_space_id: string;
  dimension_id: string | null;
  fid: string | null;
  content: string;
  status: string;
}

interface EvaluatedCombo {
  combo: ComboInput;
  atoms: AtomRow[];
  bans: Array<{ word: string; level: string }>;
  downgrades: Array<{ word: string; level: string }>;
  score: number | null;
  detail: Record<string, unknown>;
  scoreIncomplete: boolean;
  dupOf: string | null;
  isBackup: boolean;
  blocked: boolean;
}

export async function runPwcFunnel(
  pool: Pool,
  productSpaceId: string,
  body: {
    combos: ComboInput[];
    source?: 'ai' | 'manual' | 'hybrid' | undefined;
    batch_size?: number | null | undefined;
  },
  actor: Actor,
  via: CredentialVia,
) {
  const source = body.source ?? 'ai';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const psResult = await client.query<{ tenant_id: string; industry_tag: string | null }>(
      `SELECT tenant_id, industry_tag FROM product_spaces WHERE product_space_id = $1`,
      [productSpaceId],
    );
    const ps = psResult.rows[0];
    if (!ps) throw new AppError(404, 'product space not found');

    const poolResult = await client.query<{ pool_id: string }>(
      `SELECT pool_id FROM field_pools
        WHERE product_space_id = $1 AND gate = 'approved' LIMIT 1`,
      [productSpaceId],
    );
    if (poolResult.rows.length === 0) {
      throw new AppError(409, 'PWC funnel requires an approved FieldPool');
    }

    const batchSize =
      body.batch_size ?? (await pwcKnob(pool, 'pwc.funnel_batch_limit'));
    if (source !== 'manual') {
      let prefilter: Array<[string, boolean]>;
      try {
        prefilter = await pwcPrefilterRules(pool);
      } catch (error) {
        throw new AppError(422, `invalid prefilter config: ${(error as Error).message}`);
      }
      for (const [name, enabled] of prefilter) {
        if (enabled) {
          throw new AppError(
            422,
            `prefilter rule '${name}' enabled but not implemented (Q21 rule data sources 原文未给出，待补)`,
          );
        }
      }
    }
    let detectors: Array<[string, boolean]>;
    try {
      detectors = await pwcDetectors(pool);
    } catch (error) {
      throw new AppError(422, `invalid detector config: ${(error as Error).message}`);
    }
    const enabledDetectors = detectors.filter(([, enabled]) => enabled).map(([name]) => name);
    for (const name of enabledDetectors) {
      if (name !== DETECTOR_COMPLIANCE_WORDLIST) {
        throw new AppError(
          422,
          `detector '${name}' enabled but not implemented (AI channel ships with M10)`,
        );
      }
    }
    const complianceOn = enabledDetectors.includes(DETECTOR_COMPLIANCE_WORDLIST);

    const goalRows = await client.query<{ code: string }>(
      `SELECT code FROM content_goals WHERE status = 'active'`,
    );
    const activeGoals = new Set(goalRows.rows.map((row) => row.code));

    const allAtomIds = [...new Set(body.combos.flatMap((combo) => combo.atom_ids))];
    const atomRows = await client.query<AtomRow>(
      `SELECT atom_id, tenant_id, product_space_id, dimension_id, fid, content, status
         FROM product_atom_instances WHERE atom_id = ANY($1)`,
      [allAtomIds],
    );
    const atomsById = new Map(atomRows.rows.map((row) => [row.atom_id, row]));

    const seenSets = new Set<string>();
    const loaded: Array<{ combo: ComboInput; atoms: AtomRow[] }> = [];
    for (const combo of body.combos) {
      const idSet = new Set(combo.atom_ids);
      if (idSet.size < combo.atom_ids.length) {
        throw new AppError(422, 'combo contains duplicate atoms');
      }
      const key = [...idSet].sort().join('|');
      if (seenSets.has(key)) {
        throw new AppError(422, 'duplicate atom combo within the same funnel run');
      }
      seenSets.add(key);
      const missing = combo.atom_ids.filter((id) => !atomsById.has(id));
      if (missing.length > 0) {
        throw new AppError(422, `atoms not found: ${[...missing].sort().join(',')}`);
      }
      const comboAtoms = combo.atom_ids.map((id) => atomsById.get(id)!);
      for (const atom of comboAtoms) {
        if (atom.product_space_id !== productSpaceId) {
          throw new AppError(422, `atom ${atom.atom_id} belongs to another product space`);
        }
        if (atom.tenant_id !== ps.tenant_id) {
          throw new AppError(422, `atom ${atom.atom_id} belongs to another tenant`);
        }
        if (atom.status !== 'approved') {
          throw new AppError(
            422,
            `atom ${atom.atom_id} is ${atom.status}, only approved atoms are usable`,
          );
        }
      }
      const dims = new Set(
        comboAtoms.map((atom) => atom.dimension_id).filter((dim): dim is string => Boolean(dim)),
      );
      if (dims.size < 2) {
        throw new AppError(422, 'combo must span at least two field dimensions');
      }
      const unknownGoals = (combo.goals ?? []).filter((goal) => !activeGoals.has(goal));
      if (unknownGoals.length > 0) {
        throw new AppError(
          422,
          `unknown or inactive contentGoals: ${unknownGoals.join(',')}`,
        );
      }
      loaded.push({ combo, atoms: comboAtoms });
    }

    const entries = complianceOn
      ? await activeWordlistEntries(pool, ps.industry_tag, new Date())
      : [];

    const readyRows = await client.query<{ pwc_id: string; score: number | null }>(
      `SELECT pwc_id, score FROM condition_packages
        WHERE product_space_id = $1 AND gate_status = 'approved' AND status = 'ready'`,
      [productSpaceId],
    );
    const readyIds = readyRows.rows.map((row) => row.pwc_id);
    const readySets = new Map<string, Set<string>>();
    const keepers = new Map<string, number | null>();
    for (const row of readyRows.rows) {
      readySets.set(row.pwc_id, new Set());
      keepers.set(row.pwc_id, row.score === null ? null : Number(row.score));
    }
    if (readyIds.length > 0) {
      const itemRows = await client.query<{ pwc_id: string; atom_id: string }>(
        `SELECT pwc_id, atom_id FROM pwc_combo_items WHERE pwc_id = ANY($1)`,
        [readyIds],
      );
      for (const item of itemRows.rows) {
        readySets.get(item.pwc_id)?.add(item.atom_id);
      }
    }

    const evaluated: EvaluatedCombo[] = [];
    for (const { combo, atoms } of loaded) {
      let bans: Array<{ word: string; level: string }> = [];
      let downgrades: Array<{ word: string; level: string }> = [];
      if (complianceOn) {
        const textBlob = atoms.map((atom) => atom.content).join(' ');
        const result = evaluateCcr(entries, textBlob);
        bans = result.bans.map((hit) => ({ word: hit.word, level: hit.level }));
        downgrades = result.downgrades.map((hit) => ({ word: hit.word, level: hit.level }));
      }
      const idSet = new Set(atoms.map((atom) => atom.atom_id));
      let maxPid: string | null = null;
      let maxOverlap = 0;
      for (const [pid, other] of readySets.entries()) {
        const ratio = overlapRatio(idSet, other);
        if (maxPid === null || ratio > maxOverlap) {
          maxPid = pid;
          maxOverlap = ratio;
        }
      }
      const outcome = await scoreCombo(pool, {
        logic: combo.logic_score ?? null,
        fit: combo.fit_score ?? null,
        maxPoolOverlap: maxOverlap,
      });
      const dupLine = await pwcKnob(pool, 'pwc.dup_overlap_line');
      const dup = maxOverlap >= dupLine;
      let isBackup = false;
      if (dup && maxPid !== null && outcome.scored) {
        const keeperScore = keepers.get(maxPid);
        isBackup =
          keeperScore !== null &&
          keeperScore !== undefined &&
          outcome.score !== null &&
          outcome.score < keeperScore;
      }
      evaluated.push({
        combo,
        atoms,
        bans,
        downgrades,
        score: outcome.score,
        detail: outcome.detail,
        scoreIncomplete: outcome.needsManualGate,
        dupOf: dup ? maxPid : null,
        isBackup,
        blocked: bans.length > 0,
      });
    }

    const blockedRecs = evaluated.filter((rec) => rec.blocked);
    const scored = evaluated
      .filter((rec) => !rec.blocked && !rec.scoreIncomplete)
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const unscored = evaluated.filter((rec) => !rec.blocked && rec.scoreIncomplete);
    const kept = [...scored, ...unscored].slice(0, batchSize);
    const truncated = scored.length + unscored.length - kept.length;

    const created: Array<Record<string, unknown>> = [];
    for (const rec of [...blockedRecs, ...kept]) {
      const pwcId = randomUUID();
      const combo = rec.combo;
      const compliance = { ban: rec.bans, downgrade: rec.downgrades };
      await client.query(
        `INSERT INTO condition_packages
           (pwc_id, tenant_id, product_space_id, weight, goals, strategy_refs,
            structure_refs, expression_refs, compliance_result, score, score_detail,
            score_incomplete, source, dup_of, is_backup, gate_status, status,
            submitted_by, usage_count, high_reuse, is_hot, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb,
                 $9::jsonb, $10, $11::jsonb, $12, $13, $14, $15, $16, $17, $18,
                 0, false, false, now())`,
        [
          pwcId,
          ps.tenant_id,
          productSpaceId,
          combo.weight ?? null,
          JSON.stringify(combo.goals ?? []),
          JSON.stringify(combo.strategy_refs ?? []),
          JSON.stringify(combo.structure_refs ?? []),
          JSON.stringify(combo.expression_refs ?? []),
          JSON.stringify(compliance),
          rec.score,
          JSON.stringify(rec.detail),
          rec.scoreIncomplete,
          source,
          rec.dupOf,
          rec.isBackup,
          rec.blocked ? 'blocked' : 'pending',
          rec.blocked ? 'blocked' : 'pending_gate',
          actor.id,
        ],
      );
      for (const atom of rec.atoms) {
        await client.query(
          `INSERT INTO pwc_combo_items (item_id, pwc_id, atom_id, dimension_id, fid)
           VALUES ($1, $2, $3, $4, $5)`,
          [randomUUID(), pwcId, atom.atom_id, atom.dimension_id, atom.fid],
        );
      }
      created.push({
        pwc_id: pwcId,
        product_space_id: productSpaceId,
        source,
        goals: combo.goals ?? [],
        weight: combo.weight ?? null,
        compliance,
        score: rec.score,
        score_detail: rec.detail,
        score_incomplete: rec.scoreIncomplete,
        dup_of: rec.dupOf,
        is_backup: rec.isBackup,
        gate_status: rec.blocked ? 'blocked' : 'pending',
        status: rec.blocked ? 'blocked' : 'pending_gate',
        reject_reason: null,
        usage_count: 0,
        high_reuse: false,
        is_hot: false,
        combo_atom_ids: rec.atoms.map((atom) => atom.atom_id),
      });
    }

    await appendAudit(client, {
      tenantId: ps.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'pwc.funnel_run',
      entityType: 'product_space',
      entityId: productSpaceId,
      detail: {
        combos: created.length,
        source,
        blocked: created.filter((pwc) => pwc.gate_status === 'blocked').length,
        batch_size: batchSize,
        truncated,
      },
      via,
    });
    await client.query('COMMIT');
    return created;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export { goalsIntersect };
