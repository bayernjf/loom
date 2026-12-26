import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { issueClientKey } from '../src/core/client_auth.js';
import { PLATFORM_ADMIN } from '../src/core/rbac.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('intake transitions and C1 ops decision', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-if-${suffix}`;
  const otherTenantId = `zz-if-other-${suffix}`;
  const commonFid = `zz_common_${suffix}`;
  const usageCode = `zu_${suffix}`;
  const industry = `zz_ind_${suffix}`;
  const intakeIds: string[] = [];
  const tokenIds: string[] = [];
  const opsKeyId = randomUUID();
  const opsStaffId = `zz-if-ops-${suffix}`;
  const opsSecret = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const reviewerKeyId = randomUUID();
  const reviewerSecret = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const opsAuth = { authorization: `Bearer ${opsSecret}` };
  const reviewerAuth = { authorization: `Bearer ${reviewerSecret}` };
  const ops = { id: 'spoof', roles: ['operations'] };
  let clientSecret = '';
  let app: FastifyInstance;

  async function seedIntake(
    status: string,
    options: { tenant?: string; profile?: Record<string, string> } = {},
  ): Promise<string> {
    const id = randomUUID();
    intakeIds.push(id);
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [id, options.tenant ?? tenantId, status, JSON.stringify(options.profile ?? {})],
    );
    return id;
  }

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO g2_fields (fid, cat, field_name, status)
       VALUES ($1, 'common', 'ZZ Common', 'active')`,
      [commonFid],
    );
    await pool.query(
      `INSERT INTO content_goals (code, color, ratio_min, ratio_max, status, created_at, updated_at)
       VALUES ($1, '#123456', 0, 1, 'active', now(), now())`,
      [usageCode],
    );
    await pool.query(
      `INSERT INTO c1_industry_thresholds
         (industry, keywords, threshold, sensitive, enabled, is_default, updated_at)
       VALUES ($1, '[]'::jsonb, 0.7, TRUE, TRUE, FALSE, now())`,
      [industry],
    );
    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, created_by)
       VALUES ($1, $2, 'ZZ Intake Ops', '["operations"]'::jsonb, $3, $4, 'test'),
              ($5, $6, 'ZZ Intake Reviewer', '["product_reviewer"]'::jsonb, $7, $8, 'test')`,
      [
        opsKeyId,
        opsStaffId,
        hashKey(opsSecret),
        opsSecret.slice(0, 12),
        reviewerKeyId,
        `zz-if-rev-${suffix}`,
        hashKey(reviewerSecret),
        reviewerSecret.slice(0, 12),
      ],
    );
    const issued = await issueClientKey(
      pool,
      { tenantId, clientName: `zz-if-client-${suffix}` },
      { id: 'issuer', roles: [PLATFORM_ADMIN] },
      'staff_token',
    );
    clientSecret = issued.secret;
    tokenIds.push(issued.row.token_id);
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = ANY($1) OR entity_id = ANY($2)', [
      [tenantId, otherTenantId],
      intakeIds,
    ]);
    await pool.query('DELETE FROM product_spaces WHERE intake_id = ANY($1)', [intakeIds]);
    await pool.query('DELETE FROM ops_todos WHERE entity_id = ANY($1)', [intakeIds]);
    await pool.query('DELETE FROM c1_records WHERE intake_id = ANY($1)', [intakeIds]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = ANY($1)', [intakeIds]);
    await pool.query('DELETE FROM g2_fields WHERE fid = $1', [commonFid]);
    await pool.query('DELETE FROM content_goals WHERE code = $1', [usageCode]);
    await pool.query('DELETE FROM c1_industry_thresholds WHERE industry = $1', [industry]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, reviewerKeyId]]);
    if (tokenIds.length) {
      await pool.query('DELETE FROM client_access_tokens WHERE token_id = ANY($1)', [tokenIds]);
    }
    await pool.end();
  });

  it('dual-gates transitions, enforces tenant scope and submit validations', async () => {
    const intakeId = await seedIntake('draft');
    const otherId = await seedIntake('draft', { tenant: otherTenantId });
    const noAuth = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/transitions`,
      payload: { event: 'submit', actor: { id: 'x', roles: [] } },
    });
    expect(noAuth.statusCode).toBe(401);

    const crossTenant = await app.inject({
      method: 'POST',
      url: `/api/intakes/${otherId}/transitions`,
      headers: { authorization: `Bearer ${clientSecret}` },
      payload: { event: 'submit', actor: { id: 'x', roles: [] } },
    });
    expect(crossTenant.statusCode).toBe(404);
    expect(crossTenant.json()).toEqual({ detail: 'intake not found' });

    const missing = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/transitions`,
      headers: { authorization: `Bearer ${clientSecret}` },
      payload: { event: 'submit', actor: { id: 'x', roles: [] } },
    });
    expect(missing.statusCode).toBe(422);
    const missingFids = (
      missing.json() as { detail: { missing_fids: string[] } }
    ).detail.missing_fids;
    expect(missingFids).toContain(commonFid);

    const commonRows = await pool.query<{ fid: string }>(
      `SELECT fid FROM g2_fields WHERE cat = 'common' AND status = 'active'`,
    );
    const fullProfile = Object.fromEntries(commonRows.rows.map((row) => [row.fid, 'ok']));
    await pool.query(
      `UPDATE product_intake_applications SET profile = $2::jsonb WHERE intake_id = $1`,
      [intakeId, JSON.stringify({ ...fullProfile, f_content_usage: 'nope' })],
    );
    const invalidUsage = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/transitions`,
      headers: { authorization: `Bearer ${clientSecret}` },
      payload: { event: 'submit', actor: { id: 'x', roles: [] } },
    });
    expect(invalidUsage.statusCode).toBe(422);
    expect(String((invalidUsage.json() as { detail: string }).detail)).toContain('Q25');

    await pool.query(
      `UPDATE product_intake_applications SET profile = $2::jsonb WHERE intake_id = $1`,
      [intakeId, JSON.stringify({ ...fullProfile, f_content_usage: usageCode })],
    );
    const submitted = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/transitions`,
      headers: { authorization: `Bearer ${clientSecret}` },
      payload: { event: 'submit', actor: { id: 'x', roles: [] } },
    });
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json()).toMatchObject({ intake_id: intakeId, status: 'ai_recognizing' });

    const illegal = await app.inject({
      method: 'POST',
      url: `/api/intakes/${intakeId}/transitions`,
      headers: { authorization: `Bearer ${clientSecret}` },
      payload: { event: 'review_approve', actor: { id: 'x', roles: [] } },
    });
    expect(illegal.statusCode).toBe(409);
    expect(illegal.json()).toEqual({
      detail: 'event review_approve is not valid in state ai_recognizing',
    });

    const terminalId = await seedIntake('rejected');
    const terminal = await app.inject({
      method: 'POST',
      url: `/api/intakes/${terminalId}/transitions`,
      headers: { authorization: `Bearer ${clientSecret}` },
      payload: { event: 'review_approve', actor: { id: 'x', roles: [] } },
    });
    expect(terminal.statusCode).toBe(409);
    expect(terminal.json()).toEqual({
      detail: 'rejected is terminal and accepts no events',
    });
  });

  it('enforces transition role gates and creates product spaces on start_modeling with derived flags', async () => {
    const categoryId = await seedIntake('category_creating');
    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/intakes/${categoryId}/transitions`,
      headers: { authorization: `Bearer ${clientSecret}` },
      payload: { event: 'b2_approved', actor: { id: 'x', roles: ['operations'] } },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({
      detail: 'event b2_approved requires role operations',
    });
    const approved = await app.inject({
      method: 'POST',
      url: `/api/intakes/${categoryId}/transitions`,
      headers: { authorization: `Bearer ${clientSecret}` },
      payload: { event: 'b2_approved', actor: { id: 'x', roles: [] } },
    });
    expect(approved.statusCode).toBe(403);

    const staffApproved = await app.inject({
      method: 'POST',
      url: `/api/intakes/${categoryId}/transitions`,
      headers: opsAuth,
      payload: { event: 'b2_approved', actor: { id: 'x', roles: [] } },
    });
    expect(staffApproved.statusCode).toBe(200);
    expect(staffApproved.json()).toMatchObject({ status: 'pending_params' });

    const modelingId = await seedIntake('approved', {
      profile: { f_name: 'demo' },
    });
    await pool.query(
      `INSERT INTO c1_records
         (record_id, tenant_id, intake_id, signals, conf, industry, branch, top_candidates,
          top_gap, created_at)
       VALUES ($1, $2, $3, '{}'::jsonb, 0.9, $4, 'direct_approve', '[]'::jsonb, NULL, now())`,
      [randomUUID(), tenantId, modelingId, industry],
    );
    const modeling = await app.inject({
      method: 'POST',
      url: `/api/intakes/${modelingId}/transitions`,
      headers: opsAuth,
      payload: { event: 'start_modeling', actor: { id: 'x', roles: [] } },
    });
    expect(modeling.statusCode).toBe(200);
    expect(modeling.json()).toMatchObject({ status: 'modeling' });
    const space = await pool.query<{
      lifecycle: string;
      industry_tag: string;
      sensitive_industry: boolean;
      profile_snapshot: Record<string, string>;
    }>(
      `SELECT lifecycle, industry_tag, sensitive_industry, profile_snapshot
         FROM product_spaces WHERE intake_id = $1`,
      [modelingId],
    );
    expect(space.rows[0]).toMatchObject({
      lifecycle: 'modeling',
      industry_tag: industry,
      sensitive_industry: true,
      profile_snapshot: { f_name: 'demo' },
    });
    const audit = await pool.query<{ detail: Record<string, unknown> }>(
      `SELECT detail FROM audit_logs
        WHERE action = 'intake.start_modeling' AND entity_id = $1`,
      [modelingId],
    );
    expect(audit.rows[0]?.detail).toMatchObject({
      from: 'approved',
      to: 'modeling',
      space_created: true,
    });
  });

  it('requires verified operations for ops-decision and applies select/reject_all', async () => {
    const selectId = await seedIntake('pending_confirm');
    const candidateA = randomUUID();
    const candidateB = randomUUID();
    await pool.query(
      `INSERT INTO c1_records
         (record_id, tenant_id, intake_id, signals, conf, industry, branch, top_candidates,
          top_gap, created_at)
       VALUES ($1, $2, $3, '{}'::jsonb, 0.62, $4, 'ops_assist', $5::jsonb, 0.05, now())`,
      [
        randomUUID(),
        tenantId,
        selectId,
        industry,
        JSON.stringify([
          { category_id: candidateA, conf: 0.62 },
          { category_id: candidateB, conf: 0.57 },
        ]),
      ],
    );
    const todoRes = await pool.query<{ todo_id: string }>(
      `INSERT INTO ops_todos
         (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role,
          detail, due_at, created_at)
       VALUES (gen_random_uuid(), $1, 'ops_assist_category', 'product_intake_application',
               $2, 'open', 'operations', '{}'::jsonb, now() + interval '1 day', now())
       RETURNING todo_id`,
      [tenantId, selectId],
    );
    const todoId = todoRes.rows[0]!.todo_id;

    const noToken = await app.inject({
      method: 'POST',
      url: `/api/intakes/${selectId}/ops-decision`,
      payload: { decision: 'select', category_id: candidateA, actor: ops },
    });
    expect(noToken.statusCode).toBe(401);
    const reviewer = await app.inject({
      method: 'POST',
      url: `/api/intakes/${selectId}/ops-decision`,
      headers: reviewerAuth,
      payload: { decision: 'select', category_id: candidateA, actor: ops },
    });
    expect(reviewer.statusCode).toBe(403);

    const unknownDecision = await app.inject({
      method: 'POST',
      url: `/api/intakes/${selectId}/ops-decision`,
      headers: opsAuth,
      payload: { decision: 'weird', actor: ops },
    });
    expect(unknownDecision.statusCode).toBe(422);

    const invalidCategory = await app.inject({
      method: 'POST',
      url: `/api/intakes/${selectId}/ops-decision`,
      headers: opsAuth,
      payload: { decision: 'select', category_id: randomUUID(), actor: ops },
    });
    expect(invalidCategory.statusCode).toBe(422);
    expect(invalidCategory.json()).toEqual({
      detail: 'category_id must be one of the AI top candidates',
    });

    const selected = await app.inject({
      method: 'POST',
      url: `/api/intakes/${selectId}/ops-decision`,
      headers: opsAuth,
      payload: { decision: 'select', category_id: candidateA, actor: ops },
    });
    expect(selected.statusCode).toBe(200);
    expect(selected.json()).toMatchObject({
      todo_id: todoId,
      status: 'resolved',
      todo_type: 'ops_assist_category',
    });
    const intake = await pool.query<{ status: string }>(
      'SELECT status FROM product_intake_applications WHERE intake_id = $1',
      [selectId],
    );
    expect(intake.rows[0]?.status).toBe('submitted');
    const record = await pool.query<{ selected_category_id: string }>(
      'SELECT selected_category_id FROM c1_records WHERE intake_id = $1',
      [selectId],
    );
    expect(record.rows[0]?.selected_category_id).toBe(candidateA);

    const rejectId = await seedIntake('pending_confirm');
    await pool.query(
      `INSERT INTO c1_records
         (record_id, tenant_id, intake_id, signals, conf, industry, branch, top_candidates,
          top_gap, created_at)
       VALUES ($1, $2, $3, '{}'::jsonb, 0.62, $4, 'ops_assist', '[]'::jsonb, NULL, now())`,
      [randomUUID(), tenantId, rejectId, industry],
    );
    await pool.query(
      `INSERT INTO ops_todos
         (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role,
          detail, due_at, created_at)
       VALUES (gen_random_uuid(), $1, 'ops_assist_category', 'product_intake_application',
               $2, 'open', 'operations', '{}'::jsonb, now() + interval '1 day', now())`,
      [tenantId, rejectId],
    );
    const missingPending = await app.inject({
      method: 'POST',
      url: `/api/intakes/${rejectId}/ops-decision`,
      headers: opsAuth,
      payload: { decision: 'reject_all', actor: ops },
    });
    expect(missingPending.statusCode).toBe(422);
    const pendingId = randomUUID();
    const rejectedAll = await app.inject({
      method: 'POST',
      url: `/api/intakes/${rejectId}/ops-decision`,
      headers: opsAuth,
      payload: { decision: 'reject_all', category_pending_id: pendingId, actor: ops },
    });
    expect(rejectedAll.statusCode).toBe(200);
    expect(rejectedAll.json()).toMatchObject({ status: 'cancelled' });
    const rejectedIntake = await pool.query<{ status: string; category_pending_id: string }>(
      'SELECT status, category_pending_id FROM product_intake_applications WHERE intake_id = $1',
      [rejectId],
    );
    expect(rejectedIntake.rows[0]).toEqual({
      status: 'category_creating',
      category_pending_id: pendingId,
    });
    const audits = await pool.query<{ action: string; actor_id: string }>(
      `SELECT action, actor_id FROM audit_logs
        WHERE action IN ('c1.ops_select', 'c1.ops_reject_all') AND entity_id = ANY($1)`,
      [[selectId, rejectId]],
    );
    expect(audits.rows).toEqual(
      expect.arrayContaining([
        { action: 'c1.ops_select', actor_id: opsStaffId },
        { action: 'c1.ops_reject_all', actor_id: opsStaffId },
      ]),
    );
  });
});
