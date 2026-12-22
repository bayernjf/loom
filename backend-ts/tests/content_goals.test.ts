import { randomBytes } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('content-goals dictionary routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const code = 'ENGAGEMENT';
  const suffix = `${Date.now()}-${randomBytes(3).toString('hex')}`;
  let original: Record<string, unknown> | undefined;
  let app: ReturnType<typeof buildApp>;
  let auditStartedAt: string;

  beforeAll(async () => {
    const result = await pool.query(
      'SELECT color, ratio_min, ratio_max, status, updated_at FROM content_goals WHERE code = $1',
      [code],
    );
    original = result.rows[0];
    auditStartedAt = new Date(Date.now() - 1000).toISOString();
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (original) {
      await pool.query(
        `UPDATE content_goals
            SET color = $2, ratio_min = $3, ratio_max = $4, status = $5, updated_at = $6
          WHERE code = $1`,
        [code, original.color, original.ratio_min, original.ratio_max, original.status, original.updated_at],
      );
    }
    await pool.query(
      `DELETE FROM audit_logs
        WHERE entity_type = 'content_goal' AND entity_id = $1 AND created_at >= $2`,
      [code, auditStartedAt],
    );
    await pool.end();
  });

  it('lists active goals and enforces query actor roles', async () => {
    const missing = await app.inject({ method: 'GET', url: '/api/admin/content-goals' });
    expect(missing.statusCode).toBe(422);

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/content-goals?actor_id=u1&roles=product_reviewer',
    });
    expect(forbidden.statusCode).toBe(403);

    for (const role of ['dictionary_admin', 'platform_admin', 'operations']) {
      const ok = await app.inject({
        method: 'GET',
        url: `/api/admin/content-goals?actor_id=u1&roles=${role}`,
      });
      expect(ok.statusCode).toBe(200);
      expect((ok.json() as Array<Record<string, unknown>>).every((row) => row.status === 'active')).toBe(true);
    }
  });

  it('upserts and archives a goal with role gates, validation, and audit', async () => {
    const forbidden = await app.inject({
      method: 'PUT',
      url: '/api/admin/content-goals',
      payload: {
        code,
        color: '#123456',
        ratio_min: 0.1,
        ratio_max: 0.5,
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({ detail: 'contentGoals edit requires dictionary_admin role' });

    const badRange = await app.inject({
      method: 'PUT',
      url: '/api/admin/content-goals',
      payload: {
        code,
        ratio_min: 0.8,
        ratio_max: 0.2,
        actor: { id: 'dict', roles: ['dictionary_admin'] },
      },
    });
    expect(badRange.statusCode).toBe(422);
    expect(badRange.json()).toEqual({ detail: 'ratio_min must be <= ratio_max' });

    const invalidCode = await app.inject({
      method: 'PUT',
      url: '/api/admin/content-goals',
      payload: { code: 'NOPE', actor: { id: 'dict', roles: ['dictionary_admin'] } },
    });
    expect(invalidCode.statusCode).toBe(422);

    const upsert = await app.inject({
      method: 'PUT',
      url: '/api/admin/content-goals',
      payload: {
        code,
        color: `#${randomBytes(3).toString('hex')}`,
        ratio_min: 0.2,
        ratio_max: 0.6,
        actor: { id: 'dict', roles: ['dictionary_admin'] },
      },
    });
    expect(upsert.statusCode).toBe(200);
    expect(upsert.json()).toMatchObject({ code, ratio_min: 0.2, ratio_max: 0.6, status: 'active' });

    const archive = await app.inject({
      method: 'POST',
      url: `/api/admin/content-goals/${code}/archive`,
      payload: { actor: { id: 'dict', roles: ['dictionary_admin'] } },
    });
    expect(archive.statusCode).toBe(200);
    expect(archive.json()).toEqual({ code, status: 'archived' });

    const missing = await app.inject({
      method: 'POST',
      url: `/api/admin/content-goals/${code}-${suffix}/archive`,
      payload: { actor: { id: 'dict', roles: ['dictionary_admin'] } },
    });
    expect(missing.statusCode).toBe(404);

    const active = await app.inject({
      method: 'GET',
      url: '/api/admin/content-goals?actor_id=u1&roles=operations',
    });
    expect((active.json() as Array<{ code: string }>).some((row) => row.code === code)).toBe(false);

    const all = await app.inject({
      method: 'GET',
      url: '/api/admin/content-goals?include_archived=true&actor_id=u1&roles=operations',
    });
    expect((all.json() as Array<{ code: string; status: string }>).find((row) => row.code === code)?.status)
      .toBe('archived');

    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs
        WHERE entity_type = 'content_goal' AND entity_id = $1 AND created_at >= $2
        ORDER BY created_at`,
      [code, auditStartedAt],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(['content_goal.upsert', 'content_goal.archive']);
  });
});
