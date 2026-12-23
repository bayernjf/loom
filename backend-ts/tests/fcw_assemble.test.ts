import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('FCW assembly preview, manual assemble and synchronous task routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-fcw-${suffix}`;
  const goal = `fg${suffix}`.slice(0, 12);
  const intakeId = randomUUID();
  const productSpaceId = randomUUID();
  const pwsId = randomUUID();
  const pwcId = randomUUID();
  const pcpId = randomUUID();
  const cspId = randomUUID();
  const cstpId = randomUUID();
  const cepId = randomUUID();
  const ccrId = randomUUID();
  const slot1 = randomUUID();
  const slot2 = randomUUID();
  const keyId = randomUUID();
  const staffId = `zz-fcw-staff-${suffix}`;
  const token = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${token}` };
  const finalIds: string[] = [];
  const taskIds: string[] = [];
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'zz fcw ops', '["operations"]'::jsonb, $3, $4, 'active')`,
      [keyId, staffId, hashKey(token), token.slice(0, 12)],
    );
    await pool.query(
      `INSERT INTO content_goals (code, status) VALUES ($1, 'active')`,
      [goal],
    );
    await pool.query(
      `INSERT INTO goal_fit_weights (goal, weights)
       VALUES ($1, '{"traffic":0.25,"safe":0.25,"conv":0.25,"load":0.25}'::jsonb)`,
      [goal],
    );
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'in_review', '{"product_name":"FCW Test"}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, profile_snapshot, lifecycle)
       VALUES ($1, $2, $3, '{}'::jsonb, 'modeling')`,
      [productSpaceId, tenantId, intakeId],
    );
    await pool.query(
      `INSERT INTO pws_snapshots
         (pws_id, tenant_id, product_space_id, version, status, is_active, fingerprint, snapshot, readiness)
       VALUES ($1, $2, $3, 'v1', 'frozen', true, 'fp-fcw', '{}'::jsonb, '{}'::jsonb)`,
      [pwsId, tenantId, productSpaceId],
    );
    await pool.query(
      `INSERT INTO pws_snapshot_items (item_id, pws_id, kind, ref_id, seq, payload)
       VALUES ($1, $2, 'pwc', $3, 0, $4::jsonb)`,
      [randomUUID(), pwsId, pwcId, JSON.stringify({ goals: [goal], score: 0.8 })],
    );
    await pool.query(
      `INSERT INTO pcp_weight_tables (pcp_id, tenant_id, product_space_id, platform, weights, status)
       VALUES ($1, $2, $3, 'tiktok', '{"fit":1}'::jsonb, 'active')`,
      [pcpId, tenantId, productSpaceId],
    );
    for (const [slotId, code] of [[slot1, `slot1-${suffix}`], [slot2, `slot2-${suffix}`]] as const) {
      await pool.query(
        `INSERT INTO publish_slots (slot_id, platform, code, name, slot_type, traffic, safe, conv, load)
         VALUES ($1, 'tiktok', $2, 'FCW Slot', 'feed', 80, 60, 40, 20)`,
        [slotId, code],
      );
    }
    for (const [packageId, kind, conf] of [[cspId, 'csp', 0.9], [cstpId, 'cstp', 0.7], [cepId, 'cep', 0.8]] as const) {
      await pool.query(
        `INSERT INTO packages (package_id, kind, tenant_id, product_space_id, platform, goal, payload, conf, gate, status)
         VALUES ($1, $2, $3, $4, 'tiktok', $5, '{"summary":"ok"}'::jsonb, $6, 'approved', 'active')`,
        [packageId, kind, tenantId, productSpaceId, goal, conf],
      );
    }
    await pool.query(
      `INSERT INTO ccr_reports
         (ccr_id, tenant_id, product_space_id, pws_id, country, status, block_required, hits, wordlist_context)
       VALUES ($1, $2, $3, $4, NULL, 'clean', false, '{}'::jsonb, '{}'::jsonb)`,
      [ccrId, tenantId, productSpaceId, pwsId],
    );
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM fcw_freeze_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM fcw_snapshots WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM final_content_whitelists WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM fcw_assembly_tasks WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM packages WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM pcp_weight_tables WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM pws_snapshot_items WHERE pws_id = $1', [pwsId]);
    await pool.query('DELETE FROM pws_snapshots WHERE pws_id = $1', [pwsId]);
    await pool.query('DELETE FROM ccr_reports WHERE ccr_id = $1', [ccrId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query('DELETE FROM goal_fit_weights WHERE goal = $1', [goal]);
    await pool.query('DELETE FROM content_goals WHERE code = $1', [goal]);
    await pool.query('DELETE FROM publish_slots WHERE slot_id = ANY($1)', [[slot1, slot2]]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = $1', [keyId]);
    await pool.end();
  });

  it('previews without writes, assembles with snapshots/audit and runs a synchronous task', async () => {
    const unauth = await app.inject({
      method: 'POST', url: '/api/fcw/assemble/preview',
      payload: { product_space_id: productSpaceId, platform: 'tiktok', slot_id: slot1, goal, actor: { id: 'x', roles: [] } },
    });
    expect(unauth.statusCode).toBe(401);

    const preview = await app.inject({
      method: 'POST', url: '/api/fcw/assemble/preview', headers,
      payload: { product_space_id: productSpaceId, platform: 'tiktok', slot_id: slot1, goal, actor: { id: 'x', roles: [] } },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({
      guards_passed: true,
      score: 71,
      score_incomplete: false,
      materials: {
        pws_id: pwsId, pwc_id: pwcId, pcp_id: pcpId,
        csp_package_id: cspId, cstp_package_id: cstpId, cep_package_id: cepId,
        ccr_report_id: ccrId, platform: 'tiktok', slot_id: slot1, goal, country: null,
      },
    });
    expect(preview.json().guards.map((g: { code: string }) => g.code)).toEqual([
      'g1_pws_frozen', 'g2_compliance_clear', 'g3_packages_active',
      'g4_product_space_consistent', 'g5_tenant_consistent', 'g6_law_review', 'g7_pws_active_version',
    ]);
    const before = await pool.query('SELECT 1 FROM final_content_whitelists WHERE tenant_id = $1', [tenantId]);
    expect(before.rowCount).toBe(0);

    const assembled = await app.inject({
      method: 'POST', url: '/api/fcw/assemble', headers,
      payload: { product_space_id: productSpaceId, platform: 'tiktok', slot_id: slot1, goal, actor: { id: 'x', roles: [] } },
    });
    expect(assembled.statusCode).toBe(200);
    const fcw = assembled.json();
    finalIds.push(fcw.final_id);
    expect(fcw).toMatchObject({
      tenant_id: tenantId, product_space_id: productSpaceId, pws_id: pwsId, pwc_id: pwcId,
      pcp_id: pcpId, csp_package_id: cspId, cstp_package_id: cstpId, cep_package_id: cepId,
      ccr_report_id: ccrId, platform: 'tiktok', slot_id: slot1, goal,
      score: 71, score_incomplete: false, guards_passed: true, publish_status: 'published',
      issued_by: staffId, snapshot_status: null,
    });

    const snap = await pool.query('SELECT version, status, is_active, snapshot FROM fcw_snapshots WHERE final_id = $1', [fcw.final_id]);
    expect(snap.rows[0]).toMatchObject({ version: 'v1', status: 'frozen', is_active: true });
    expect(snap.rows[0].snapshot.materials).toMatchObject({ pws_id: pwsId, law_review_id: null });
    const logs = await pool.query('SELECT event, detail FROM fcw_freeze_logs WHERE final_id = $1', [fcw.final_id]);
    expect(logs.rows).toHaveLength(1);
    expect(logs.rows[0]).toMatchObject({ event: 'freeze', detail: { version: 'v1', platform: 'tiktok', goal } });
    const usage = await pool.query('SELECT kind, usage_count FROM packages WHERE package_id = ANY($1) ORDER BY kind', [[cspId, cstpId, cepId]]);
    expect(usage.rows.map((r) => r.usage_count)).toEqual([1, 1, 1]);

    const duplicate = await app.inject({
      method: 'POST', url: '/api/fcw/assemble', headers,
      payload: { product_space_id: productSpaceId, platform: 'tiktok', slot_id: slot1, goal, actor: { id: 'x', roles: [] } },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({ detail: `FCW already issued: ${fcw.final_id}` });

    const taskRes = await app.inject({
      method: 'POST', url: '/api/fcw/assembly-tasks', headers,
      payload: {
        product_space_id: productSpaceId, platform: 'tiktok', goal,
        count: 2, slot_ids: [slot1, slot2], actor: { id: 'x', roles: [] },
      },
    });
    expect(taskRes.statusCode).toBe(201);
    const task = taskRes.json();
    taskIds.push(task.task_id);
    expect(task).toMatchObject({
      tenant_id: tenantId, product_space_id: productSpaceId, pws_id: pwsId,
      platform: 'tiktok', goal, requested_count: 2, slot_ids: [slot1, slot2],
      status: 'completed', created_by: staffId,
    });
    expect(task.results).toMatchObject({ requested: 2, resolved_slots: 2 });
    expect(task.results.failures).toEqual([{ slot_id: slot1, detail: { reason: `FCW already issued: ${fcw.final_id}` } }]);
    expect(task.results.issued).toHaveLength(1);
    expect(task.results.issued[0].slot_id).toBe(slot2);
    finalIds.push(task.results.issued[0].final_id);

    const audits = await pool.query<{ action: string; entity_id: string }>(
      'SELECT action, entity_id FROM audit_logs WHERE tenant_id = $1 ORDER BY created_at, id',
      [tenantId],
    );
    expect(audits.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['fcw.issued', 'fcw.assembly_task']));
    expect(audits.rows.filter((r) => r.action === 'fcw.issued')).toHaveLength(2);

    await pool.query('UPDATE ccr_reports SET status = $2, block_required = true WHERE ccr_id = $1', [ccrId, 'blocked']);
    const blockedPreview = await app.inject({
      method: 'POST', url: '/api/fcw/assemble/preview', headers,
      payload: { product_space_id: productSpaceId, platform: 'tiktok', slot_id: slot2, goal, actor: { id: 'x', roles: [] } },
    });
    expect(blockedPreview.statusCode).toBe(200);
    expect(blockedPreview.json().guards_passed).toBe(false);
    expect(blockedPreview.json().guards.find((g: { code: string }) => g.code === 'g2_compliance_clear').passed).toBe(false);

    const blocked = await app.inject({
      method: 'POST', url: '/api/fcw/assemble', headers,
      payload: { product_space_id: productSpaceId, platform: 'tiktok', slot_id: slot2, goal, actor: { id: 'x', roles: [] } },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().detail.message).toBe('FCW guards failed; final_id not generated');
    expect(blocked.json().detail.guards).toHaveLength(7);
    const blockedAudit = await pool.query(
      "SELECT detail FROM audit_logs WHERE tenant_id = $1 AND action = 'fcw.assembly_blocked'",
      [tenantId],
    );
    expect(blockedAudit.rowCount).toBe(1);
    expect(blockedAudit.rows[0].detail).toMatchObject({ slot_id: slot2, goal });
  });
});
