import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('atom candidate AI evidence supplement route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-aie-${suffix}`;
  const intakeId = randomUUID();
  const psId = randomUUID();
  const poolId = randomUUID();
  const batchId = randomUUID();
  const candidateId = randomUUID();
  const evidenceConflict = randomUUID();
  const highRiskConflict = randomUUID();
  const modelId = randomUUID();
  const opsKeyId = randomUUID();
  const reviewerKeyId = randomUUID();
  const opsToken = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const reviewerToken = `loom_staff_${randomBytes(24).toString('base64url')}`;
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    for (const [keyId, staffId, role, token] of [
      [opsKeyId, 's-ai-ops', 'operations', opsToken],
      [reviewerKeyId, 's-ai-rev', 'product_reviewer', reviewerToken],
    ] as const) {
      await pool.query(
        `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
         VALUES ($1, $2, $2, $3::jsonb, $4, $5, 'active')`,
        [keyId, staffId, JSON.stringify([role]), hashKey(token), token.slice(0, 12)],
      );
    }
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
       VALUES ($1, $2, $3, $4, 1, 'manual', FALSE, 'ops')`, [batchId, tenantId, psId, poolId],
    );
    await pool.query(
      `INSERT INTO atom_candidates
         (candidate_id, tenant_id, batch_id, product_space_id, pool_id, content, normalized,
          risk_level, risk_source, matched_words, affinity, low_affinity, aliases, status,
          reject_reason, cluster_id, evidence, evidence_due_at)
       VALUES ($1, $2, $3, $4, $5, '拍照清晰', '拍照清晰', 'high', 'ai', '[]'::jsonb, 0.9,
               FALSE, '[]'::jsonb, 'pending_evidence', NULL, NULL, NULL, now() + interval '1 day')`,
      [candidateId, tenantId, batchId, psId, poolId],
    );
    await pool.query(
      `INSERT INTO atom_conflicts (conflict_id, candidate_id, type, status, detail)
       VALUES ($1, $2, 'evidence_required', 'blocked', '{}'::jsonb),
              ($3, $2, 'high_risk_single_review', 'open', '{}'::jsonb)`,
      [evidenceConflict, candidateId, highRiskConflict],
    );
    await pool.query(
      `INSERT INTO ops_todos (todo_id, tenant_id, todo_type, entity_type, entity_id, status,
                              assignee_role, detail, due_at)
       VALUES ($1, $2, 'evidence', 'atom_candidate', $3, 'open', 'operations', '{}'::jsonb, now())`,
      [randomUUID(), tenantId, candidateId],
    );
    await pool.query(
      `INSERT INTO ai_models (model_id, model_code, provider, capability, status)
       VALUES ($1, $2, 'synthetic', 'chat', 'active')`,
      [modelId, `synthetic-ev-${suffix}`],
    );
    await pool.query(
      "INSERT INTO ai_scene_routes (scene, model_id) VALUES ('ATOM-EVIDENCE', $1)",
      [modelId],
    );
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM atom_conflicts WHERE candidate_id = $1', [candidateId]);
    await pool.query('DELETE FROM atom_candidates WHERE candidate_id = $1', [candidateId]);
    await pool.query('DELETE FROM atom_batches WHERE batch_id = $1', [batchId]);
    await pool.query('DELETE FROM field_pools WHERE pool_id = $1', [poolId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query("DELETE FROM ai_scene_routes WHERE scene = 'ATOM-EVIDENCE'");
    await pool.query('DELETE FROM ai_models WHERE model_id = $1', [modelId]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, reviewerKeyId]]);
    await pool.end();
  });

  it('supplements evidence, resolves evidence conflict and todo, and writes audit', async () => {
    const url = `/api/atom-candidates/${candidateId}/evidence/ai-supplement`;
    const payload = { actor: { id: 'ops', roles: ['operations'] } };
    const reviewer = await app.inject({
      method: 'POST', url, headers: { authorization: `Bearer ${reviewerToken}` }, payload,
    });
    expect(reviewer.statusCode).toBe(403);

    const missing = await app.inject({
      method: 'POST', url: `/api/atom-candidates/${randomUUID()}/evidence/ai-supplement`,
      headers: { authorization: `Bearer ${opsToken}` }, payload,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'candidate not found' });

    const res = await app.inject({
      method: 'POST', url, headers: { authorization: `Bearer ${opsToken}` }, payload,
    });
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data).toMatchObject({
      candidate_id: candidateId, status: 'pending_review', evidence_due_at: null,
    });
    expect(data.evidence).toContain('AI 补证');
    expect(data.evidence).toContain('拍照清晰');
    const openTypes = data.conflicts.filter((c: { resolved_at: string | null }) => c.resolved_at === null)
      .map((c: { type: string }) => c.type);
    expect(openTypes).toEqual(['high_risk_single_review']);

    const todo = await pool.query('SELECT status, resolution FROM ops_todos WHERE entity_id = $1', [candidateId]);
    expect(todo.rows).toEqual([{ status: 'resolved', resolution: 'evidence_ai_supplied' }]);
    const audit = await pool.query(
      "SELECT action, detail FROM audit_logs WHERE entity_id = $1 AND action = 'atom.evidence_ai_supplement'",
      [candidateId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].detail).toMatchObject({ model_code: `synthetic-ev-${suffix}`, truncated: false });

    const again = await app.inject({
      method: 'POST', url, headers: { authorization: `Bearer ${opsToken}` }, payload,
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ detail: 'candidate is pending_review, not pending_evidence' });
  });
});
