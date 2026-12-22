import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('platform rules routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const platform = `p-${suffix}`;
  const slotType = `st-${suffix}`;
  const slotId = `slot-${suffix}`;
  const opsStaffId = randomUUID();
  const dictStaffId = randomUUID();
  const opsKeyId = randomUUID();
  const dictKeyId = randomUUID();
  const opsToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const dictToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const eventIds = [randomUUID(), randomUUID(), randomUUID()];
  const ruleIds: string[] = [];
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO staff_api_keys
         (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'ops', '["operations"]'::jsonb, $3, $4, 'active'),
              ($5, $6, 'dict', '["dictionary_admin"]'::jsonb, $7, $8, 'active')`,
      [
        opsKeyId, opsStaffId, hashKey(opsToken), opsToken.slice(0, 12),
        dictKeyId, dictStaffId, hashKey(dictToken), dictToken.slice(0, 12),
      ],
    );
    const now = new Date();
    const past = new Date(now.getTime() - 60_000).toISOString();
    const future = new Date(now.getTime() + 86_400_000).toISOString();
    await pool.query(
      `INSERT INTO platform_dynamic_events
         (event_id, platform, slot_id, event_type, severity, effective_start, effective_end, note, status)
       VALUES ($1, $4, $5, 'policy', 'high', $6, NULL, 'active slot', 'active'),
              ($2, $4, NULL, 'policy', 'low', $6, NULL, 'active null', 'active'),
              ($3, $4, $5, 'policy', 'low', $7, NULL, 'future', 'active')`,
      [eventIds[0], eventIds[1], eventIds[2], platform, slotId, past, future],
    );
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM platform_rules WHERE created_by = $1', [opsStaffId]);
    await pool.query('DELETE FROM platform_dynamic_events WHERE platform = $1', [platform]);
    await pool.query(
      `DELETE FROM audit_logs WHERE created_at >= $1 AND entity_id = ANY($2::text[])`,
      [auditStartedAt, [...ruleIds, ...eventIds]],
    );
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, dictKeyId]]);
    await pool.end();
  });

  it('validates, creates, conflicts, overwrites, lists and archives rules', async () => {
    const forbiddenRead = await app.inject({
      method: 'GET',
      url: '/api/admin/platform-rules?actor_id=u&roles=product_reviewer',
    });
    expect(forbiddenRead.statusCode).toBe(403);

    const read = await app.inject({
      method: 'GET',
      url: `/api/admin/platform-rules?actor_id=u&roles=platform_admin&platform=${platform}`,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual([]);

    const noToken = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-rules',
      payload: {
        item: { selector_level: 'platform', platform, effect: 'partial' },
        actor: { id: 'u', roles: ['operations'] },
      },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongRole = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-rules',
      headers: { authorization: `Bearer ${dictToken}` },
      payload: {
        item: { selector_level: 'platform', platform, effect: 'partial' },
        actor: { id: 'u', roles: ['operations'] },
      },
    });
    expect(wrongRole.statusCode).toBe(403);

    const badSelector = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-rules',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { selector_level: 'slot', platform, slot_type: slotType, effect: 'partial' },
        actor: { id: 'u', roles: ['operations'] },
      },
    });
    expect(badSelector.statusCode).toBe(422);
    expect(badSelector.json()).toEqual({ detail: { violations: ['slot_id_required'] } });

    const badEffect = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-rules',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { selector_level: 'platform', platform, effect: 'native' },
        actor: { id: 'u', roles: ['operations'] },
      },
    });
    expect(badEffect.statusCode).toBe(422);
    expect(badEffect.json()).toEqual({ detail: { violations: ['unknown_effect:native'] } });

    const created = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-rules',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { selector_level: 'platform', platform, effect: 'partial', note: 'first' },
        actor: { id: 'u', roles: ['operations'] },
      },
    });
    expect(created.statusCode).toBe(201);
    const first = created.json() as { rule_id: string; status: string; platform: string; effect: string };
    ruleIds.push(first.rule_id);
    expect(first).toMatchObject({ selector_level: 'platform', platform, effect: 'partial', status: 'active' });

    const conflict = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-rules',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { selector_level: 'platform', platform, effect: 'blocked' },
        actor: { id: 'u', roles: ['operations'] },
      },
    });
    expect(conflict.statusCode).toBe(409);
    const conflictBody = conflict.json() as { detail: { detail: string; conflicts: Array<{ rule_id: string }> } };
    expect(conflictBody.detail.detail).toContain('conflicting rules');
    expect(conflictBody.detail.conflicts.map((rule) => rule.rule_id)).toEqual([first.rule_id]);

    const overwritten = await app.inject({
      method: 'POST',
      url: '/api/admin/platform-rules',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { selector_level: 'platform', platform, effect: 'blocked', note: 'second' },
        overwrite: true,
        actor: { id: 'u', roles: ['operations'] },
      },
    });
    expect(overwritten.statusCode).toBe(201);
    const second = overwritten.json() as { rule_id: string };
    ruleIds.push(second.rule_id);

    const active = await app.inject({
      method: 'GET',
      url: `/api/admin/platform-rules?actor_id=u&roles=operations&platform=${platform}`,
    });
    expect((active.json() as Array<{ rule_id: string }>).map((rule) => rule.rule_id)).toEqual([second.rule_id]);

    const all = await app.inject({
      method: 'GET',
      url: `/api/admin/platform-rules?actor_id=u&roles=operations&platform=${platform}&status=archived`,
    });
    expect((all.json() as Array<{ rule_id: string; status: string }>)).toEqual([
      expect.objectContaining({ rule_id: first.rule_id, status: 'archived' }),
    ]);

    const audit = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs
        WHERE entity_id = $1 AND created_at >= $2 ORDER BY created_at`,
      [second.rule_id, auditStartedAt],
    );
    expect(audit.rows[0]).toMatchObject({ action: 'rule.create', detail: { overwritten: [first.rule_id] } });

    const archiveNoToken = await app.inject({
      method: 'DELETE',
      url: `/api/admin/platform-rules/${second.rule_id}`,
      payload: { actor: { id: 'u', roles: ['operations'] } },
    });
    expect(archiveNoToken.statusCode).toBe(401);

    const archive = await app.inject({
      method: 'DELETE',
      url: `/api/admin/platform-rules/${second.rule_id}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { actor: { id: 'u', roles: ['operations'] } },
    });
    expect(archive.statusCode).toBe(204);
    expect(archive.body).toBe('');

    const archiveMissing = await app.inject({
      method: 'DELETE',
      url: `/api/admin/platform-rules/${randomUUID()}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { actor: { id: 'u', roles: ['operations'] } },
    });
    expect(archiveMissing.statusCode).toBe(404);
  });

  it('matches rules by selector priority and returns active advisory events', async () => {
    const create = async (item: Record<string, unknown>) => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/admin/platform-rules',
        headers: { authorization: `Bearer ${opsToken}` },
        payload: { item, actor: { id: 'u', roles: ['operations'] } },
      });
      expect(response.statusCode).toBe(201);
      ruleIds.push((response.json() as { rule_id: string }).rule_id);
      return (response.json() as { rule_id: string }).rule_id;
    };
    const slotTypeRule = await create({ selector_level: 'slot_type', slot_type: slotType, effect: 'partial' });
    const platformRule = await create({ selector_level: 'platform', platform, effect: 'partial' });
    const platformSlotTypeRule = await create({
      selector_level: 'platform_slot_type', platform, slot_type: slotType, effect: 'partial',
    });
    const slotRule = await create({
      selector_level: 'slot', platform, slot_type: slotType, slot_id: slotId, effect: 'blocked',
    });

    const missingParams = await app.inject({
      method: 'GET',
      url: '/api/admin/platform-rules/match?actor_id=u&roles=operations',
    });
    expect(missingParams.statusCode).toBe(422);

    const withoutSlot = await app.inject({
      method: 'GET',
      url: `/api/admin/platform-rules/match?actor_id=u&roles=platform_admin&platform=${platform}&slot_type=${slotType}`,
    });
    expect(withoutSlot.statusCode).toBe(200);
    const withoutSlotBody = withoutSlot.json() as { effect: string; matched_rule_ids: string[]; events: unknown[] };
    expect(withoutSlotBody.effect).toBe('partial');
    expect(withoutSlotBody.matched_rule_ids).toEqual(
      expect.arrayContaining([slotTypeRule, platformRule, platformSlotTypeRule]),
    );
    expect(withoutSlotBody.matched_rule_ids).not.toContain(slotRule);
    const eventIdsReturned = (withoutSlotBody.events as Array<{ event_id: string }>).map((event) => event.event_id).sort();
    expect(eventIdsReturned).toEqual([eventIds[0], eventIds[1]].sort());

    const withSlot = await app.inject({
      method: 'GET',
      url: `/api/admin/platform-rules/match?actor_id=u&roles=operations&platform=${platform}&slot_type=${slotType}&slot_id=${slotId}`,
    });
    const withSlotBody = withSlot.json() as { effect: string; matched_rule_ids: string[] };
    expect(withSlotBody.effect).toBe('blocked');
    expect(withSlotBody.matched_rule_ids).toContain(slotRule);
  });
});
