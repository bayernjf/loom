import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey, STAFF_KEY_PREFIX } from '../src/core/staff_auth.js';

describe('publish slots routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const platform = `p-${suffix}`;
  const slotType = `st-${suffix}`;
  const codeMain = `slot-${suffix}-a`;
  const codeAi = `slot-${suffix}-b`;
  const goal = 'CONVERSION';
  const opsStaffId = randomUUID();
  const dictStaffId = randomUUID();
  const opsKeyId = randomUUID();
  const dictKeyId = randomUUID();
  const opsToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const dictToken = `${STAFF_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const slotIds: string[] = [];
  const auditStartedAt = new Date(Date.now() - 1000).toISOString();
  let app: ReturnType<typeof buildApp>;
  let originalWeight: Record<string, unknown> | undefined;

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
    originalWeight = (await pool.query('SELECT * FROM goal_fit_weights WHERE goal = $1', [goal])).rows[0];
    await pool.query(
      `INSERT INTO goal_fit_weights (goal, weights, updated_by, updated_at)
       VALUES ($1, $2::jsonb, 'test', now())
       ON CONFLICT (goal) DO UPDATE SET weights = EXCLUDED.weights, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [goal, JSON.stringify({ traffic: 0.4, safe: 0.3, conv: 0.2, load: 0.1 })],
    );
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query(
      `DELETE FROM audit_logs WHERE created_at >= $1 AND entity_id = ANY($2::text[])`,
      [auditStartedAt, slotIds],
    );
    await pool.query('DELETE FROM publish_slots WHERE created_by = $1', [opsStaffId]);
    if (originalWeight) {
      await pool.query(
        `UPDATE goal_fit_weights SET weights = $2::jsonb, updated_by = $3, updated_at = $4 WHERE goal = $1`,
        [goal, JSON.stringify(originalWeight.weights), originalWeight.updated_by, originalWeight.updated_at],
      );
    } else {
      await pool.query('DELETE FROM goal_fit_weights WHERE goal = $1', [goal]);
    }
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = ANY($1)', [[opsKeyId, dictKeyId]]);
    await pool.end();
  });

  const create = async (payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/api/admin/publish-slots',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { item: payload, actor: { id: 'spoofed', roles: ['operations'] } },
    });

  it('creates, updates, lists, archives slots and evaluates fit score', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/publish-slots?actor_id=u&roles=product_reviewer',
    });
    expect(forbidden.statusCode).toBe(403);

    const list = await app.inject({
      method: 'GET',
      url: `/api/admin/publish-slots?actor_id=u&roles=platform_admin&platform=${platform}`,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual([]);

    const noToken = await app.inject({
      method: 'POST',
      url: '/api/admin/publish-slots',
      payload: { item: { platform, code: codeMain, name: 'Main', slot_type: slotType }, actor: { id: 'u', roles: [] } },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongToken = await app.inject({
      method: 'POST',
      url: '/api/admin/publish-slots',
      headers: { authorization: `Bearer ${dictToken}` },
      payload: { item: { platform, code: codeMain, name: 'Main', slot_type: slotType }, actor: { id: 'u', roles: [] } },
    });
    expect(wrongToken.statusCode).toBe(403);

    const created = await create({
      platform, code: codeMain, name: 'Main', slot_type: slotType,
      chars_max: 120, dur_min: 5, dur_max: 30,
      traffic: 80, safe: 90, conv: 70, load: 60,
      gate: 'pending_gate', source_url: 'https://example.com/a',
    });
    expect(created.statusCode).toBe(201);
    const slot = created.json() as Record<string, unknown>;
    const slotId = String(slot.slot_id);
    slotIds.push(slotId);
    expect(slot).toMatchObject({
      platform, code: codeMain, slot_type: slotType,
      traffic: 80, safe: 90, conv: 70, load: 60,
      score_source: 'manual_eval', gate: 'approved', status: 'active',
    });

    const duplicate = await create({ platform, code: codeMain, name: 'Dup', slot_type: slotType });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({ detail: `slot code taken: ${codeMain}` });

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/admin/publish-slots/${slotId}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: {
          platform, code: codeMain, name: 'Main Updated', slot_type: slotType,
          traffic: 100, safe: 90, conv: 50, load: 60, gate: 'pending_gate',
        },
        actor: { id: 'u', roles: [] },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({ name: 'Main Updated', traffic: 100, conv: 50, gate: 'approved' });

    const updateAudit = await pool.query<{ detail: Record<string, unknown> }>(
      `SELECT detail FROM audit_logs WHERE entity_id = $1 AND action = 'slot.update' ORDER BY created_at DESC LIMIT 1`,
      [slotId],
    );
    expect(updateAudit.rows[0]?.detail.fit_dim_changes).toEqual({
      traffic: { before: 80, after: 100 },
      conv: { before: 70, after: 50 },
    });

    const fitMissingGoal = await app.inject({
      method: 'GET',
      url: `/api/admin/publish-slots/${slotId}/fit-score?actor_id=u&roles=operations`,
    });
    expect(fitMissingGoal.statusCode).toBe(422);

    const fitOk = await app.inject({
      method: 'GET',
      url: `/api/admin/publish-slots/${slotId}/fit-score?actor_id=u&roles=operations&goal=${goal}`,
    });
    expect(fitOk.statusCode).toBe(200);
    const fitBody = fitOk.json() as {
      fit_score: number; incomplete: boolean; learning: null;
      breakdown: Array<{ dim: string; score: number; weight: number; contribution: number }>;
    };
    expect(fitBody.incomplete).toBe(false);
    expect(fitBody.fit_score).toBeCloseTo(100 * 0.4 + 90 * 0.3 + 50 * 0.2 + 60 * 0.1, 10);
    expect(fitBody.breakdown.map((row) => row.dim)).toEqual(['traffic', 'safe', 'conv', 'load']);
    expect(fitBody.learning).toBeNull();

    const fitNoWeights = await app.inject({
      method: 'GET',
      url: `/api/admin/publish-slots/${slotId}/fit-score?actor_id=u&roles=operations&goal=NO_SUCH_GOAL`,
    });
    expect(fitNoWeights.statusCode).toBe(200);
    expect(fitNoWeights.json()).toMatchObject({
      fit_score: null, incomplete: true, learning: null,
      breakdown: [
        { dim: 'traffic', score: 100, weight: null, contribution: null },
        { dim: 'safe', score: 90, weight: null, contribution: null },
        { dim: 'conv', score: 50, weight: null, contribution: null },
        { dim: 'load', score: 60, weight: null, contribution: null },
      ],
    });

    const fitMissing = await app.inject({
      method: 'GET',
      url: `/api/admin/publish-slots/${randomUUID()}/fit-score?actor_id=u&roles=operations&goal=${goal}`,
    });
    expect(fitMissing.statusCode).toBe(404);

    const archiveNoToken = await app.inject({
      method: 'DELETE',
      url: `/api/admin/publish-slots/${slotId}`,
      payload: { actor: { id: 'u', roles: [] } },
    });
    expect(archiveNoToken.statusCode).toBe(401);

    const archived = await app.inject({
      method: 'DELETE',
      url: `/api/admin/publish-slots/${slotId}`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { actor: { id: 'u', roles: [] } },
    });
    expect(archived.statusCode).toBe(204);

    const activeAfter = await app.inject({
      method: 'GET',
      url: `/api/admin/publish-slots?actor_id=u&roles=operations&platform=${platform}`,
    });
    expect(activeAfter.json()).toEqual([]);

    const archivedList = await app.inject({
      method: 'GET',
      url: `/api/admin/publish-slots?actor_id=u&roles=operations&platform=${platform}&status=archived`,
    });
    expect((archivedList.json() as Array<{ slot_id: string; status: string }>)).toEqual([
      expect.objectContaining({ slot_id: slotId, status: 'archived' }),
    ]);
  });

  it('runs the AI slot candidate pipeline with gates and manual approval', async () => {
    const extraDims = await app.inject({
      method: 'POST',
      url: '/api/admin/publish-slots/ai-candidate',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: { platform, code: codeAi, name: 'AI Slot', slot_type: slotType, traffic: 50 },
        actor: { id: 'u', roles: [] },
      },
    });
    expect(extraDims.statusCode).toBe(422);

    const candidate = await app.inject({
      method: 'POST',
      url: '/api/admin/publish-slots/ai-candidate',
      headers: { authorization: `Bearer ${opsToken}` },
      payload: {
        item: {
          platform, code: codeAi, name: 'AI Slot', slot_type: slotType,
          chars_max: 200, risk: 'low', source_url: 'https://example.com/ai',
        },
        actor: { id: 'u', roles: [] },
      },
    });
    expect(candidate.statusCode).toBe(201);
    const slot = candidate.json() as Record<string, unknown>;
    const slotId = String(slot.slot_id);
    slotIds.push(slotId);
    expect(slot).toMatchObject({
      code: codeAi, traffic: 0, safe: 0, conv: 0, load: 0,
      score_source: 'ai', gate: 'pending_gate', status: 'active',
    });

    const pendingList = await app.inject({
      method: 'GET',
      url: `/api/admin/publish-slots?actor_id=u&roles=operations&platform=${platform}&gate=pending_gate`,
    });
    expect((pendingList.json() as Array<{ slot_id: string }>).map((row) => row.slot_id)).toEqual([slotId]);

    const approveNoToken = await app.inject({
      method: 'POST',
      url: `/api/admin/publish-slots/${slotId}/approve`,
      payload: { traffic: 70, safe: 80, conv: 60, load: 50, actor: { id: 'u', roles: [] } },
    });
    expect(approveNoToken.statusCode).toBe(401);

    const approveBadRange = await app.inject({
      method: 'POST',
      url: `/api/admin/publish-slots/${slotId}/approve`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { traffic: 101, safe: 80, conv: 60, load: 50, actor: { id: 'u', roles: [] } },
    });
    expect(approveBadRange.statusCode).toBe(422);

    const approved = await app.inject({
      method: 'POST',
      url: `/api/admin/publish-slots/${slotId}/approve`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { traffic: 70, safe: 80, conv: 60, load: 50, actor: { id: 'u', roles: [] } },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({
      traffic: 70, safe: 80, conv: 60, load: 50,
      score_source: 'manual_eval', gate: 'approved',
    });

    const approveAgain = await app.inject({
      method: 'POST',
      url: `/api/admin/publish-slots/${slotId}/approve`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { traffic: 70, safe: 80, conv: 60, load: 50, actor: { id: 'u', roles: [] } },
    });
    expect(approveAgain.statusCode).toBe(409);
    expect(approveAgain.json()).toEqual({
      detail: `slot ${codeAi} is in gate approved, only pending_gate can be approved`,
    });

    const approveMissing = await app.inject({
      method: 'POST',
      url: `/api/admin/publish-slots/${randomUUID()}/approve`,
      headers: { authorization: `Bearer ${opsToken}` },
      payload: { traffic: 70, safe: 80, conv: 60, load: 50, actor: { id: 'u', roles: [] } },
    });
    expect(approveMissing.statusCode).toBe(404);

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY created_at`,
      [slotId],
    );
    expect(audits.rows.map((row) => row.action)).toEqual([
      'slot.ai_candidate_create',
      'slot.ai_candidate_approve',
    ]);
  });
});
