import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('pcp recalc candidate routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const platform = `rp-${suffix}`;
  const pcpId = randomUUID();
  const opsStaffId = randomUUID();
  const dictStaffId = randomUUID();
  const opsKeyId = randomUUID();
  const dictKeyId = randomUUID();
  const opsToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const dictToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  let app: ReturnType<typeof buildApp>;
  const intakeId = randomUUID();
  const productSpaceId = `ps-${suffix}`;
  const tenantId = `t-${suffix}`;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'ops', '["operations"]'::jsonb, $3, $4, 'active'),
              ($5, $6, 'dict', '["dictionary_admin"]'::jsonb, $7, $8, 'active')`,
      [
        opsKeyId, opsStaffId, hashKey(opsToken), opsToken.slice(0, 12),
        dictKeyId, dictStaffId, hashKey(dictToken), dictToken.slice(0, 12),
      ],
    );
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'field_pool_planning', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, profile_snapshot)
       VALUES ($1, $2, $3, '{}'::jsonb)`,
      [productSpaceId, tenantId, intakeId],
    );
    await pool.query(
      `INSERT INTO pcp_weight_tables
         (pcp_id, tenant_id, product_space_id, platform, template_code, weights, status, created_by)
       VALUES ($1, $2, $3, $4, 'tpl', $5::jsonb, 'active', 'test')`,
      [pcpId, tenantId, productSpaceId, platform, JSON.stringify({ goal: 0.5, tone: 0.3 })],
    );
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query(
      `DELETE FROM audit_logs
        WHERE created_at >= $1
          AND (entity_id = $2 OR entity_id IN (
            SELECT candidate_id FROM pcp_recalc_candidates WHERE pcp_id = $2
          ))`,
      [auditStartedAt, pcpId],
    );
    await pool.query('DELETE FROM pcp_recalc_candidates WHERE pcp_id = $1', [pcpId]);
    await pool.query('DELETE FROM pcp_weight_tables WHERE pcp_id = $1', [pcpId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, dictKeyId]]);
    await pool.end();
  });

  it('creates, rejects, approves and audits recalc candidates with step limits', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/pcp-recalc/candidates?actor_id=u&roles=product_reviewer',
    });
    expect(forbidden.statusCode).toBe(403);

    const listed = await app.inject({
      method: 'GET',
      url: `/api/admin/pcp-recalc/candidates?actor_id=u&roles=operations&status=pending`,
    });
    expect(listed.statusCode).toBe(200);
    expect((listed.json() as Array<{ pcp_id: string }>).some((row) => row.pcp_id === pcpId)).toBe(false);

    const noToken = await app.inject({
      method: 'POST',
      url: '/api/admin/pcp-recalc/candidates',
      payload: { pcp_id: pcpId, proposed_weights: { goal: 0.52 }, actor: { id: 'u', roles: [] } },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongToken = await app.inject({
      method: 'POST',
      url: '/api/admin/pcp-recalc/candidates',
      headers: { authorization: `Bearer ${dictToken}` },
      payload: { pcp_id: pcpId, proposed_weights: { goal: 0.52 }, actor: { id: 'u', roles: [] } },
    });
    expect(wrongToken.statusCode).toBe(403);

    const missingPcp = await app.inject({
      method: 'POST',
      url: '/api/admin/pcp-recalc/candidates',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { pcp_id: randomUUID(), proposed_weights: { goal: 0.52 }, actor: { id: 'u', roles: [] } },
    });
    expect(missingPcp.statusCode).toBe(404);

    const invalidWeights = await app.inject({
      method: 'POST',
      url: '/api/admin/pcp-recalc/candidates',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        pcp_id: pcpId, proposed_weights: { goal: 0.5, bogus: 0.1 }, actor: { id: 'u', roles: [] },
      },
    });
    expect(invalidWeights.statusCode).toBe(422);
    expect(invalidWeights.json()).toEqual({ detail: { violations: ['unknown_weight_keys:bogus'] } });

    const stepRow = await pool.query(`SELECT value FROM config_items WHERE key = 'platform.recalc_step'`);
    const step = Number(stepRow.rows[0]?.value ?? 0.05);
    const bigStep = await app.inject({
      method: 'POST',
      url: '/api/admin/pcp-recalc/candidates',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { pcp_id: pcpId, proposed_weights: { goal: 0.6 }, actor: { id: 'u', roles: [] } },
    });
    expect(bigStep.statusCode).toBe(422);
    expect(bigStep.json()).toEqual({
      detail: `recalc step exceeded: goal: |0.5->0.6| > ${step} (use manual direct-edit PUT)`,
    });

    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/pcp-recalc/candidates',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        pcp_id: pcpId, proposed_weights: { goal: 0.53, tone: 0.3, action: 0.1 },
        actor: { id: 'u', roles: [] },
      },
    });
    expect(created.statusCode).toBe(201);
    const first = created.json() as Record<string, unknown>;
    const firstId = String(first.candidate_id);
    expect(first).toMatchObject({
      pcp_id: pcpId, tenant_id: tenantId, product_space_id: productSpaceId,
      platform, source: 'manual', status: 'pending', rejected_reason: null,
      proposed_weights: { goal: 0.53, tone: 0.3, action: 0.1 },
      change_list: [{ field: 'goal', old: 0.5, new: 0.53, reason: 'recalc candidate (manual)' }],
    });
    expect(typeof first.created_at).toBe('string');

    const duplicatePending = await app.inject({
      method: 'POST',
      url: '/api/admin/pcp-recalc/candidates',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { pcp_id: pcpId, proposed_weights: { goal: 0.54 }, actor: { id: 'u', roles: [] } },
    });
    expect(duplicatePending.statusCode).toBe(409);
    expect(duplicatePending.json()).toEqual({
      detail: `pending candidate exists: ${firstId}`,
    });

    const rejectNoToken = await app.inject({
      method: 'POST',
      url: `/api/admin/pcp-recalc/candidates/${firstId}/reject`,
      payload: { reason: 'nope', actor: { id: 'u', roles: [] } },
    });
    expect(rejectNoToken.statusCode).toBe(401);

    const rejectEmpty = await app.inject({
      method: 'POST',
      url: `/api/admin/pcp-recalc/candidates/${firstId}/reject`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { reason: '', actor: { id: 'u', roles: [] } },
    });
    expect(rejectEmpty.statusCode).toBe(422);

    const rejected = await app.inject({
      method: 'POST',
      url: `/api/admin/pcp-recalc/candidates/${firstId}/reject`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { reason: 'too small', actor: { id: 'u', roles: [] } },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json()).toMatchObject({
      candidate_id: firstId, status: 'rejected', rejected_reason: 'too small',
    });

    const rejectedList = await app.inject({
      method: 'GET',
      url: '/api/admin/pcp-recalc/candidates?actor_id=u&roles=platform_admin&status=rejected',
    });
    expect((rejectedList.json() as Array<{ candidate_id: string }>).some((row) => row.candidate_id === firstId)).toBe(true);

    const second = await app.inject({
      method: 'POST',
      url: '/api/admin/pcp-recalc/candidates',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { pcp_id: pcpId, proposed_weights: { goal: 0.52, tone: 0.3 }, actor: { id: 'u', roles: [] } },
    });
    expect(second.statusCode).toBe(201);
    const secondId = String((second.json() as { candidate_id: string }).candidate_id);

    const approveNoToken = await app.inject({
      method: 'POST',
      url: `/api/admin/pcp-recalc/candidates/${secondId}/approve`,
      payload: { actor: { id: 'u', roles: [] } },
    });
    expect(approveNoToken.statusCode).toBe(401);

    const approved = await app.inject({
      method: 'POST',
      url: `/api/admin/pcp-recalc/candidates/${secondId}/approve`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { actor: { id: 'u', roles: [] } },
    });
    expect(approved.statusCode).toBe(200);
    const approvedBody = approved.json() as Record<string, unknown>;
    expect(approvedBody).toMatchObject({
      candidate_id: secondId, status: 'approved', approved_by: opsStaffId,
      proposed_weights: { goal: 0.52, tone: 0.3 },
    });
    expect(typeof approvedBody.approved_at).toBe('string');

    const pcpRow = await pool.query(
      `SELECT weights, template_code FROM pcp_weight_tables WHERE pcp_id = $1`,
      [pcpId],
    );
    expect(pcpRow.rows[0]).toEqual({ weights: { goal: 0.52, tone: 0.3 }, template_code: null });

    const approveAgain = await app.inject({
      method: 'POST',
      url: `/api/admin/pcp-recalc/candidates/${secondId}/approve`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { actor: { id: 'u', roles: [] } },
    });
    expect(approveAgain.statusCode).toBe(404);

    const rejectAfterApprove = await app.inject({
      method: 'POST',
      url: `/api/admin/pcp-recalc/candidates/${secondId}/reject`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { reason: 'late', actor: { id: 'u', roles: [] } },
    });
    expect(rejectAfterApprove.statusCode).toBe(404);

    const appliedAudit = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs WHERE entity_id = $1 ORDER BY created_at`,
      [pcpId],
    );
    expect(appliedAudit.rows.map((row) => row.action)).toEqual(['pcp.recalc_applied']);
    expect(appliedAudit.rows[0]?.detail).toMatchObject({
      candidate_id: secondId,
      before: { goal: 0.5, tone: 0.3 },
      after: { goal: 0.52, tone: 0.3 },
      change_list: [{ field: 'goal', old: 0.5, new: 0.52, reason: 'recalc candidate (manual)' }],
    });

    const candidateAudits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY created_at`,
      [secondId],
    );
    expect(candidateAudits.rows.map((row) => row.action)).toEqual([
      'pcp.recalc_candidate_created',
      'pcp.recalc_approved',
    ]);
  });
});
