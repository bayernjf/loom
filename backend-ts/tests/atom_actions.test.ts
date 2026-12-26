import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('atom lifecycle and candidate review actions', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-atom-${suffix}`;
  const intakeId = `zz-at-${suffix}`;
  const psId = `zz-ps-${suffix}`;
  const poolId = randomUUID();
  const batchId = randomUUID();
  const atom1 = randomUUID();
  const atom2 = randomUUID();
  const c1 = randomUUID();
  const c2 = randomUUID();
  const c3 = randomUUID();
  const c4 = randomUUID();
  const clusterId = `zz-cl-${suffix}`;
  let app: ReturnType<typeof buildApp>;

  const candidate = async (
    id: string, status: string, extra: { cluster?: string; affinity?: number; reason?: string; evidence?: string; risk?: string } = {},
  ) => {
    await pool.query(
      `INSERT INTO atom_candidates
         (candidate_id, tenant_id, batch_id, product_space_id, pool_id, content, normalized,
          risk_level, risk_source, matched_words, affinity, low_affinity, aliases, status,
          reject_reason, cluster_id, evidence)
       VALUES ($1, $2, $3, $4, $5, $6::text, $6::varchar, $12, 'ai', '[]'::jsonb, $7, FALSE, '[]'::jsonb, $8, $9, $10, $11)`,
      [id, tenantId, batchId, psId, poolId, `atom content ${id}`, extra.affinity ?? null, status,
        extra.reason ?? null, extra.cluster ?? null, extra.evidence ?? null, extra.risk ?? 'low'],
    );
  };

  const atom = async (id: string, candidateId: string, status: string) => {
    await pool.query(
      `INSERT INTO product_atom_instances
         (atom_id, tenant_id, product_space_id, pool_id, candidate_id, content, normalized,
          aliases, risk_level, risk_source, status, reference_count)
       VALUES ($1, $2, $3, $4, $5, $6::text, $6::varchar, '[]'::jsonb, 'low', 'ai', $7, 1)`,
      [id, tenantId, psId, poolId, candidateId, `atom content ${id}`, status],
    );
  };

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'submitted', '{}'::jsonb)`, [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot)
       VALUES ($1, $2, $3, 'modeling', '{}'::jsonb)`, [psId, tenantId, intakeId],
    );
    await pool.query(
      `INSERT INTO field_pools (pool_id, tenant_id, product_space_id, gate, compliant, violations,
                                target_atom_min, target_atom_max)
       VALUES ($1, $2, $3, 'approved', TRUE, '[]'::jsonb, 1, 10)`, [poolId, tenantId, psId],
    );
    await pool.query(
      `INSERT INTO atom_batches (batch_id, tenant_id, product_space_id, pool_id, batch_size, source,
                                 sensitive_snapshot, submitted_by)
       VALUES ($1, $2, $3, $4, 4, 'manual', FALSE, 'ops')`, [batchId, tenantId, psId, poolId],
    );
    await candidate(c1, 'pending_evidence');
    await candidate(c2, 'rejected', { reason: 'evidence_timeout' });
    await candidate(c3, 'pending_review', { cluster: clusterId, affinity: 0.3 });
    await candidate(c4, 'pending_review', { cluster: clusterId, affinity: 0.9 });
    await pool.query(
      `INSERT INTO atom_conflicts (conflict_id, candidate_id, type, status, detail)
       VALUES ($1, $2, 'evidence_required', 'blocked', '{}'::jsonb)`, [randomUUID(), c1],
    );
    await pool.query(
      `INSERT INTO ops_todos (todo_id, tenant_id, todo_type, entity_type, entity_id, status,
                              assignee_role, detail, due_at)
       VALUES ($1, $2, 'evidence', 'atom_candidate', $3, 'open', 'operations', '{}'::jsonb, now())`,
      [randomUUID(), tenantId, c1],
    );
    await atom(atom1, c4, 'approved');
    await atom(atom2, c4, 'approved');
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM product_atom_instances WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM atom_conflicts WHERE candidate_id = ANY($1)', [[c1, c2, c3, c4]]);
    await pool.query('DELETE FROM atom_candidates WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM atom_batches WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM field_pools WHERE pool_id = $1', [poolId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.end();
  });

  const post = (url: string, payload: Record<string, unknown>) => app.inject({ method: 'POST', url, payload });

  it('supplements evidence, overrides risk and revives timeout-rejected candidates', async () => {
    const ops = { id: 'ops', roles: ['operations'] };
    const reviewer = { id: 'rev', roles: ['product_reviewer'] };
    const ev = await post(`/api/atom-candidates/${c1}/evidence`, {
      evidence: 'lab report', actor: ops,
    });
    expect(ev.statusCode).toBe(200);
    expect(ev.json()).toEqual(expect.objectContaining({ status: 'pending_review', evidence: 'lab report' }));
    expect((ev.json() as { conflicts: Array<{ resolved_at: string | null }> }).conflicts[0]?.resolved_at).toBeTruthy();
    const todo = await pool.query<{ status: string; resolution: string }>(
      'SELECT status, resolution FROM ops_todos WHERE entity_id = $1', [c1],
    );
    expect(todo.rows[0]).toEqual({ status: 'resolved', resolution: 'evidence_supplied' });

    const forbidden = await post(`/api/atom-candidates/${c1}/risk-override`, {
      level: 'high', reason: 'manual', actor: ops,
    });
    expect(forbidden.statusCode).toBe(403);
    const high = await post(`/api/atom-candidates/${c1}/risk-override`, {
      level: 'high', reason: 'manual', actor: reviewer,
    });
    expect(high.statusCode).toBe(200);
    expect(high.json()).toEqual(expect.objectContaining({ risk_level: 'high', risk_source: 'manual' }));
    expect((high.json() as { conflicts: Array<{ type: string; resolved_at: string | null }> })
      .conflicts.filter((c) => c.resolved_at === null).map((c) => c.type))
      .toEqual(['high_risk_single_review']);
    const low = await post(`/api/atom-candidates/${c1}/risk-override`, {
      level: 'low', reason: 'downgrade', actor: reviewer,
    });
    expect((low.json() as { conflicts: Array<{ resolved_at: string | null }> }).conflicts[0]?.resolved_at).toBeTruthy();

    const revived = await post(`/api/atom-candidates/${c2}/revive`, { actor: ops });
    expect(revived.statusCode).toBe(200);
    expect(revived.json()).toEqual(expect.objectContaining({ status: 'pending_evidence', reject_reason: null }));
    const due = await pool.query('SELECT 1 FROM ops_todos WHERE entity_id = $1 AND status = $2', [c2, 'open']);
    expect(due.rows).toHaveLength(1);
    const rejected = await post(`/api/atom-candidates/${c2}/reject`, { reason: 'bad', actor: reviewer });
    expect(rejected.statusCode).toBe(200);
    expect((rejected.json() as { status: string }).status).toBe('rejected');
  });

  it('resolves clusters and enforces atom lifecycle transitions', async () => {
    const ops = { id: 'ops', roles: ['operations'] };
    const reviewer = { id: 'rev', roles: ['product_reviewer'] };
    const compliance = { id: '@care', roles: ['internal_compliance'] };

    const resolved = await post(`/api/atom-clusters/${clusterId}/resolve`, { actor: reviewer });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json()).toEqual({ cluster_id: clusterId, merged: [c3] });

    expect((await post(`/api/atoms/${atom1}/freeze`, { actor: compliance })).statusCode).toBe(403);
    const frozen = await post(`/api/atoms/${atom1}/freeze`, { actor: ops });
    expect(frozen.statusCode).toBe(200);
    expect((frozen.json() as { status: string }).status).toBe('frozen');
    const suspended = await post(`/api/atoms/${atom1}/compliance-suspend`, { actor: compliance });
    expect(suspended.statusCode).toBe(200);
    expect((suspended.json() as { status: string }).status).toBe('compliance_suspended');
    expect((await post(`/api/atoms/${atom1}/compliance-resume`, { actor: ops })).statusCode).toBe(403);
    expect(((await post(`/api/atoms/${atom1}/compliance-resume`, { actor: compliance })).json() as { status: string }).status).toBe('approved');
    expect(((await post(`/api/atoms/${atom1}/deprecate`, { actor: ops })).json() as { status: string }).status).toBe('deprecated');
    const archived = await post(`/api/atoms/${atom1}/archive`, { actor: ops });
    expect(archived.statusCode).toBe(200);
    expect((archived.json() as { status: string }).status).toBe('archived');
    expect((await post(`/api/atoms/${atom1}/unfreeze`, { actor: ops })).statusCode).toBe(409);

    const rejected = await post(`/api/atoms/${atom2}/reject`, { reason: 'invalid claim', actor: reviewer });
    expect(rejected.statusCode).toBe(200);
    expect((rejected.json() as { status: string }).status).toBe('rejected');
    const missing = await post(`/api/atoms/${randomUUID()}/freeze`, { actor: ops });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'atom not found' });
  });

  it('approves candidates, batch-approves with guards, and restores deprecated atoms', async () => {
    const ops = { id: 'ops', roles: ['operations'] };
    const reviewer = { id: 'rev', roles: ['product_reviewer'] };
    const cApprove = randomUUID();
    const cBatch1 = randomUUID();
    const cBatch2 = randomUUID();
    const cHigh = randomUUID();
    const cRestore = randomUUID();
    const atomRestore = randomUUID();
    await candidate(cApprove, 'pending_review', { evidence: 'lab report' });
    await candidate(cBatch1, 'pending_review', { evidence: 'lab report' });
    await candidate(cBatch2, 'pending_review', { evidence: 'lab report' });
    await candidate(cHigh, 'pending_review', { evidence: 'lab report', risk: 'high' });
    await candidate(cRestore, 'approved');
    await atom(atomRestore, cRestore, 'deprecated');

    expect((await post(`/api/atom-candidates/${cApprove}/approve`, { actor: ops })).statusCode).toBe(403);
    const approved = await post(`/api/atom-candidates/${cApprove}/approve`, { actor: reviewer });
    expect(approved.statusCode).toBe(200);
    const approvedBody = approved.json() as { atom_id: string; candidate_id: string; status: string };
    expect(approvedBody).toMatchObject({ candidate_id: cApprove, status: 'approved' });
    const candRow = await pool.query<{ status: string; approved_atom_id: string }>(
      'SELECT status, approved_atom_id FROM atom_candidates WHERE candidate_id = $1', [cApprove],
    );
    expect(candRow.rows[0]).toEqual({ status: 'approved', approved_atom_id: approvedBody.atom_id });
    const auditApprove = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_id = $1`, [cApprove],
    );
    expect(auditApprove.rows.some((r) => r.action === 'atom.approve')).toBe(true);

    const again = await post(`/api/atom-candidates/${cApprove}/approve`, { actor: reviewer });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ detail: ['gate_not_approvable', 'approved_id_present'] });

    const batch = await post('/api/atom-candidates/batch-approve', {
      candidate_ids: [cBatch1, cBatch2], actor: reviewer,
    });
    expect(batch.statusCode).toBe(200);
    expect((batch.json() as unknown[]).length).toBe(2);
    const batchHigh = await post('/api/atom-candidates/batch-approve', {
      candidate_ids: [cHigh], actor: reviewer,
    });
    expect(batchHigh.statusCode).toBe(409);
    expect(batchHigh.json()).toEqual({ detail: ['bulk_high_critical_forbidden'] });
    const highAtoms = await pool.query(
      `SELECT 1 FROM product_atom_instances WHERE candidate_id = $1`, [cHigh],
    );
    expect(highAtoms.rows).toHaveLength(0);

    expect((await post(`/api/atoms/${atomRestore}/restore`, { actor: reviewer })).statusCode).toBe(403);
    const restored = await post(`/api/atoms/${atomRestore}/restore`, { actor: ops });
    expect(restored.statusCode).toBe(200);
    const restoredBody = restored.json() as { status: string; candidate_id: string; batch_id: string };
    expect(restoredBody.status).toBe('pending_evidence');
    expect(restoredBody.candidate_id).not.toBe(cRestore);
    const auditRestore = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs WHERE entity_id = $1 AND action = 'atom.restore'`, [atomRestore],
    );
    expect(auditRestore.rows[0]?.detail).toMatchObject({ candidate_id: restoredBody.candidate_id, reenters_review: true });

    // Approved candidates created above add their own atom rows; remove them with the product space cleanup.
  });
});
