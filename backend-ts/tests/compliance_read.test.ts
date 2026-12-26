import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('compliance customer read routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-tenant-${suffix}`;
  const pwsId = `zz-pws-${suffix}`;
  const productSpaceId = `zz-ps-${suffix}`;
  const ccrId = randomUUID();
  const lawPendingId = randomUUID();
  const lawApprovedId = randomUUID();
  const wordActive = `zz-word-${suffix}`;
  const wordArchived = `zz-arch-${suffix}`;
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO ccr_reports
         (ccr_id, tenant_id, product_space_id, pws_id, country, status,
          block_required, hits, wordlist_context, decided_by, decided_at, created_at)
       VALUES ($1, $2, $3, $4, 'US', 'clean', false, '[{"word":"x"}]'::jsonb,
               '{"checked":1}'::jsonb, 'reviewer', now(), '2026-12-22T10:00:00Z')`,
      [ccrId, tenantId, productSpaceId, pwsId],
    );
    await pool.query(
      `INSERT INTO law_reviews
         (law_review_id, tenant_id, product_space_id, pws_id, domain, status,
          conclusion, decided_by, decided_at, created_at)
       VALUES ($1, $2, $3, $4, 'medical', 'pending', NULL, NULL, NULL, '2026-12-20T00:00:00Z'),
              ($5, $2, $3, $4 || '-2', 'finance', 'approved', 'ok', 'reviewer', now(), '2026-12-22T00:00:00Z')`,
      [lawPendingId, tenantId, productSpaceId, pwsId, lawApprovedId],
    );
    await pool.query(
      `INSERT INTO compliance_wordlist
         (entry_id, word, level, action, downgrade_target, country, industry,
          effective_from, effective_until, status, created_by, created_at, updated_at, layer)
       VALUES ($1, $2, 'high', 'ban', NULL, NULL, NULL, NULL, NULL, 'active', 'ops', now(), now(), 'base'),
              ($3, $4, 'critical', 'downgrade', 'soft', 'US', NULL, NULL, NULL, 'archived', 'ops', now(), now(), 'country')`,
      [randomUUID(), wordActive, randomUUID(), wordArchived],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM ccr_reports WHERE ccr_id = $1', [ccrId]);
    await pool.query('DELETE FROM law_reviews WHERE law_review_id = ANY($1)', [
      [lawPendingId, lawApprovedId],
    ]);
    await pool.query('DELETE FROM compliance_wordlist WHERE word = ANY($1)', [
      [wordActive, wordArchived],
    ]);
    await pool.end();
  });

  it('lists CCR history and returns tenant-scoped detail with hits', async () => {
    const missingTenant = await app.inject({
      method: 'GET',
      url: '/api/compliance/ccr-history',
    });
    expect(missingTenant.statusCode).toBe(422);

    const history = await app.inject({
      method: 'GET',
      url: `/api/compliance/ccr-history?tenant_id=${tenantId}&limit=10&offset=0`,
    });
    expect(history.statusCode).toBe(200);
    expect(history.json()).toEqual({
      items: [
        {
          ccr_id: ccrId,
          pws_id: pwsId,
          product_space_id: productSpaceId,
          country: 'US',
          status: 'clean',
          block_required: false,
          created_at: '2026-12-22T10:00:00.000Z',
        },
      ],
      total: 1,
      limit: 10,
      offset: 0,
    });

    const filtered = await app.inject({
      method: 'GET',
      url: `/api/compliance/ccr-history?tenant_id=${tenantId}&country=CN`,
    });
    expect(filtered.json()).toMatchObject({ total: 0, items: [] });

    const detail = await app.inject({
      method: 'GET',
      url: `/api/compliance/ccr/${ccrId}?tenant_id=${tenantId}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      ccr_id: ccrId,
      hits: [{ word: 'x' }],
      wordlist_context: { checked: 1 },
      decided_by: 'reviewer',
    });

    const wrongTenant = await app.inject({
      method: 'GET',
      url: `/api/compliance/ccr/${ccrId}?tenant_id=other-${suffix}`,
    });
    expect(wrongTenant.statusCode).toBe(404);
    expect(wrongTenant.json()).toEqual({ detail: 'ccr report not found' });
  });

  it('lists tenant law reviews with derived SLA and active customer wordlist', async () => {
    const laws = await app.inject({
      method: 'GET',
      url: `/api/compliance/law-reviews?tenant_id=${tenantId}`,
    });
    expect(laws.statusCode).toBe(200);
    const lawRows = laws.json() as Array<Record<string, unknown>>;
    expect(lawRows).toContainEqual(
      expect.objectContaining({
        law_review_id: lawPendingId,
        status: 'pending',
        sla_remaining_seconds: 0,
        sla_state: 'overdue',
      }),
    );
    expect(lawRows).toContainEqual(
      expect.objectContaining({
        law_review_id: lawApprovedId,
        status: 'approved',
        conclusion: 'ok',
        sla_remaining_seconds: null,
        sla_state: 'resolved',
      }),
    );

    const wl = await app.inject({
      method: 'GET',
      url: '/api/compliance/wordlist?level=high&layer=base',
    });
    expect(wl.statusCode).toBe(200);
    const wordRows = wl.json() as Array<Record<string, unknown>>;
    expect(wordRows).toContainEqual({
      word: wordActive,
      level: 'high',
      action: 'ban',
      country: null,
      layer: 'base',
      effective_from: null,
      effective_until: null,
    });
    expect(wordRows.some((row) => row.word === wordArchived)).toBe(false);
  });
});
