import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('effect admin read and claim routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(3).toString('hex');
  const tenantId = `t-${suffix}`;
  const contentId = `ct-${suffix}-1`;
  const discardedId = `ct-${suffix}-2`;
  const activeExternal = `ext-${suffix}-a`;
  const batchExternal = `ext-${suffix}-b`;
  const rollbackExternal = `ext-${suffix}-c`;
  const gateExternal = `ext-${suffix}-d`;
  const recordIds: string[] = [];
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  const staffKeyId = randomUUID();
  const staffId = `ops-${suffix}`;
  const staffToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  let app: ReturnType<typeof buildApp>;
  let gateApp: ReturnType<typeof buildApp>;
  let recA1 = '';
  let recA2 = '';
  let recB = '';
  let recC = '';
  let recD = '';

  async function insertRecord(externalId: string, capturedAt: string): Promise<string> {
    const recordId = randomUUID();
    recordIds.push(recordId);
    await pool.query(
      `INSERT INTO effect_records
         (record_id, source, external_content_id, platform_post_id, captured_at, metrics, status, created_at)
       VALUES ($1, 'test', $2, $3, $4, '{"views":10}'::jsonb, 'orphan', now())`,
      [recordId, externalId, `post-${recordId.slice(0, 8)}`, capturedAt],
    );
    return recordId;
  }

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    gateApp = buildApp({ pool, staffAuthEnabled: true });
    await gateApp.ready();
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'Effects Ops', '["operations"]'::jsonb, $3, $4, 'active')`,
      [staffKeyId, staffId, hashKey(staffToken), staffToken.slice(0, 12)],
    );
    for (const [id, status] of [
      [contentId, 'ready_for_publish'],
      [discardedId, 'discarded'],
    ] as const) {
      await pool.query(
        `INSERT INTO content_products
           (content_id, tenant_id, product_space_id, final_id, goal, platform, review_hits, status)
         VALUES ($1, $2, $3, $4, 'TRUST', 'tiktok', '{}'::jsonb, $5)`,
        [id, tenantId, `ps-${suffix}`, `final-${suffix}`, status],
      );
    }
    recA1 = await insertRecord(activeExternal, '2026-12-20T01:00:00Z');
    recA2 = await insertRecord(activeExternal, '2026-12-20T02:00:00Z');
    recB = await insertRecord(batchExternal, '2026-12-20T03:00:00Z');
    recC = await insertRecord(rollbackExternal, '2026-12-20T04:00:00Z');
    recD = await insertRecord(gateExternal, '2026-12-20T05:00:00Z');
  });

  afterAll(async () => {
    if (app) await app.close();
    if (gateApp) await gateApp.close();
    const externals = [activeExternal, batchExternal, rollbackExternal, gateExternal];
    await pool.query('DELETE FROM effect_claims WHERE external_content_id = ANY($1)', [externals]);
    await pool.query('DELETE FROM effect_records WHERE record_id = ANY($1)', [recordIds]);
    await pool.query('DELETE FROM content_products WHERE content_id = ANY($1)', [
      [contentId, discardedId],
    ]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = $1', [staffKeyId]);
    await pool.query(
      `DELETE FROM audit_logs WHERE created_at >= $1 AND entity_id = ANY($2)`,
      [auditStartedAt, externals],
    );
    await pool.end();
  });

  it('lists orphans and content effects with query actor gate and paging bounds', async () => {
    const noActor = await app.inject({ method: 'GET', url: '/api/admin/effects/orphans' });
    expect(noActor.statusCode).toBe(422);

    const wrongRole = await app.inject({
      method: 'GET',
      url: '/api/admin/effects/orphans?actor_id=d&roles=dictionary_admin',
    });
    expect(wrongRole.statusCode).toBe(403);

    const badLimit = await app.inject({
      method: 'GET',
      url: '/api/admin/effects/orphans?actor_id=ops&roles=operations&limit=101',
    });
    expect(badLimit.statusCode).toBe(422);

    const firstPage = await app.inject({
      method: 'GET',
      url: '/api/admin/effects/orphans?actor_id=ops&roles=operations&limit=2&offset=0',
    });
    expect(firstPage.statusCode).toBe(200);
    const rows = firstPage.json() as Array<Record<string, unknown>>;
    expect(rows.length).toBeLessThanOrEqual(2);
    const row = rows.find((item) => item.record_id === recA1);
    if (row) {
      expect(row).toMatchObject({
        source: 'test',
        content_id: activeExternal,
        matched_content_id: null,
        status: 'orphan',
        metrics: { views: 10 },
      });
    }

    const missingContent = await app.inject({
      method: 'GET',
      url: '/api/admin/effects?actor_id=ops&roles=operations',
    });
    expect(missingContent.statusCode).toBe(422);

    const series = await app.inject({
      method: 'GET',
      url: `/api/admin/effects?actor_id=ops&roles=operations&content_id=${contentId}`,
    });
    expect(series.statusCode).toBe(200);
    expect(series.json()).toEqual([]);
  });

  it('claims, batches all-or-nothing, rejects bad targets and unclaims with audits', async () => {
    const wrongRole = await app.inject({
      method: 'POST',
      url: '/api/admin/effects/claims',
      payload: {
        record_id: recA1,
        content_id: contentId,
        actor: { id: 'dict', roles: ['dictionary_admin'] },
      },
    });
    expect(wrongRole.statusCode).toBe(403);

    const missingRecord = await app.inject({
      method: 'POST',
      url: '/api/admin/effects/claims',
      payload: {
        record_id: randomUUID(),
        content_id: contentId,
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(missingRecord.statusCode).toBe(404);

    const missingTarget = await app.inject({
      method: 'POST',
      url: '/api/admin/effects/claims',
      payload: {
        record_id: recA1,
        content_id: randomUUID(),
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(missingTarget.statusCode).toBe(404);

    const discardedTarget = await app.inject({
      method: 'POST',
      url: '/api/admin/effects/claims',
      payload: {
        record_id: recA1,
        content_id: discardedId,
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(discardedTarget.statusCode).toBe(409);
    expect(discardedTarget.json()).toEqual({ detail: `content ${discardedId} is discarded` });

    const claimed = await app.inject({
      method: 'POST',
      url: '/api/admin/effects/claims',
      payload: {
        record_id: recA1,
        content_id: contentId,
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(claimed.statusCode).toBe(200);
    expect(claimed.json()).toMatchObject({
      external_content_id: activeExternal,
      content_id: contentId,
      claimed_by: 'ops',
      updated_rows: 2,
    });

    const alreadyClaimed = await app.inject({
      method: 'POST',
      url: '/api/admin/effects/claims',
      payload: {
        record_id: recA2,
        content_id: contentId,
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(alreadyClaimed.statusCode).toBe(409);
    expect(alreadyClaimed.json()).toEqual({
      detail: `effect record ${recA2} is not orphan (current matched)`,
    });

    const series = await app.inject({
      method: 'GET',
      url: `/api/admin/effects?actor_id=ops&roles=operations&content_id=${contentId}`,
    });
    expect((series.json() as Array<Record<string, unknown>>).map((row) => row.record_id)).toEqual([
      recA1,
      recA2,
    ]);

    const duplicateBatch = await app.inject({
      method: 'POST',
      url: '/api/admin/effects/claims/batch',
      payload: {
        items: [
          { record_id: recB, content_id: contentId },
          { record_id: recB, content_id: contentId },
        ],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(duplicateBatch.statusCode).toBe(422);
    expect(duplicateBatch.json()).toEqual({
      detail: { index: 1, field: 'record_id', message: 'duplicate record_id within batch' },
    });

    const rolledBackBatch = await app.inject({
      method: 'POST',
      url: '/api/admin/effects/claims/batch',
      payload: {
        items: [
          { record_id: recC, content_id: contentId },
          { record_id: recA1, content_id: contentId },
        ],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(rolledBackBatch.statusCode).toBe(409);
    const stillOrphan = await pool.query<{ status: string; matched_content_id: string | null }>(
      `SELECT status, matched_content_id FROM effect_records WHERE record_id = $1`,
      [recC],
    );
    expect(stillOrphan.rows[0]).toEqual({ status: 'orphan', matched_content_id: null });

    const batch = await app.inject({
      method: 'POST',
      url: '/api/admin/effects/claims/batch',
      payload: {
        items: [
          { record_id: recB, content_id: contentId },
          { record_id: recC, content_id: contentId },
        ],
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(batch.statusCode).toBe(200);
    expect(batch.json()).toEqual({ claimed: 2, updated_rows: 2 });

    const unclaimMissing = await app.inject({
      method: 'POST',
      url: '/api/admin/effects/claims/unclaim',
      payload: {
        external_content_id: 'no-such-ext',
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(unclaimMissing.statusCode).toBe(404);

    const unclaimed = await app.inject({
      method: 'POST',
      url: '/api/admin/effects/claims/unclaim',
      payload: {
        external_content_id: activeExternal,
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(unclaimed.statusCode).toBe(200);
    expect(unclaimed.json()).toEqual({ external_content_id: activeExternal, reverted_rows: 2 });

    const reverted = await pool.query<{ status: string; matched_content_id: string | null }>(
      `SELECT status, matched_content_id FROM effect_records WHERE record_id = ANY($1)`,
      [[recA1, recA2]],
    );
    expect(reverted.rows).toEqual([
      { status: 'orphan', matched_content_id: null },
      { status: 'orphan', matched_content_id: null },
    ]);

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE created_at >= $1 AND entity_id = ANY($2)`,
      [auditStartedAt, [activeExternal, batchExternal, rollbackExternal]],
    );
    expect(audits.rows.filter((item) => item.action === 'effect.claimed').length).toBe(3);
    expect(audits.rows.filter((item) => item.action === 'effect.claim_revoked').length).toBe(1);
  });

  it('requires verified staff actor for claim writes when gate is on', async () => {
    const noToken = await gateApp.inject({
      method: 'POST',
      url: '/api/admin/effects/claims',
      payload: {
        record_id: recD,
        content_id: contentId,
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(noToken.statusCode).toBe(401);

    const withToken = await gateApp.inject({
      method: 'POST',
      url: '/api/admin/effects/claims',
      headers: { authorization: `Bearer ${staffToken}` },
      payload: {
        record_id: recD,
        content_id: contentId,
        actor: { id: 'spoof', roles: ['dictionary_admin'] },
      },
    });
    expect(withToken.statusCode).toBe(200);
    expect(withToken.json()).toMatchObject({ claimed_by: staffId, updated_rows: 1 });

    const audit = await pool.query<{ actor_id: string; detail: Record<string, unknown> }>(
      `SELECT actor_id, detail FROM audit_logs
        WHERE created_at >= $1 AND entity_id = $2 AND action = 'effect.claimed'`,
      [auditStartedAt, gateExternal],
    );
    expect(audit.rows[0]).toMatchObject({
      actor_id: staffId,
      detail: { _actor_via: 'staff_token' },
    });
  });
});
