import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('CCR downgrade approval', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-ccr-${suffix}`;
  const intakeId = randomUUID();
  const psId = randomUUID();
  const pwsId = randomUUID();
  const pendingId = randomUUID();
  const cleanId = randomUUID();
  const compliance = { id: 'comp-1', roles: ['internal_compliance'] };
  const reviewer = { id: 'rev-1', roles: ['product_reviewer'] };
  let app: FastifyInstance;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'approved', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot)
       VALUES ($1, $2, $3, 'active', '{}'::jsonb)`,
      [psId, tenantId, intakeId],
    );
    await pool.query(
      `INSERT INTO pws_snapshots (pws_id, tenant_id, product_space_id, version, status, is_active,
                                  fingerprint, snapshot, readiness)
       VALUES ($1, $2, $3, 'v1.0', 'frozen', TRUE, 'fp', '{}'::jsonb, '{}'::jsonb)`,
      [pwsId, tenantId, psId],
    );
    await pool.query(
      `INSERT INTO ccr_reports
         (ccr_id, tenant_id, product_space_id, pws_id, country, status, block_required,
          hits, wordlist_context, decided_by, created_at)
       VALUES ($1, $3, $4, $2, NULL, 'downgrade_pending', FALSE,
               '{"downgrades":[{"word":"最","target":"mitigate"}]}'::jsonb, '{}'::jsonb, NULL,
               '2026-12-22T10:00:00Z'),
              ($5, $3, $4, $2, NULL, 'clean', FALSE, '{}'::jsonb, '{}'::jsonb, NULL,
               '2026-12-22T11:00:00Z')`,
      [pendingId, pwsId, tenantId, psId, cleanId],
    );
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ccr_reports WHERE ccr_id = ANY($1)', [[pendingId, cleanId]]);
    await pool.query('DELETE FROM pws_snapshots WHERE pws_id = $1', [pwsId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.end();
  });

  it('requires internal_compliance and approves only downgrade_pending reports', async () => {
    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/ccr/${pendingId}/approve-downgrades`,
      payload: { actor: reviewer },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({ detail: 'requires internal_compliance role' });

    const missing = await app.inject({
      method: 'POST',
      url: `/api/ccr/${randomUUID()}/approve-downgrades`,
      payload: { actor: compliance },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'ccr report not found' });

    const notPending = await app.inject({
      method: 'POST',
      url: `/api/ccr/${cleanId}/approve-downgrades`,
      payload: { actor: compliance },
    });
    expect(notPending.statusCode).toBe(409);
    expect(notPending.json()).toEqual({
      detail: `report ${cleanId} is clean, nothing to approve`,
    });

    const approved = await app.inject({
      method: 'POST',
      url: `/api/ccr/${pendingId}/approve-downgrades`,
      payload: { actor: compliance },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({
      ccr_id: pendingId,
      status: 'approved',
      decided_by: 'comp-1',
      block_required: false,
    });

    const row = await pool.query<{ status: string; decided_by: string; decided_at: Date | null }>(
      'SELECT status, decided_by, decided_at FROM ccr_reports WHERE ccr_id = $1',
      [pendingId],
    );
    expect(row.rows[0]).toMatchObject({ status: 'approved', decided_by: 'comp-1' });
    expect(row.rows[0]?.decided_at).not.toBeNull();

    const audit = await pool.query<{ actor_id: string; detail: Record<string, unknown> }>(
      `SELECT actor_id, detail FROM audit_logs
        WHERE action = 'ccr.downgrade_approved' AND entity_id = $1`,
      [pendingId],
    );
    expect(audit.rows[0]).toMatchObject({
      actor_id: 'comp-1',
      detail: { suggestions: [{ word: '最', target: 'mitigate' }] },
    });

    const again = await app.inject({
      method: 'POST',
      url: `/api/ccr/${pendingId}/approve-downgrades`,
      payload: { actor: compliance },
    });
    expect(again.statusCode).toBe(409);
  });
});
