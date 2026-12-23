import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';

type Actor = { id: string; roles: string[]; via?: CredentialVia };

async function inTx<T>(pool: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

interface AtomRow {
  atom_id: string; candidate_id: string; product_space_id: string; pool_id: string;
  dimension_id: string | null; fid: string | null; content: string; fact_type: string | null;
  aliases: unknown; risk_level: string; risk_source: string; status: string; reference_count: number;
  tenant_id: string; normalized: string; affinity: number | null; evidence: string | null;
  created_by: string | null;
}

function atomView(row: AtomRow) {
  return {
    atom_id: row.atom_id, candidate_id: row.candidate_id,
    product_space_id: row.product_space_id, pool_id: row.pool_id,
    dimension_id: row.dimension_id, fid: row.fid, content: row.content,
    fact_type: row.fact_type, aliases: row.aliases, risk_level: row.risk_level,
    risk_source: row.risk_source, status: row.status, reference_count: row.reference_count,
  };
}

const ATOM_COLS = `atom_id, candidate_id, product_space_id, pool_id, dimension_id, fid,
  content, fact_type, aliases, risk_level, risk_source, status, reference_count,
  tenant_id, normalized, affinity, evidence, created_by`;

async function getAtom(client: PoolClient, atomId: string): Promise<AtomRow> {
  const result = await client.query<AtomRow>(
    `SELECT ${ATOM_COLS} FROM product_atom_instances WHERE atom_id = $1 FOR UPDATE`, [atomId],
  );
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'atom not found');
  return row;
}

async function transition(
  client: PoolClient, atomId: string,
  opts: { from: string[]; to: string; role: string; action: string; actor: Actor; detail?: Record<string, unknown> },
): Promise<AtomRow> {
  const atom = await getAtom(client, atomId);
  if (!opts.actor.roles.includes(opts.role)) {
    throw new AppError(403, `this action requires ${opts.role} role`);
  }
  if (!opts.from.includes(atom.status)) {
    const sorted = [...opts.from].sort();
    throw new AppError(409, `atom is ${atom.status}, expected one of [${sorted.map((s) => `'${s}'`).join(', ')}]`);
  }
  await client.query(
    `UPDATE product_atom_instances SET status = $2, status_changed_at = now() WHERE atom_id = $1`,
    [atomId, opts.to],
  );
  await appendAudit(client, {
    tenantId: atom.tenant_id, actorId: opts.actor.id, actorRoles: opts.actor.roles, via: opts.actor.via ?? 'declared',
    action: opts.action, entityType: 'product_atom_instance', entityId: atomId,
    detail: opts.detail ?? { from: [...opts.from].sort(), to: opts.to },
  });
  return { ...atom, status: opts.to };
}

export async function freezeAtom(pool: Pool, atomId: string, actor: Actor) {
  const row = await inTx(pool, (c) => transition(c, atomId, {
    from: ['approved'], to: 'frozen', role: 'operations', action: 'atom.freeze', actor,
    detail: { from: ['approved'], to: 'frozen' },
  }));
  return atomView(row);
}

export async function unfreezeAtom(pool: Pool, atomId: string, actor: Actor) {
  const row = await inTx(pool, (c) => transition(c, atomId, {
    from: ['frozen'], to: 'approved', role: 'operations', action: 'atom.unfreeze', actor,
    detail: { from: ['frozen'], to: 'approved' },
  }));
  return atomView(row);
}

export async function suspendAtom(pool: Pool, atomId: string, actor: Actor) {
  const row = await inTx(pool, (c) => transition(c, atomId, {
    from: ['approved', 'frozen'], to: 'compliance_suspended', role: 'internal_compliance',
    action: 'atom.compliance_suspend', actor,
    detail: { from: ['approved', 'frozen'], to: 'compliance_suspended' },
  }));
  return atomView(row);
}

export async function resumeAtom(pool: Pool, atomId: string, actor: Actor) {
  const row = await inTx(pool, (c) => transition(c, atomId, {
    from: ['compliance_suspended'], to: 'approved', role: 'internal_compliance',
    action: 'atom.compliance_resume', actor,
    detail: { from: ['compliance_suspended'], to: 'approved' },
  }));
  return atomView(row);
}

export async function deprecateAtom(pool: Pool, atomId: string, actor: Actor) {
  const row = await inTx(pool, async (c) => {
    const atom = await getAtom(c, atomId);
    if (!actor.roles.includes('operations')) throw new AppError(403, 'this action requires operations role');
    if (!['approved', 'frozen'].includes(atom.status)) throw new AppError(409, `atom is ${atom.status}`);
    await c.query(
      `UPDATE product_atom_instances SET status = 'deprecated', status_changed_at = now() WHERE atom_id = $1`,
      [atomId],
    );
    await appendAudit(c, {
      tenantId: atom.tenant_id, actorId: actor.id, actorRoles: actor.roles, via: actor.via ?? 'declared',
      action: 'atom.deprecate', entityType: 'product_atom_instance', entityId: atomId,
    });
    return { ...atom, status: 'deprecated' };
  });
  return atomView(row);
}

export async function archiveAtom(pool: Pool, atomId: string, actor: Actor) {
  const row = await inTx(pool, (c) => transition(c, atomId, {
    from: ['deprecated'], to: 'archived', role: 'operations', action: 'atom.archive', actor,
    detail: { from: ['deprecated'], to: 'archived' },
  }));
  return atomView(row);
}

export async function rejectAtom(pool: Pool, atomId: string, reason: string, actor: Actor) {
  const row = await inTx(pool, async (c) => {
    const atom = await getAtom(c, atomId);
    if (!actor.roles.includes('product_reviewer')) {
      throw new AppError(403, 'this action requires product_reviewer role');
    }
    if (!['approved', 'frozen'].includes(atom.status)) throw new AppError(409, `atom is ${atom.status}`);
    await c.query(
      `UPDATE product_atom_instances SET status = 'rejected', status_changed_at = now() WHERE atom_id = $1`,
      [atomId],
    );
    await appendAudit(c, {
      tenantId: atom.tenant_id, actorId: actor.id, actorRoles: actor.roles, via: actor.via ?? 'declared',
      action: 'atom.formal_reject', entityType: 'product_atom_instance', entityId: atomId,
      detail: { reason },
    });
    return { ...atom, status: 'rejected' };
  });
  return atomView(row);
}

interface CandidateRow {
  candidate_id: string; tenant_id: string; batch_id: string; product_space_id: string;
  pool_id: string; dimension_id: string | null; fid: string | null; content: string;
  normalized: string; fact_type: string | null; risk_level: string; risk_source: string;
  matched_words: unknown; affinity: number | null; low_affinity: boolean; evidence: string | null;
  evidence_due_at: Date | null; cluster_id: string | null; aliases: unknown; alias_of: string | null;
  status: string; reject_reason: string | null; approved_atom_id: string | null;
}

const CAND_COLS = `candidate_id, tenant_id, batch_id, product_space_id, pool_id, dimension_id,
  fid, content, normalized, fact_type, risk_level, risk_source, matched_words, affinity,
  low_affinity, evidence, evidence_due_at, cluster_id, aliases, alias_of, status,
  reject_reason, approved_atom_id`;

async function candidateWithConflicts(client: PoolClient, cand: CandidateRow) {
  const conflicts = await client.query<{
    conflict_id: string; candidate_id: string; type: string; status: string; resolved_at: Date | null;
  }>(
    `SELECT conflict_id, candidate_id, type, status, resolved_at
       FROM atom_conflicts WHERE candidate_id = $1 ORDER BY created_at`,
    [cand.candidate_id],
  );
  return {
    candidate_id: cand.candidate_id, batch_id: cand.batch_id,
    product_space_id: cand.product_space_id, pool_id: cand.pool_id,
    dimension_id: cand.dimension_id, fid: cand.fid, content: cand.content,
    fact_type: cand.fact_type, risk_level: cand.risk_level, risk_source: cand.risk_source,
    matched_words: cand.matched_words, affinity: cand.affinity, low_affinity: cand.low_affinity,
    evidence: cand.evidence, evidence_due_at: cand.evidence_due_at,
    cluster_id: cand.cluster_id, aliases: cand.aliases, alias_of: cand.alias_of,
    status: cand.status, reject_reason: cand.reject_reason,
    approved_atom_id: cand.approved_atom_id,
    conflicts: conflicts.rows.map((c) => ({
      conflict_id: c.conflict_id, candidate_id: c.candidate_id, type: c.type,
      status: c.status, resolved_at: c.resolved_at,
    })),
  };
}

async function resolveEvidenceTodos(client: PoolClient, candidateId: string, resolution: string) {
  await client.query(
    `UPDATE ops_todos SET status = 'resolved', resolved_at = now(), resolution = $2
      WHERE todo_type = 'evidence' AND entity_type = 'atom_candidate' AND entity_id = $1 AND status = 'open'`,
    [candidateId, resolution],
  );
}

async function evidenceTimeoutDays(client: PoolClient): Promise<number> {
  const result = await client.query<{ value: unknown }>(
    `SELECT value FROM config_items WHERE key = 'atom.evidence_timeout_days'`,
  );
  const parsed = result.rows[0] ? Number(result.rows[0].value) : 7;
  return Number.isFinite(parsed) ? parsed : 7;
}

async function getCandidate(client: PoolClient, candidateId: string): Promise<CandidateRow> {
  const result = await client.query<CandidateRow>(
    `SELECT ${CAND_COLS} FROM atom_candidates WHERE candidate_id = $1 FOR UPDATE`, [candidateId],
  );
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'candidate not found');
  return row;
}

export async function rejectCandidate(pool: Pool, candidateId: string, reason: string, actor: Actor) {
  return inTx(pool, async (c) => {
    const cand = await getCandidate(c, candidateId);
    if (!actor.roles.includes('product_reviewer')) {
      throw new AppError(403, 'atom Gate requires product_reviewer role');
    }
    if (!['pending_review', 'pending_evidence'].includes(cand.status)) {
      throw new AppError(409, `candidate is ${cand.status}`);
    }
    const open = await c.query<{ type: string }>(
      `SELECT type FROM atom_conflicts WHERE candidate_id = $1 AND resolved_at IS NULL`, [candidateId],
    );
    const openTypes = open.rows.map((r) => r.type);
    const action = openTypes.includes('disabled_expression') ? 'atom.reject_disabled_expression' : 'atom.reject';
    await c.query(
      `UPDATE atom_candidates SET status = 'rejected', reject_reason = $2, decided_by = $3, decided_at = now()
        WHERE candidate_id = $1`,
      [candidateId, reason, actor.id],
    );
    await appendAudit(c, {
      tenantId: cand.tenant_id, actorId: actor.id, actorRoles: actor.roles, via: actor.via ?? 'declared',
      action, entityType: 'atom_candidate', entityId: candidateId,
      detail: { reason, conflicts: [...openTypes].sort() },
    });
    return candidateWithConflicts(c, { ...cand, status: 'rejected', reject_reason: reason });
  });
}

export async function supplementEvidence(pool: Pool, candidateId: string, evidence: string, actor: Actor) {
  return inTx(pool, async (c) => {
    const cand = await getCandidate(c, candidateId);
    if (cand.status !== 'pending_evidence') {
      throw new AppError(409, `candidate is ${cand.status}, not pending_evidence`);
    }
    await c.query(
      `UPDATE atom_candidates SET evidence = $2, status = 'pending_review', evidence_due_at = NULL
        WHERE candidate_id = $1`,
      [candidateId, evidence],
    );
    await resolveEvidenceTodos(c, candidateId, 'evidence_supplied');
    await c.query(
      `UPDATE atom_conflicts SET resolved_at = now()
        WHERE candidate_id = $1 AND type = 'evidence_required' AND resolved_at IS NULL`,
      [candidateId],
    );
    await appendAudit(c, {
      tenantId: cand.tenant_id, actorId: actor.id, actorRoles: actor.roles, via: actor.via ?? 'declared',
      action: 'atom.evidence_supplement', entityType: 'atom_candidate', entityId: candidateId,
    });
    return candidateWithConflicts(c, { ...cand, status: 'pending_review', evidence, evidence_due_at: null });
  });
}

export async function reviveCandidate(pool: Pool, candidateId: string, actor: Actor) {
  return inTx(pool, async (c) => {
    const cand = await getCandidate(c, candidateId);
    if (cand.status !== 'rejected') throw new AppError(409, 'only rejected candidates can be revived');
    if (cand.reject_reason !== 'evidence_timeout') {
      throw new AppError(409, 'only evidence-timeout rejections are revivable (Q18)');
    }
    if (cand.fact_type !== null) {
      const other = await c.query(
        `SELECT 1 FROM atom_candidates
          WHERE normalized = $1 AND fact_type IS NOT NULL
            AND status IN ('pending_review','pending_evidence','approved') AND candidate_id <> $2
          UNION ALL
         SELECT 1 FROM product_atom_instances
          WHERE normalized = $1 AND fact_type IS NOT NULL AND status <> 'archived'
          LIMIT 1`,
        [cand.normalized, candidateId],
      );
      if (other.rows.length > 0) {
        throw new AppError(409, `product-fact atom value already exists elsewhere: ${cand.content}`);
      }
    }
    const hasEvidence = Boolean((cand.evidence ?? '').trim());
    const nextStatus = hasEvidence ? 'pending_review' : 'pending_evidence';
    let dueAt: Date | null = null;
    if (!hasEvidence) {
      const days = await evidenceTimeoutDays(c);
      const due = await c.query<{ due: Date }>(`SELECT now() + ($1 || ' days')::interval AS due`, [days]);
      dueAt = due.rows[0]!.due;
      const open = await c.query(
        `SELECT 1 FROM ops_todos WHERE todo_type = 'evidence' AND entity_type = 'atom_candidate'
           AND entity_id = $1 AND status = 'open' LIMIT 1`, [candidateId],
      );
      if (open.rows.length === 0) {
        await c.query(
          `INSERT INTO ops_todos (todo_id, tenant_id, todo_type, entity_type, entity_id, status,
                                  assignee_role, detail, due_at)
           VALUES ($1, $2, 'evidence', 'atom_candidate', $3, 'open', 'operations', $4::jsonb, $5)`,
          [randomUUID(), cand.tenant_id, candidateId,
            JSON.stringify({ reason: 'evidence_missing', evidence_due_days: days }), dueAt],
        );
      }
    }
    await c.query(
      `UPDATE atom_candidates SET status = $2, evidence_due_at = $3, reject_reason = NULL,
              decided_by = NULL, decided_at = NULL WHERE candidate_id = $1`,
      [candidateId, nextStatus, dueAt],
    );
    await appendAudit(c, {
      tenantId: cand.tenant_id, actorId: actor.id, actorRoles: actor.roles, via: actor.via ?? 'declared',
      action: 'atom.revive', entityType: 'atom_candidate', entityId: candidateId,
    });
    return candidateWithConflicts(c, { ...cand, status: nextStatus, reject_reason: null, evidence_due_at: dueAt });
  });
}

export async function overrideRisk(
  pool: Pool, candidateId: string, level: string, reason: string, actor: Actor,
) {
  return inTx(pool, async (c) => {
    const cand = await getCandidate(c, candidateId);
    if (!actor.roles.includes('product_reviewer')) {
      throw new AppError(403, 'risk override requires product_reviewer role');
    }
    if (cand.risk_source === 'wordlist') {
      throw new AppError(409, 'wordlist-graded risk cannot be overridden (Q17)');
    }
    const old = cand.risk_level;
    await c.query(
      `UPDATE atom_candidates SET risk_level = $2, risk_source = 'manual' WHERE candidate_id = $1`,
      [candidateId, level],
    );
    if (['pending_review', 'pending_evidence'].includes(cand.status)) {
      const hasEvidence = Boolean((cand.evidence ?? '').trim());
      const wanted = new Map<string, string>();
      if (level === 'high') {
        wanted.set('high_risk_single_review', 'pending_gate');
        if (!hasEvidence) wanted.set('evidence_required', 'blocked');
      }
      const existing = await c.query<{ conflict_id: string; type: string }>(
        `SELECT conflict_id, type FROM atom_conflicts WHERE candidate_id = $1 AND resolved_at IS NULL`,
        [candidateId],
      );
      const existingTypes = new Set<string>();
      for (const row of existing.rows) {
        if (wanted.has(row.type)) {
          existingTypes.add(row.type);
        } else {
          await c.query(`UPDATE atom_conflicts SET resolved_at = now() WHERE conflict_id = $1`, [row.conflict_id]);
        }
      }
      for (const [type, status] of wanted) {
        if (existingTypes.has(type)) continue;
        await c.query(
          `INSERT INTO atom_conflicts (conflict_id, candidate_id, type, status, detail)
           VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [randomUUID(), candidateId, type, status, JSON.stringify({ risk_level: level, risk_source: 'manual' })],
        );
      }
    }
    await appendAudit(c, {
      tenantId: cand.tenant_id, actorId: actor.id, actorRoles: actor.roles, via: actor.via ?? 'declared',
      action: 'atom.risk_override', entityType: 'atom_candidate', entityId: candidateId,
      detail: { from: old, to: level, reason },
    });
    return candidateWithConflicts(c, { ...cand, risk_level: level, risk_source: 'manual' });
  });
}

export async function resolveCluster(
  pool: Pool, clusterId: string, keeperCandidateId: string | null | undefined, actor: Actor,
) {
  return inTx(pool, async (c) => {
    const membersRes = await c.query<CandidateRow & { created_at: Date }>(
      `SELECT ${CAND_COLS}, created_at FROM atom_candidates WHERE cluster_id = $1
        ORDER BY created_at, candidate_id FOR UPDATE`, [clusterId],
    );
    const members = membersRes.rows;
    if (members.length === 0) throw new AppError(404, 'cluster or keeper not found');
    if (!actor.roles.includes('product_reviewer')) {
      throw new AppError(403, 'cluster resolution requires product_reviewer role');
    }
    let keeperId = keeperCandidateId ?? null;
    if (keeperId === null) {
      let best = members[0]!;
      let bestAffinity = best.affinity ?? -1;
      for (const m of members.slice(1)) {
        const affinity = m.affinity ?? -1;
        if (affinity > bestAffinity) { best = m; bestAffinity = affinity; }
      }
      keeperId = best.candidate_id;
    }
    const keeper = members.find((m) => m.candidate_id === keeperId);
    if (!keeper) throw new AppError(404, 'cluster or keeper not found');
    const merged: string[] = [];
    for (const m of members) {
      if (m.candidate_id === keeperId) continue;
      if (!['pending_review', 'pending_evidence'].includes(m.status)) {
        throw new AppError(409, `cluster member ${m.candidate_id} is ${m.status}, cannot merge`);
      }
      await c.query(
        `UPDATE atom_candidates SET status = 'merged', alias_of = $2, decided_by = $3, decided_at = now()
          WHERE candidate_id = $1`,
        [m.candidate_id, keeperId, actor.id],
      );
      merged.push(m.candidate_id);
    }
    await appendAudit(c, {
      tenantId: keeper.tenant_id, actorId: actor.id, actorRoles: actor.roles, via: actor.via ?? 'declared',
      action: 'atom.cluster_resolve', entityType: 'atom_cluster', entityId: clusterId,
      detail: { keeper: keeperId, merged },
    });
    return { cluster_id: clusterId, merged };
  });
}

const BLOCKED_CONFLICTS = new Set(['disabled_expression', 'evidence_required']);
const GUARD_STATUS_REJECTED = 'status_rejected';
const GUARD_NOT_APPROVABLE = 'gate_not_approvable';

async function approveOne(client: PoolClient, candidateId: string, actor: Actor, bulk: boolean) {
  const cand = await getCandidate(client, candidateId);
  if (!actor.roles.includes('product_reviewer')) {
    throw new AppError(403, 'atom Gate requires product_reviewer role');
  }
  const poolRes = await client.query<{ pool_id: string; product_space_id: string; gate: string }>(
    `SELECT pool_id, product_space_id, gate FROM field_pools WHERE pool_id = $1`,
    [cand.pool_id],
  );
  const pool = poolRes.rows[0]!;
  const open = await client.query<{ type: string }>(
    `SELECT type FROM atom_conflicts WHERE candidate_id = $1 AND resolved_at IS NULL`, [candidateId],
  );
  const openTypes = open.rows.map((r) => r.type);
  const violations: string[] = [];
  if (cand.product_space_id !== pool.product_space_id) violations.push('wrong_product_space');
  if (cand.pool_id !== pool.pool_id) violations.push('wrong_field_pool');
  if (pool.gate !== 'approved') violations.push('pool_not_approved');
  if (cand.status === 'rejected') violations.push(GUARD_STATUS_REJECTED);
  else if (!['pending_review', 'pending_evidence'].includes(cand.status)) violations.push(GUARD_NOT_APPROVABLE);
  if (openTypes.some((t) => BLOCKED_CONFLICTS.has(t))) violations.push('blocked_conflict');
  if (cand.approved_atom_id !== null) violations.push('approved_id_present');
  if (!(cand.evidence ?? '').trim()) violations.push('evidence_missing');
  if (bulk && ['high', 'critical'].includes(cand.risk_level)) violations.push('bulk_high_critical_forbidden');
  if (violations.length > 0) throw new AppError(409, violations);

  const merged = await client.query<{ content: string }>(
    `SELECT content FROM atom_candidates WHERE alias_of = $1 AND status = 'merged'`, [candidateId],
  );
  const aliases = [...(Array.isArray(cand.aliases) ? cand.aliases as string[] : []), ...merged.rows.map((r) => r.content)];
  const atomId = randomUUID();
  const atomRes = await client.query<AtomRow>(
    `INSERT INTO product_atom_instances
       (atom_id, tenant_id, product_space_id, pool_id, candidate_id, dimension_id, fid,
        content, normalized, fact_type, aliases, risk_level, risk_source, affinity, evidence,
        status, reference_count, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15,
             'approved', 1, $16)
     RETURNING ${ATOM_COLS}`,
    [atomId, cand.tenant_id, cand.product_space_id, cand.pool_id, candidateId,
      cand.dimension_id, cand.fid, cand.content, cand.normalized, cand.fact_type,
      JSON.stringify(aliases), cand.risk_level, cand.risk_source, cand.affinity,
      cand.evidence, actor.id],
  );
  await client.query(
    `UPDATE product_atom_instances
        SET embedding = (SELECT embedding FROM atom_candidates WHERE candidate_id = $2)
      WHERE atom_id = $1`,
    [atomId, candidateId],
  );
  await client.query(
    `UPDATE atom_candidates SET status = 'approved', decided_by = $2, decided_at = now(), approved_atom_id = $3
      WHERE candidate_id = $1`,
    [candidateId, actor.id, atomId],
  );
  await client.query(
    `UPDATE atom_conflicts SET resolved_at = now() WHERE candidate_id = $1 AND resolved_at IS NULL`,
    [candidateId],
  );
  await appendAudit(client, {
    tenantId: cand.tenant_id, actorId: actor.id, actorRoles: actor.roles, via: actor.via ?? 'declared',
    action: 'atom.approve', entityType: 'atom_candidate', entityId: candidateId,
    detail: { atom_id: atomId, risk_level: cand.risk_level, risk_source: cand.risk_source, bulk, aliases: aliases.length },
  });
  return atomRes.rows[0]!;
}

export async function approveCandidate(pool: Pool, candidateId: string, actor: Actor) {
  const row = await inTx(pool, (c) => approveOne(c, candidateId, actor, false));
  return atomView(row);
}

export async function approveBatch(pool: Pool, candidateIds: string[], actor: Actor) {
  return inTx(pool, async (c) => {
    if (!actor.roles.includes('product_reviewer')) {
      throw new AppError(403, 'atom Gate requires product_reviewer role');
    }
    const atoms: AtomRow[] = [];
    for (const id of candidateIds) {
      atoms.push(await approveOne(c, id, actor, true));
    }
    await appendAudit(c, {
      tenantId: atoms[0]?.tenant_id ?? '_platform', actorId: actor.id, actorRoles: actor.roles,
      via: actor.via ?? 'declared', action: 'atom.batch_approve', entityType: 'atom_batch_gate',
      entityId: candidateIds.join(',').slice(0, 36), detail: { count: candidateIds.length },
    });
    return atoms.map(atomView);
  });
}

export async function restoreAtom(pool: Pool, atomId: string, actor: Actor) {
  return inTx(pool, async (c) => {
    const atom = await getAtom(c, atomId);
    if (!actor.roles.includes('operations')) throw new AppError(403, 'this action requires operations role');
    if (atom.status !== 'deprecated') {
      throw new AppError(409, `only deprecated atoms can be restored (atom is ${atom.status})`);
    }
    if (atom.fact_type !== null) {
      const other = await c.query(
        `SELECT 1 FROM atom_candidates
          WHERE normalized = $1 AND fact_type IS NOT NULL
            AND status IN ('pending_review','pending_evidence','approved') AND candidate_id <> $2
          UNION ALL
         SELECT 1 FROM product_atom_instances
          WHERE normalized = $1 AND fact_type IS NOT NULL AND status <> 'archived' AND atom_id <> $3
          LIMIT 1`,
        [atom.normalized, atom.candidate_id, atom.atom_id],
      );
      if (other.rows.length > 0) {
        throw new AppError(409, `product-fact atom value already exists elsewhere: ${atom.content}`);
      }
    }
    const batchId = randomUUID();
    await c.query(
      `INSERT INTO atom_batches
         (batch_id, tenant_id, product_space_id, pool_id, batch_size, source, sensitive_snapshot, submitted_by)
       VALUES ($1, $2, $3, $4, 1, 'manual', false, $5)`,
      [batchId, atom.tenant_id, atom.product_space_id, atom.pool_id, actor.id],
    );
    const hasEvidence = Boolean((atom.evidence ?? '').trim());
    const days = await evidenceTimeoutDays(c);
    let dueAt: Date | null = null;
    if (!hasEvidence) {
      const due = await c.query<{ due: Date }>(`SELECT now() + ($1 || ' days')::interval AS due`, [days]);
      dueAt = due.rows[0]!.due;
    }
    const knobRes = await c.query<{ value: unknown }>(
      `SELECT value FROM config_items WHERE key = 'atom.low_affinity_line'`,
    );
    const line = knobRes.rows[0] && Number.isFinite(Number(knobRes.rows[0].value)) ? Number(knobRes.rows[0].value) : 0.5;
    const candidateId = randomUUID();
    const status = hasEvidence ? 'pending_review' : 'pending_evidence';
    await c.query(
      `INSERT INTO atom_candidates
         (candidate_id, tenant_id, batch_id, product_space_id, pool_id, dimension_id, fid,
          content, normalized, fact_type, risk_level, risk_source, matched_words, affinity,
          low_affinity, aliases, evidence, evidence_due_at, status, submitted_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, '[]'::jsonb, $13, $14, '[]'::jsonb, $15, $16, $17, $18)`,
      [candidateId, atom.tenant_id, batchId, atom.product_space_id, atom.pool_id,
        atom.dimension_id, atom.fid, atom.content, atom.normalized, atom.fact_type,
        atom.risk_level, atom.risk_source, atom.affinity,
        atom.affinity !== null && atom.affinity < line, atom.evidence, dueAt, status, actor.id],
    );
    if (atom.risk_level === 'high') {
      await c.query(
        `INSERT INTO atom_conflicts (conflict_id, candidate_id, type, status, detail)
         VALUES ($1, $2, 'high_risk_single_review', 'pending_gate', $3::jsonb)`,
        [randomUUID(), candidateId, JSON.stringify({ risk_level: atom.risk_level, risk_source: atom.risk_source })],
      );
      if (!hasEvidence) {
        await c.query(
          `INSERT INTO atom_conflicts (conflict_id, candidate_id, type, status, detail)
           VALUES ($1, $2, 'evidence_required', 'blocked', $3::jsonb)`,
          [randomUUID(), candidateId, JSON.stringify({ risk_level: atom.risk_level, risk_source: atom.risk_source })],
        );
      }
    }
    if (status === 'pending_evidence') {
      const open = await c.query(
        `SELECT 1 FROM ops_todos WHERE todo_type = 'evidence' AND entity_type = 'atom_candidate'
           AND entity_id = $1 AND status = 'open' LIMIT 1`, [candidateId],
      );
      if (open.rows.length === 0) {
        await c.query(
          `INSERT INTO ops_todos (todo_id, tenant_id, todo_type, entity_type, entity_id, status,
                                  assignee_role, detail, due_at)
           VALUES ($1, $2, 'evidence', 'atom_candidate', $3, 'open', 'operations', $4::jsonb, $5)`,
          [randomUUID(), atom.tenant_id, candidateId,
            JSON.stringify({ reason: 'evidence_missing', evidence_due_days: days }), dueAt],
        );
      }
    }
    await appendAudit(c, {
      tenantId: atom.tenant_id, actorId: actor.id, actorRoles: actor.roles, via: actor.via ?? 'declared',
      action: 'atom.restore', entityType: 'product_atom_instance', entityId: atomId,
      detail: { batch_id: batchId, candidate_id: candidateId, reenters_review: true },
    });
    const created = await c.query<CandidateRow>(
      `SELECT ${CAND_COLS} FROM atom_candidates WHERE candidate_id = $1`, [candidateId],
    );
    return candidateWithConflicts(c, created.rows[0]!);
  });
}

export async function aiSupplementEvidence(pool: Pool, candidateId: string, actor: Actor) {
  const { invokeSyntheticScene } = await import('./model_registry/synthetic_invoke.js');
  return inTx(pool, async (c) => {
    const cand = await getCandidate(c, candidateId);
    if (!actor.roles.includes('operations')) {
      throw new AppError(403, 'AI evidence supplement requires operations role');
    }
    if (cand.status !== 'pending_evidence') {
      throw new AppError(409, `candidate is ${cand.status}, not pending_evidence`);
    }
    const invocation = await invokeSyntheticScene(c, 'ATOM-EVIDENCE', {
      content: cand.content,
      risk_level: cand.risk_level,
      fact_type: cand.fact_type ?? '',
    });
    let payload: unknown;
    try {
      payload = JSON.parse(invocation.text);
    } catch {
      throw new AppError(502, 'upstream model pipeline failed');
    }
    if (!payload || typeof payload !== 'object' || typeof (payload as { evidence?: unknown }).evidence !== 'string') {
      throw new AppError(502, 'upstream model pipeline failed');
    }
    let text = (payload as { evidence: string }).evidence.trim();
    if (!text) throw new AppError(502, 'upstream model pipeline failed');
    const truncated = text.length > 2000;
    if (truncated) text = text.slice(0, 2000);
    await c.query(
      `UPDATE atom_candidates
          SET evidence = $2, status = 'pending_review', evidence_due_at = NULL
        WHERE candidate_id = $1`,
      [candidateId, text],
    );
    await c.query(
      `UPDATE atom_conflicts SET resolved_at = now()
        WHERE candidate_id = $1 AND type = 'evidence_required' AND resolved_at IS NULL`,
      [candidateId],
    );
    await resolveEvidenceTodos(c, candidateId, 'evidence_ai_supplied');
    await appendAudit(c, {
      tenantId: cand.tenant_id, actorId: actor.id, actorRoles: actor.roles, via: actor.via ?? 'declared',
      action: 'atom.evidence_ai_supplement', entityType: 'atom_candidate', entityId: candidateId,
      detail: { model_code: invocation.model_code, chars: text.length, truncated },
    });
    return candidateWithConflicts(c, {
      ...cand, evidence: text, status: 'pending_review', evidence_due_at: null,
    });
  });
}
