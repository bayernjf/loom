import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('PWS snapshot and CCR read routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const productSpaceId = `zz-ps-${suffix}`;
  const intakeId = `intake-${suffix}`;
  const pwsV1 = randomUUID();
  const pwsV2 = randomUUID();
  const itemId = randomUUID();
  const ccrBaseId = randomUUID();
  const ccrUsId = randomUUID();
  const lawId = randomUUID();
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'approved', '{}'::jsonb)`,
      [intakeId, `t-${suffix}`],
    );
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, profile_snapshot)
       VALUES ($1, $2, $3, '{}'::jsonb)`,
      [productSpaceId, `t-${suffix}`, intakeId],
    );
    for (const [pwsId, version, createdAt] of [
      [pwsV1, 'v1.0', '2026-12-22T10:00:00Z'],
      [pwsV2, 'v2.0', '2026-12-22T10:00:00Z'],
    ] as const) {
      await pool.query(
        `INSERT INTO pws_snapshots
           (pws_id, tenant_id, product_space_id, version, status, is_active,
            fingerprint, snapshot, readiness, created_at)
         VALUES ($1, $2, $3, $4, 'frozen', $5, 'fp', '{"atoms":[]}'::jsonb,
                 '{"green":true}'::jsonb, $6)`,
        [pwsId, `t-${suffix}`, productSpaceId, version, pwsId === pwsV2, createdAt],
      );
    }
    await pool.query(
      `INSERT INTO pws_snapshot_items
         (item_id, pws_id, kind, ref_id, dimension_id, seq, payload)
       VALUES ($1, $2, 'atom', 'ref-1', NULL, 1, '{"content":"hello"}'::jsonb)`,
      [itemId, pwsV2],
    );
    await pool.query(
      `INSERT INTO ccr_reports
         (ccr_id, tenant_id, product_space_id, pws_id, country, status,
          block_required, hits, wordlist_context, decided_by, created_at)
       VALUES ($1, $3, $4, $2, NULL, 'clean', false, '[]'::jsonb, '{}'::jsonb, 'rev',
               '2026-12-22T10:00:00Z'),
              ($5, $3, $4, $2, 'US', 'blocked', true, '[{"word":"x"}]'::jsonb, '{}'::jsonb, 'rev',
               '2026-12-22T11:00:00Z')`,
      [ccrBaseId, pwsV2, `t-${suffix}`, productSpaceId, ccrUsId],
    );
    await pool.query(
      `INSERT INTO law_reviews
         (law_review_id, tenant_id, product_space_id, pws_id, domain, status,
          conclusion, decided_by, decided_at, created_at)
       VALUES ($1, $2, $3, $4, 'medical', 'approved', 'ok', 'rev', now(), '2026-12-22T09:00:00Z')`,
      [lawId, `t-${suffix}`, productSpaceId, pwsV2],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM pws_snapshot_items WHERE pws_id = ANY($1)', [[pwsV1, pwsV2]]);
    await pool.query('DELETE FROM pws_snapshots WHERE pws_id = ANY($1)', [[pwsV1, pwsV2]]);
    await pool.query('DELETE FROM ccr_reports WHERE ccr_id = ANY($1)', [[ccrBaseId, ccrUsId]]);
    await pool.query('DELETE FROM law_reviews WHERE law_review_id = $1', [lawId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.end();
  });

  it('lists PWS versions with major-version tiebreak and returns items on detail', async () => {
    const list = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/pws`,
    });
    expect(list.statusCode).toBe(200);
    const rows = list.json() as Array<Record<string, unknown>>;
    expect(rows.map((row) => row.pws_id)).toEqual([pwsV2, pwsV1]);
    expect(rows[0]).not.toHaveProperty('items');

    const missingSpace = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/nope-${suffix}/pws`,
    });
    expect(missingSpace.statusCode).toBe(404);
    expect(missingSpace.json()).toEqual({ detail: 'product space not found' });

    const detail = await app.inject({ method: 'GET', url: `/api/pws/${pwsV2}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      pws_id: pwsV2,
      version: 'v2.0',
      is_active: true,
      items: [
        {
          item_id: itemId,
          kind: 'atom',
          ref_id: 'ref-1',
          dimension_id: null,
          seq: 1,
          payload: { content: 'hello' },
        },
      ],
    });

    const missingPws = await app.inject({ method: 'GET', url: `/api/pws/nope-${suffix}` });
    expect(missingPws.statusCode).toBe(404);
    expect(missingPws.json()).toEqual({ detail: 'PWS not found' });
  });

  it('lists PWS CCR reports, computes gate view and returns law reviews', async () => {
    const reports = await app.inject({ method: 'GET', url: `/api/pws/${pwsV2}/ccr` });
    expect(reports.statusCode).toBe(200);
    const reportRows = reports.json() as Array<Record<string, unknown>>;
    expect(reportRows.map((row) => row.ccr_id)).toEqual([ccrUsId, ccrBaseId]);
    expect(reportRows[0]).toMatchObject({ country: 'US', status: 'blocked', block_required: true });

    const baseGate = await app.inject({ method: 'GET', url: `/api/pws/${pwsV2}/ccr/gate` });
    expect(baseGate.json()).toEqual({
      pws_id: pwsV2,
      country: null,
      latest_report_id: ccrBaseId,
      report_status: 'clean',
      block_required: false,
      cleaning_passed: true,
      law_review_required: true,
      law_review_status: 'approved',
      law_review_passed: true,
    });

    const usGate = await app.inject({
      method: 'GET',
      url: `/api/pws/${pwsV2}/ccr/gate?country=US`,
    });
    expect(usGate.json()).toMatchObject({
      country: 'US',
      latest_report_id: ccrUsId,
      report_status: 'blocked',
      block_required: true,
      cleaning_passed: false,
    });

    const laws = await app.inject({ method: 'GET', url: `/api/pws/${pwsV2}/law-reviews` });
    expect(laws.statusCode).toBe(200);
    expect(laws.json()).toEqual([
      {
        law_review_id: lawId,
        pws_id: pwsV2,
        product_space_id: productSpaceId,
        domain: 'medical',
        status: 'approved',
        conclusion: 'ok',
        decided_by: 'rev',
        decided_at: expect.any(String),
      },
    ]);
  });
});
