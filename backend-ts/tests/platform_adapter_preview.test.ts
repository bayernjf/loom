import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('platform adapter preview and candidate creation', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-pa-${suffix}`;
  const intakeId = randomUUID();
  const productSpaceId = randomUUID();
  const pwsFrozenId = randomUUID();
  const pwsStaleId = randomUUID();
  const opsKeyId = randomUUID();
  const opsSecret = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const reviewerKeyId = randomUUID();
  const reviewerSecret = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const opsStaffId = `zz-pa-ops-${suffix}`;
  const opsAuth = { authorization: `Bearer ${opsSecret}` };
  const reviewerAuth = { authorization: `Bearer ${reviewerSecret}` };
  const platform = `zz_platform_${suffix}`;
  const ruleIds: string[] = [];
  const eventIds: string[] = [];
  const candidateIds: string[] = [];
  let app: FastifyInstance;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, created_by)
       VALUES ($1, $3, 'ZZ Ops', '["operations"]'::jsonb, $4, $5, 'test'),
              ($2, $6, 'ZZ Reviewer', '["product_reviewer"]'::jsonb, $7, $8, 'test')`,
      [
        opsKeyId,
        reviewerKeyId,
        opsStaffId,
        hashKey(opsSecret),
        opsSecret.slice(0, 20),
        `zz-pa-reviewer-${suffix}`,
        hashKey(reviewerSecret),
        reviewerSecret.slice(0, 20),
      ],
    );
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'approved', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot)
       VALUES ($1, $2, $3, 'active', '{}'::jsonb)`,
      [productSpaceId, tenantId, intakeId],
    );
    for (const [pwsId, status, active, version] of [
      [pwsFrozenId, 'frozen', true, 'v2.0'],
      [pwsStaleId, 'superseded', false, 'v1.0'],
    ] as const) {
      await pool.query(
        `INSERT INTO pws_snapshots (pws_id, tenant_id, product_space_id, version, status, is_active,
                                    fingerprint, snapshot, readiness)
         VALUES ($1, $2, $3, $4, $5, $6, 'fp', '{}'::jsonb, '{}'::jsonb)`,
        [pwsId, tenantId, productSpaceId, version, status, active],
      );
    }
  });

  afterAll(async () => {
    await app?.close();
    if (candidateIds.length) {
      await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [candidateIds]);
      await pool.query('DELETE FROM platform_adapter_candidates WHERE candidate_id = ANY($1)', [
        candidateIds,
      ]);
    }
    if (ruleIds.length) {
      await pool.query('DELETE FROM platform_rules WHERE rule_id = ANY($1)', [ruleIds]);
    }
    if (eventIds.length) {
      await pool.query('DELETE FROM platform_dynamic_events WHERE event_id = ANY($1)', [eventIds]);
    }
    await pool.query('DELETE FROM pws_snapshots WHERE pws_id = ANY($1)', [[pwsFrozenId, pwsStaleId]]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, reviewerKeyId]]);
    await pool.end();
  });

  async function addRule(platformName: string, effect: string, id = randomUUID()) {
    ruleIds.push(id);
    await pool.query(
      `INSERT INTO platform_rules (rule_id, selector_level, platform, effect, status)
       VALUES ($1, 'platform', $2, $3, 'active')`,
      [id, platformName, effect],
    );
    return id;
  }

  async function addEvent(platformName: string, id = randomUUID()) {
    eventIds.push(id);
    await pool.query(
      `INSERT INTO platform_dynamic_events
         (event_id, platform, event_type, severity, effective_start, effective_end, status)
       VALUES ($1, $2, 'algorithm_change', 'high', now() - interval '1 hour', now() + interval '1 day', 'active')`,
      [id, platformName],
    );
    return id;
  }

  async function preview(platformName: string, overrides: Record<string, unknown> = {}) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-adapter/preview',
      headers: opsAuth,
      payload: {
        pws_snapshot_id: pwsFrozenId,
        platform: platformName,
        slot_type: 'short_video',
        ...overrides,
      },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as Record<string, any>;
  }

  it('gates preview behind verified operations staff and returns 404 for unknown snapshots', async () => {
    const noToken = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-adapter/preview',
      payload: { pws_snapshot_id: pwsFrozenId, platform, slot_type: 'short_video' },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongRole = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-adapter/preview',
      headers: reviewerAuth,
      payload: { pws_snapshot_id: pwsFrozenId, platform, slot_type: 'short_video' },
    });
    expect(wrongRole.statusCode).toBe(403);

    const missing = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-adapter/preview',
      headers: opsAuth,
      payload: { pws_snapshot_id: 'nope', platform, slot_type: 'short_video' },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'pws snapshot not found: nope' });
  });

  it('returns allow, block, downgrade, pending_review and missing five-key shapes', async () => {
    const allow = await preview(platform);
    expect(allow.pws).toMatchObject({ pws_id: pwsFrozenId, frozen: true, version: 'v2.0' });
    expect(allow.platform_rules).toEqual({ effect: null, matched_rule_ids: [] });
    expect(allow.dynamic_events).toEqual([]);
    expect(allow.adapter).toEqual({
      missing: false,
      decision: 'allow',
      reason: 'no blocking rules or dynamic signals',
      refs: [],
      gate: 'pending_review',
    });
    expect(allow.previewed_by).toBe(opsStaffId);

    const blockedPlatform = `${platform}_blocked`;
    const blockedRule = await addRule(blockedPlatform, 'blocked');
    const blocked = await preview(blockedPlatform);
    expect(blocked.adapter).toMatchObject({
      decision: 'block',
      reason: 'platform rule effect=blocked',
      refs: [`rule:${blockedRule}`],
    });

    const partialPlatform = `${platform}_partial`;
    const partialRule = await addRule(partialPlatform, 'partial');
    const downgraded = await preview(partialPlatform);
    expect(downgraded.adapter).toMatchObject({
      decision: 'downgrade',
      reason: 'platform rule effect=partial',
      refs: [`rule:${partialRule}`],
    });
    expect(downgraded.platform_rules.effect).toBe('partial');

    const eventPlatform = `${platform}_event`;
    await addEvent(eventPlatform);
    const pending = await preview(eventPlatform);
    expect(pending.adapter).toMatchObject({
      decision: 'pending_review',
      reason: 'active dynamic signal requires human review',
    });
    expect(pending.dynamic_events).toHaveLength(1);

    const winPlatform = `${platform}_win`;
    await addRule(winPlatform, 'blocked');
    await addEvent(winPlatform);
    const win = await preview(winPlatform);
    expect(win.adapter.decision).toBe('block');

    const stale = await preview(platform, { pws_snapshot_id: pwsStaleId });
    expect(stale.pws.frozen).toBe(false);
    expect(stale.adapter).toEqual({
      missing: true,
      decision: null,
      reason: 'no_frozen_pws',
      refs: [],
      gate: null,
    });
  });

  it('creates pending candidates, rejects duplicates and allows a new one after resolution', async () => {
    const noToken = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-adapter/candidates',
      payload: {
        pws_snapshot_id: pwsFrozenId,
        platform,
        slot_type: 'short_video',
        actor: { id: 'ops', roles: ['operations'] },
      },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongRole = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-adapter/candidates',
      headers: reviewerAuth,
      payload: {
        pws_snapshot_id: pwsFrozenId,
        platform,
        slot_type: 'short_video',
        actor: { id: 'x', roles: [] },
      },
    });
    expect(wrongRole.statusCode).toBe(403);

    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-adapter/candidates',
      headers: opsAuth,
      payload: {
        pws_snapshot_id: pwsFrozenId,
        platform,
        slot_type: 'short_video',
        actor: { id: 'spoof', roles: ['operations'] },
      },
    });
    expect(created.statusCode).toBe(201);
    const candidate = created.json() as Record<string, unknown>;
    candidateIds.push(String(candidate.candidate_id));
    expect(candidate).toMatchObject({
      status: 'pending',
      source: 'synthetic',
      decision: 'allow',
      missing: false,
      created_by: opsStaffId,
      reason: 'no blocking rules or dynamic signals',
    });

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-adapter/candidates',
      headers: opsAuth,
      payload: {
        pws_snapshot_id: pwsFrozenId,
        platform,
        slot_type: 'short_video',
        actor: { id: 'x', roles: [] },
      },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({
      detail: `pending candidate exists: ${String(candidate.candidate_id)}`,
    });

    const approved = await app.inject({
      method: 'POST',
      url: `/api/admin/platform-adapter/candidates/${String(candidate.candidate_id)}/approve`,
      headers: opsAuth,
      payload: { actor: { id: 'x', roles: ['operations'] } },
    });
    expect(approved.statusCode).toBe(200);

    const second = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-adapter/candidates',
      headers: opsAuth,
      payload: {
        pws_snapshot_id: pwsFrozenId,
        platform,
        slot_type: 'short_video',
        actor: { id: 'x', roles: [] },
      },
    });
    expect(second.statusCode).toBe(201);
    const secondId = String((second.json() as { candidate_id: string }).candidate_id);
    candidateIds.push(secondId);
    expect(secondId).not.toBe(candidate.candidate_id);

    const audit = await pool.query<{ detail: Record<string, unknown> }>(
      `SELECT detail FROM audit_logs
        WHERE action = 'platform_adapter.candidate_created' AND entity_id = $1`,
      [candidate.candidate_id],
    );
    expect(audit.rows[0]?.detail).toMatchObject({
      decision: 'allow',
      missing: false,
      source: 'synthetic',
    });
  });
});
