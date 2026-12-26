import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('compliance wordlist writes and script recheck', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const word = `zzword${suffix}`;
  const tenantId = `zz-word-${suffix}`;
  const intakeId = `zz-intake-${suffix}`;
  const productSpaceId = `zz-ps-${suffix}`;
  const pwsId = randomUUID();
  const contentId = randomUUID();
  const finalId = `zz-fcw-${suffix}`;
  const packageId = `zz-pkg-${suffix}`;
  const createdEntryIds: string[] = [];
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'submitted', '{"product_name":"Wordlist Test"}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, industry_tag, lifecycle, profile_snapshot)
       VALUES ($1, $2, $3, 'ecommerce', 'modeling', '{}'::jsonb)`,
      [productSpaceId, tenantId, intakeId],
    );
    await pool.query(
      `INSERT INTO pws_snapshots
         (pws_id, tenant_id, product_space_id, version, status, is_active, fingerprint, snapshot, readiness)
       VALUES ($1, $2, $3, 'v1', 'frozen', TRUE, $4, $5::jsonb, '{}'::jsonb)`,
      [pwsId, tenantId, productSpaceId, `fp-${suffix}`, JSON.stringify({
        atoms: [{ content: `This has ${word} inside.` }],
      })],
    );
    await pool.query(
      'UPDATE product_spaces SET active_pws_id = $1 WHERE product_space_id = $2',
      [pwsId, productSpaceId],
    );
    await pool.query(
      `INSERT INTO packages
         (package_id, kind, tenant_id, product_space_id, platform, goal, payload, gate, status)
       VALUES ($1, 'cep', $2, $3, 'tiktok', 'sales', $4::jsonb, 'approved', 'active')`,
      [packageId, tenantId, productSpaceId, JSON.stringify({ script: { line: `Say ${word} now` } })],
    );
    await pool.query(
      `INSERT INTO final_content_whitelists
         (final_id, tenant_id, product_space_id, pws_id, pwc_id, pcp_id, csp_package_id, cstp_package_id,
          cep_package_id, platform, slot_id, goal, score_detail, guards, guards_passed,
          publish_status, issued_by)
       VALUES ($1, $2, $3, $4, $6, $6, $5, $5, $5, 'tiktok', 'slot-1', 'sales', '{}'::jsonb,
               '{}'::jsonb, TRUE, 'published', 'ops')`,
      [finalId, tenantId, productSpaceId, pwsId, packageId, `zz-pwc-${suffix}`],
    );
    await pool.query(
      `INSERT INTO content_products
         (content_id, tenant_id, product_space_id, final_id, goal, platform, country,
          kind, language, body, review_hits, status)
       VALUES ($1, $2, $3, $4, 'sales', 'tiktok', 'US', 'article', 'en', $5, '{}'::jsonb, 'review')`,
      [contentId, tenantId, productSpaceId, finalId, `Unpublished body with ${word}`],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    if (createdEntryIds.length) {
      await pool.query('DELETE FROM compliance_wordlist WHERE entry_id = ANY($1)', [createdEntryIds]);
    }
    await pool.query(
      `DELETE FROM ops_todos WHERE detail->>'word' = $1 OR detail->>'entry_id' = ANY($2)`,
      [word, createdEntryIds],
    );
    await pool.query(`DELETE FROM audit_logs WHERE detail->>'word' = $1 AND action IN ('wl.create','wl.update','wl.archive')`, [word]);
    await pool.query(`DELETE FROM audit_logs WHERE detail->>'entry_id' = ANY($1) AND action = 'ccr.wordlist_rescan'`, [createdEntryIds]);
    await pool.query('DELETE FROM content_products WHERE content_id = $1', [contentId]);
    await pool.query('DELETE FROM final_content_whitelists WHERE final_id = $1', [finalId]);
    await pool.query('DELETE FROM packages WHERE package_id = $1', [packageId]);
    await pool.query('UPDATE product_spaces SET active_pws_id = NULL WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM pws_snapshots WHERE pws_id = $1', [pwsId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.end();
  });

  it('creates rescans updates and archives wordlist entries', async () => {
    const forbidden = await app.inject({
      method: 'POST', url: '/api/admin/compliance-wordlist',
      payload: { item: { word, level: 'high', action: 'ban' }, actor: { id: 'u', roles: ['viewer'] } },
    });
    expect(forbidden.statusCode).toBe(403);

    const badDowngrade = await app.inject({
      method: 'POST', url: '/api/admin/compliance-wordlist',
      payload: { item: { word, level: 'high', action: 'downgrade' }, actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(badDowngrade.statusCode).toBe(422);

    const created = await app.inject({
      method: 'POST', url: '/api/admin/compliance-wordlist',
      payload: {
        item: { word, level: 'critical', action: 'ban', country: 'US' },
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(created.statusCode).toBe(200);
    const createdBody = created.json() as {
      entry_id: string; layer: string; status: string; q51_impacted: Array<Record<string, unknown>>;
    };
    createdEntryIds.push(createdBody.entry_id);
    expect(createdBody.layer).toBe('country');
    expect(createdBody.q51_impacted).toEqual([
      expect.objectContaining({ pws_id: pwsId, product_space_id: productSpaceId, tenant_id: tenantId }),
    ]);
    const todos = await pool.query<{ entity_type: string; entity_id: string }>(
      `SELECT entity_type, entity_id FROM ops_todos WHERE detail->>'entry_id' = $1 ORDER BY entity_type`,
      [createdBody.entry_id],
    );
    expect(todos.rows).toEqual([
      { entity_type: 'content_product', entity_id: contentId },
      { entity_type: 'pws_snapshot', entity_id: pwsId },
    ]);

    const list = await app.inject({
      method: 'GET', url: '/api/admin/compliance-wordlist?actor_id=ic&roles=internal_compliance&level=critical',
    });
    expect((list.json() as Array<{ entry_id: string }>).some((e) => e.entry_id === createdBody.entry_id)).toBe(true);

    const updated = await app.inject({
      method: 'PUT', url: `/api/admin/compliance-wordlist/${createdBody.entry_id}`,
      payload: {
        item: { word, level: 'high', action: 'downgrade', downgrade_target: 'review', country: 'US' },
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toEqual(expect.objectContaining({
      action: 'downgrade', downgrade_target: 'review', level: 'high',
    }));

    const archived = await app.inject({
      method: 'DELETE', url: `/api/admin/compliance-wordlist/${createdBody.entry_id}`,
      payload: { actor: { id: 'ops', roles: ['operations'] } },
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toEqual({ archived: createdBody.entry_id });
  });

  it('rechecks CEP script text against active wordlist entries', async () => {
    const created = await app.inject({
      method: 'POST', url: '/api/admin/compliance-wordlist',
      payload: {
        item: { word, level: 'critical', action: 'ban', country: 'US' },
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    const entryId = (created.json() as { entry_id: string }).entry_id;
    createdEntryIds.push(entryId);

    expect((await app.inject({
      method: 'GET', url: `/api/admin/content/${contentId}/script-recheck?actor_id=u&roles=viewer`,
    })).statusCode).toBe(403);

    const recheck = await app.inject({
      method: 'GET', url: `/api/admin/content/${contentId}/script-recheck?actor_id=ops&roles=operations`,
    });
    expect(recheck.statusCode).toBe(200);
    expect(recheck.json()).toEqual(expect.objectContaining({
      content_id: contentId,
      final_id: finalId,
      text_present: true,
      status: 'blocked',
      block_required: true,
    }));
    const body = recheck.json() as { bans: Array<Record<string, unknown>>; text_length: number };
    expect(body.bans).toContainEqual({
      word, level: 'critical', layer: 'country', country: 'US', entry_id: entryId,
    });
    expect(body.text_length).toBe(`Say ${word} now`.length);

    const missing = await app.inject({
      method: 'GET', url: '/api/admin/content/nope/script-recheck?actor_id=ops&roles=operations',
    });
    expect(missing.statusCode).toBe(404);
  });
});
