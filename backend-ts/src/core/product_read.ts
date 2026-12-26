import type { Pool } from 'pg';

import { AppError } from '../errors.js';

function iso(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

interface FieldPoolRow {
  pool_id: string;
  product_space_id: string;
  gate: string;
  compliant: boolean;
  violations: unknown;
  target_atom_min: number;
  target_atom_max: number;
  reject_reason: string | null;
}

interface DimensionRow {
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
}

export async function getCurrentFieldPool(pool: Pool, productSpaceId: string) {
  const space = await pool.query<{ product_space_id: string }>(
    'SELECT product_space_id FROM product_spaces WHERE product_space_id = $1',
    [productSpaceId],
  );
  if (space.rows.length === 0) throw new AppError(404, 'product space not found');
  const result = await pool.query<FieldPoolRow>(
    `SELECT pool_id, product_space_id, gate, compliant, violations,
            target_atom_min, target_atom_max, reject_reason
       FROM field_pools
      WHERE product_space_id = $1
      LIMIT 1`,
    [productSpaceId],
  );
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'field pool not found');
  const dims = await pool.query<DimensionRow>(
    `SELECT dimension_id, role, source_route, source_ref, field_name, definition,
            fid, candidate_id, confidence, needs_detail, dup, related_fid, status, sort_order
       FROM fp_dimensions
      WHERE pool_id = $1
      ORDER BY status, sort_order`,
    [row.pool_id],
  );
  return {
    pool_id: row.pool_id,
    product_space_id: row.product_space_id,
    gate: row.gate,
    compliant: row.compliant,
    violations: row.violations,
    target_atom_min: row.target_atom_min,
    target_atom_max: row.target_atom_max,
    reject_reason: row.reject_reason,
    dimensions: dims.rows.map((d) => ({
      dimension_id: d.dimension_id,
      role: d.role,
      source_route: d.source_route,
      source_ref: d.source_ref,
      field_name: d.field_name,
      definition: d.definition,
      fid: d.fid,
      candidate_id: d.candidate_id,
      confidence: d.confidence,
      needs_detail: d.needs_detail,
      dup: d.dup,
      related_fid: d.related_fid,
      status: d.status,
      sort_order: d.sort_order,
    })),
  };
}

async function configNumber(pool: Pool, key: string, fallback: number): Promise<number> {
  const result = await pool.query<{ value: unknown }>(
    'SELECT value FROM config_items WHERE key = $1',
    [key],
  );
  if (result.rows.length === 0) return fallback;
  const parsed = Number(result.rows[0]!.value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export async function getPwsReadiness(pool: Pool, productSpaceId: string) {
  const space = await pool.query<{ product_space_id: string }>(
    'SELECT product_space_id FROM product_spaces WHERE product_space_id = $1',
    [productSpaceId],
  );
  if (space.rows.length === 0) throw new AppError(404, 'product space not found');
  const poolResult = await pool.query<{ pool_id: string; gate: string }>(
    'SELECT pool_id, gate FROM field_pools WHERE product_space_id = $1 LIMIT 1',
    [productSpaceId],
  );
  const fieldPool = poolResult.rows[0] ?? null;
  const counts = await pool.query<{
    approved_atoms: string;
    active_pwcs: string;
    unresolved_blocked_conflicts: string;
    pending_gate_fields: string;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM product_atom_instances
         WHERE product_space_id = $1 AND status = 'approved') AS approved_atoms,
       (SELECT COUNT(*) FROM condition_packages
         WHERE product_space_id = $1 AND gate_status = 'approved'
           AND status IN ('ready', 'used')) AS active_pwcs,
       (SELECT COUNT(*) FROM atom_conflicts ac
          JOIN atom_candidates cand ON cand.candidate_id = ac.candidate_id
         WHERE cand.product_space_id = $1 AND ac.status = 'blocked'
           AND ac.resolved_at IS NULL) AS unresolved_blocked_conflicts,
       (SELECT COUNT(*) FROM fp_dimensions d
          JOIN field_pools fp ON fp.pool_id = d.pool_id
         WHERE fp.product_space_id = $1 AND d.candidate_id IS NOT NULL
           AND d.fid IS NULL) AS pending_gate_fields`,
    [productSpaceId],
  );
  const row = counts.rows[0]!;
  const approvedAtoms = Number(row.approved_atoms);
  const activePwcs = Number(row.active_pwcs);
  const blockedConflicts = Number(row.unresolved_blocked_conflicts);
  const pendingFields = Number(row.pending_gate_fields);
  const minApprovedAtoms = await configNumber(pool, 'pws.min_approved_atoms', 3);
  const minActivePwcs = await configNumber(pool, 'pws.min_active_pwcs', 1);
  const checks = {
    approved_field_pool: fieldPool !== null && fieldPool.gate === 'approved',
    enough_approved_atoms: approvedAtoms >= minApprovedAtoms,
    active_pwc: activePwcs >= minActivePwcs,
    no_unresolved_blocked_conflict: blockedConflicts === 0,
    no_pending_gate_fields: pendingFields === 0,
  };
  return {
    checks,
    all_green: Object.values(checks).every(Boolean),
    counts: {
      approved_atoms: approvedAtoms,
      active_pwcs: activePwcs,
      unresolved_blocked_conflicts: blockedConflicts,
      pending_gate_fields: pendingFields,
    },
    pool_id: fieldPool?.pool_id ?? null,
  };
}

interface AdapterCandidateRow {
  candidate_id: string;
  pws_snapshot_id: string;
  platform: string;
  slot_type: string;
  slot_id: string | null;
  country: string | null;
  source: string;
  decision: string | null;
  reason: string;
  refs: unknown;
  missing: boolean;
  status: string;
  rejected_reason: string | null;
  created_by: string | null;
  created_at: Date | null;
  approved_by: string | null;
  approved_at: Date | null;
}

export async function listPlatformAdapterCandidates(
  pool: Pool,
  query: Record<string, unknown>,
) {
  const status = typeof query.status === 'string' ? query.status : null;
  const params: unknown[] = [];
  let where = '';
  if (status !== null) {
    params.push(status);
    where = 'WHERE status = $1';
  }
  const result = await pool.query<AdapterCandidateRow>(
    `SELECT candidate_id, pws_snapshot_id, platform, slot_type, slot_id, country,
            source, decision, reason, refs, missing, status, rejected_reason,
            created_by, created_at, approved_by, approved_at
       FROM platform_adapter_candidates
       ${where}
      ORDER BY created_at DESC`,
    params,
  );
  return result.rows.map((row) => ({
    candidate_id: row.candidate_id,
    pws_snapshot_id: row.pws_snapshot_id,
    platform: row.platform,
    slot_type: row.slot_type,
    slot_id: row.slot_id,
    country: row.country,
    source: row.source,
    decision: row.decision,
    reason: row.reason,
    refs: row.refs,
    missing: row.missing,
    status: row.status,
    rejected_reason: row.rejected_reason,
    created_by: row.created_by,
    created_at: iso(row.created_at),
    approved_by: row.approved_by,
    approved_at: iso(row.approved_at),
  }));
}
async function poolPayloadById(pool: Pool, poolId: string) {
  const result = await pool.query<FieldPoolRow>(
    `SELECT pool_id, product_space_id, gate, compliant, violations,
            target_atom_min, target_atom_max, reject_reason
       FROM field_pools WHERE pool_id = $1`,
    [poolId],
  );
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'field pool not found');
  const dims = await pool.query<DimensionRow>(
    `SELECT dimension_id, role, source_route, source_ref, field_name, definition,
            fid, candidate_id, confidence, needs_detail, dup, related_fid, status, sort_order
       FROM fp_dimensions WHERE pool_id = $1 ORDER BY status, sort_order`,
    [poolId],
  );
  return {
    pool_id: row.pool_id,
    product_space_id: row.product_space_id,
    gate: row.gate,
    compliant: row.compliant,
    violations: row.violations,
    target_atom_min: row.target_atom_min,
    target_atom_max: row.target_atom_max,
    reject_reason: row.reject_reason,
    dimensions: dims.rows.map((d) => ({
      dimension_id: d.dimension_id, role: d.role, source_route: d.source_route,
      source_ref: d.source_ref, field_name: d.field_name, definition: d.definition,
      fid: d.fid, candidate_id: d.candidate_id, confidence: d.confidence,
      needs_detail: d.needs_detail, dup: d.dup, related_fid: d.related_fid,
      status: d.status, sort_order: d.sort_order,
    })),
  };
}

function pyList(values: string[]): string {
  return `[${values.map((v) => `'${v}'`).join(', ')}]`;
}

export async function decideFieldPoolGate(
  pool: Pool, poolId: string,
  input: { decision: 'approve' | 'reject'; reason?: string | null | undefined },
  actor: { id: string; roles: string[] },
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{ gate: string; compliant: boolean; violations: unknown; tenant_id: string }>(
      'SELECT gate, compliant, violations, tenant_id FROM field_pools WHERE pool_id = $1 FOR UPDATE',
      [poolId],
    );
    const row = found.rows[0];
    if (!row) throw new AppError(404, 'field pool not found');
    if (row.gate !== 'pending_gate') throw new AppError(409, `FieldPool is ${row.gate}`);
    if (!actor.roles.includes('product_reviewer')) {
      throw new AppError(403, 'FieldPool Gate requires product_reviewer role');
    }
    if (input.decision === 'approve') {
      if (!row.compliant) {
        const violations = Array.isArray(row.violations) ? row.violations.map(String) : [];
        throw new AppError(409, `non-compliant plan must be fixed before approval: ${pyList(violations)}`);
      }
      await client.query(
        `UPDATE field_pools SET gate = 'approved', decided_by = $2, decided_at = now() WHERE pool_id = $1`,
        [poolId, actor.id],
      );
    } else {
      await client.query(
        `UPDATE field_pools SET gate = 'rejected', reject_reason = $2, decided_by = $3, decided_at = now()
          WHERE pool_id = $1`,
        [poolId, input.reason ?? null, actor.id],
      );
    }
    await client.query(
      `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
       VALUES (gen_random_uuid(), $1, $2, $3::jsonb, $4, 'field_pool', $5, $6::jsonb, now())`,
      [
        row.tenant_id, actor.id, JSON.stringify(actor.roles), `fp.gate_${input.decision}`, poolId,
        JSON.stringify(input.decision === 'reject' ? { reason: input.reason ?? null } : {}),
      ],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return poolPayloadById(pool, poolId);
}

export async function restoreFieldPoolDimension(
  pool: Pool, poolId: string, dimensionId: string, actor: { id: string; roles: string[] },
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{
      gate: string; tenant_id: string; product_space_id: string; compliant: boolean; violations: unknown;
    }>(
      'SELECT gate, tenant_id, product_space_id, compliant, violations FROM field_pools WHERE pool_id = $1 FOR UPDATE',
      [poolId],
    );
    const poolRow = found.rows[0];
    if (!poolRow) throw new AppError(404, 'field pool not found');
    if (poolRow.gate !== 'pending_gate') throw new AppError(409, `FieldPool is ${poolRow.gate}`);
    const targetRes = await client.query<DimensionRow>(
      `SELECT dimension_id, role, source_route, source_ref, field_name, definition,
              fid, candidate_id, confidence, needs_detail, dup, related_fid, status, sort_order, pool_id
         FROM fp_dimensions WHERE dimension_id = $1`,
      [dimensionId],
    );
    const target = targetRes.rows[0] as (DimensionRow & { pool_id: string }) | undefined;
    if (!target || target.pool_id !== poolId) throw new AppError(404, 'dimension not found');
    if (target.status !== 'backup') throw new AppError(409, 'dimension is not in backup');
    const selectedRes = await client.query<DimensionRow>(
      `SELECT dimension_id, role, source_route, source_ref, field_name, definition,
              fid, candidate_id, confidence, needs_detail, dup, related_fid, status, sort_order
         FROM fp_dimensions WHERE pool_id = $1 AND status = 'selected' ORDER BY sort_order`,
      [poolId],
    );
    const selected = selectedRes.rows;
    const dimMax = await configNumber(client as unknown as Pool, 'fieldpool.dim_max', 8);
    let bumpedId: string | null = null;
    if (selected.length >= dimMax) {
      let bumped = selected[0]!;
      for (const candidate of selected) {
        if (candidate.confidence < bumped.confidence) bumped = candidate;
      }
      bumpedId = bumped.dimension_id;
      await client.query(`UPDATE fp_dimensions SET status = 'backup' WHERE dimension_id = $1`, [bumpedId]);
    }
    await client.query(`UPDATE fp_dimensions SET status = 'selected' WHERE dimension_id = $1`, [dimensionId]);
    const freshRes = await client.query<DimensionRow>(
      `SELECT dimension_id, role, source_route, source_ref, field_name, definition,
              fid, candidate_id, confidence, needs_detail, dup, related_fid, status, sort_order
         FROM fp_dimensions WHERE pool_id = $1 AND status = 'selected' ORDER BY sort_order`,
      [poolId],
    );
    const fresh = freshRes.rows;
    const space = await client.query<{ sensitive_industry: boolean }>(
      'SELECT sensitive_industry FROM product_spaces WHERE product_space_id = $1',
      [poolRow.product_space_id],
    );
    const sensitive = Boolean(space.rows[0]?.sensitive_industry ?? false);
    const structural = new Set(['unknown_role', 'unknown_route', 'missing_evidence', 'illegal_fid']);
    const existingViolations = Array.isArray(poolRow.violations) ? poolRow.violations.map(String) : [];
    const violations = existingViolations.filter((v) => structural.has(v));
    const roles = new Set(fresh.map((d) => d.role));
    if (!roles.has('product_attribute')) violations.push('missing_product_attribute');
    if (sensitive && !roles.has('risk_control')) violations.push('missing_risk_control');
    const dimMin = await configNumber(client as unknown as Pool, 'fieldpool.dim_min', 3);
    if (fresh.length < dimMin) violations.push('below_min');
    const compliant = violations.length === 0;
    await client.query(
      'UPDATE field_pools SET compliant = $2, violations = $3::jsonb WHERE pool_id = $1',
      [poolId, compliant, JSON.stringify(violations)],
    );
    await client.query(
      `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
       VALUES (gen_random_uuid(), $1, $2, $3::jsonb, 'fp.dimension_restore', 'fp_dimension', $4, $5::jsonb, now())`,
      [poolRow.tenant_id, actor.id, JSON.stringify(actor.roles), dimensionId, JSON.stringify({ bumped: bumpedId })],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return poolPayloadById(pool, poolId);
}

export async function promoteG2Candidate(
  pool: Pool, candidateId: string,
  input: { fid: string; cat: string },
  actor: { id: string; roles: string[] },
) {
  if (!actor.roles.includes('dictionary_admin')) {
    throw new AppError(403, 'candidate promotion requires dictionary_admin role (Q13)');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const candidateRes = await client.query<{
      candidate_id: string; field_name: string; status: string; tenant_id: string | null;
    }>(
      'SELECT candidate_id, field_name, status, tenant_id FROM g2_field_candidates WHERE candidate_id = $1',
      [candidateId],
    );
    const candidate = candidateRes.rows[0];
    if (!candidate) throw new AppError(404, 'candidate not found');
    if (candidate.status === 'approved') throw new AppError(409, 'candidate already promoted');
    const existing = await client.query('SELECT 1 FROM g2_fields WHERE fid = $1', [input.fid]);
    if (existing.rows[0]) throw new AppError(409, `fid ${input.fid} already exists in G2`);
    await client.query(
      `INSERT INTO g2_fields (fid, cat, field_name, status) VALUES ($1, $2, $3, 'active')`,
      [input.fid, input.cat, candidate.field_name],
    );
    await client.query(`UPDATE g2_field_candidates SET status = 'approved' WHERE candidate_id = $1`, [candidateId]);
    await client.query('UPDATE fp_dimensions SET fid = $1 WHERE candidate_id = $2', [input.fid, candidateId]);
    await client.query(
      `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_roles, action, entity_type, entity_id, detail, created_at)
       VALUES (gen_random_uuid(), $1, $2, $3::jsonb, 'fp.candidate_promote', 'g2_field_candidate', $4, $5::jsonb, now())`,
      [
        candidate.tenant_id ?? '_platform', actor.id, JSON.stringify(actor.roles), candidateId,
        JSON.stringify({ fid: input.fid, cat: input.cat }),
      ],
    );
    await client.query('COMMIT');
    return { fid: input.fid, cat: input.cat, field_name: candidate.field_name };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
