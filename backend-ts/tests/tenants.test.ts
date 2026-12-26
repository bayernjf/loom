import { randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('tenant admin and customer routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const tenantId = `t-l1-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const runId = randomUUID();
  const adminActor = { id: 'admin1', roles: ['platform_admin'] };
  const query = 'actor_id=admin1&roles=platform_admin';
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM skill_runs WHERE run_id = $1', [runId]);
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1 OR entity_id = $1', [tenantId]);
    await pool.query('DELETE FROM tenants WHERE tenant_id = $1', [tenantId]);
    await pool.end();
  });

  it('provisions, reads, changes plan, pauses/resumes, and reports token usage', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/tenants?actor_id=ops&roles=operations',
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({ detail: 'requires one of roles: platform_admin' });

    const invalidPlan = await app.inject({
      method: 'POST',
      url: '/api/admin/tenants',
      payload: { tenant_id: tenantId, plan: 'gold', actor: adminActor },
    });
    expect(invalidPlan.statusCode).toBe(422);

    const forbiddenWrite = await app.inject({
      method: 'POST',
      url: '/api/admin/tenants',
      payload: { tenant_id: tenantId, plan: 'trial', actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(forbiddenWrite.statusCode).toBe(403);

    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/tenants',
      payload: { tenant_id: tenantId, name: 'L1 Tenant', plan: 'trial', actor: adminActor },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      tenant_id: tenantId,
      name: 'L1 Tenant',
      plan: 'trial',
      status: 'trial',
      monthly_token_quota: 500_000,
      detail: {},
    });

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/admin/tenants',
      payload: { tenant_id: tenantId, plan: 'trial', actor: adminActor },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({ detail: `tenant already exists: ${tenantId}` });

    const list = await app.inject({ method: 'GET', url: `/api/admin/tenants?${query}` });
    expect(list.statusCode).toBe(200);
    expect((list.json() as Array<{ tenant_id: string }>).some((row) => row.tenant_id === tenantId)).toBe(true);

    const detail = await app.inject({ method: 'GET', url: `/api/admin/tenants/${tenantId}?${query}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      tenant_id: tenantId,
      onboarding: { intakes: 0, product_spaces: 0, first_modeling_started: false },
    });

    const customer = await app.inject({ method: 'GET', url: `/api/tenants/${tenantId}` });
    expect(customer.statusCode).toBe(200);
    expect(customer.json()).toMatchObject({ tenant_id: tenantId, plan: 'trial', status: 'trial' });
    expect(customer.json()).not.toHaveProperty('detail');

    const missing = await app.inject({ method: 'GET', url: `/api/admin/tenants/no-such?${query}` });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'tenant not found: no-such' });

    const pause = await app.inject({
      method: 'POST',
      url: `/api/admin/tenants/${tenantId}/pause`,
      payload: { actor: adminActor },
    });
    expect(pause.statusCode).toBe(200);
    expect(pause.json()).toMatchObject({ status: 'paused' });

    const pauseAgain = await app.inject({
      method: 'POST',
      url: `/api/admin/tenants/${tenantId}/pause`,
      payload: { actor: adminActor },
    });
    expect(pauseAgain.statusCode).toBe(409);
    expect(pauseAgain.json()).toEqual({ detail: 'tenant is already paused' });

    const resume = await app.inject({
      method: 'POST',
      url: `/api/admin/tenants/${tenantId}/resume`,
      payload: { actor: adminActor },
    });
    expect(resume.statusCode).toBe(200);
    expect(resume.json()).toMatchObject({ status: 'active' });

    const resumeAgain = await app.inject({
      method: 'POST',
      url: `/api/admin/tenants/${tenantId}/resume`,
      payload: { actor: adminActor },
    });
    expect(resumeAgain.statusCode).toBe(409);
    expect((resumeAgain.json() as { detail: string }).detail).toContain('tenant is not paused');

    const plan = await app.inject({
      method: 'POST',
      url: `/api/admin/tenants/${tenantId}/change-plan`,
      payload: { plan: 'pro', actor: adminActor },
    });
    expect(plan.statusCode).toBe(200);
    expect(plan.json()).toMatchObject({ plan: 'pro', monthly_token_quota: 5_000_000, status: 'active' });

    await pool.query(
      `INSERT INTO skill_runs (run_id, skill_id, tenant_id, status, source, input_tokens, output_tokens)
       VALUES ($1, 'test-skill', $2, 'succeeded', 'test', 100, 50)`,
      [runId, tenantId],
    );
    const usage = await app.inject({
      method: 'GET',
      url: `/api/admin/tenants/${tenantId}/token-usage?${query}`,
    });
    expect(usage.statusCode).toBe(200);
    expect(usage.json()).toMatchObject({
      tenant_id: tenantId,
      runs: 1,
      input_tokens: 100,
      output_tokens: 50,
      used_tokens: 150,
      monthly_token_quota: 5_000_000,
      over_quota: false,
    });

    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE tenant_id = $1 ORDER BY created_at`,
      [tenantId],
    );
    expect(audit.rows.map((row) => row.action)).toEqual([
      'tenant.provisioned',
      'tenant.paused',
      'tenant.resumed',
      'tenant.plan_changed',
    ]);
  });
});
