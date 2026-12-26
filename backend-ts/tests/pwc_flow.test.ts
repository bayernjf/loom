import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

interface SpaceFixture {
  tenantId: string;
  intakeId: string;
  psId: string;
  poolId: string;
  dimA: string;
  dimB: string;
  atomIds: string[];
}

describe('PWC funnel and consume routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const keyId = randomUUID();
  const token = `loom_staff_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${token}` };
  const spaces: SpaceFixture[] = [];
  const wordIds: string[] = [];
  let app: FastifyInstance;

  async function seedSpace(input: {
    contents?: string[];
    approvedPool?: boolean;
  } = {}): Promise<SpaceFixture> {
    const tenantId = `zz-pwc-${suffix}-${spaces.length}`;
    const intakeId = randomUUID();
    const psId = randomUUID();
    const poolId = randomUUID();
    const dimA = randomUUID();
    const dimB = randomUUID();
    const batchId = randomUUID();
    const candidateId = randomUUID();
    const atomIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const contents = input.contents ?? ['温和洁面', '水润肤感', '清爽质地', '绵密泡沫'];
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'submitted', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot, industry_tag)
       VALUES ($1, $2, $3, 'modeling', '{}'::jsonb, $4)`,
      [psId, tenantId, intakeId, `zz_ind_${suffix}`],
    );
    await pool.query(
      `INSERT INTO field_pools
         (pool_id, tenant_id, product_space_id, gate, compliant, violations,
          target_atom_min, target_atom_max)
       VALUES ($1, $2, $3, $4, TRUE, '[]'::jsonb, 1, 10)`,
      [poolId, tenantId, psId, input.approvedPool === false ? 'pending' : 'approved'],
    );
    await pool.query(
      `INSERT INTO atom_batches
         (batch_id, tenant_id, product_space_id, pool_id, batch_size, source,
          sensitive_snapshot, submitted_by)
       VALUES ($1, $2, $3, $4, 4, 'manual', false, 'ops')`,
      [batchId, tenantId, psId, poolId],
    );
    await pool.query(
      `INSERT INTO atom_candidates
         (candidate_id, tenant_id, batch_id, product_space_id, pool_id, content, normalized,
          risk_level, risk_source, matched_words, low_affinity, aliases, status, evidence)
       VALUES ($1, $2, $3, $4, $5, 'atom', 'atom', 'low', 'ai', '[]'::jsonb, false,
               '[]'::jsonb, 'approved', 'lab')`,
      [candidateId, tenantId, batchId, psId, poolId],
    );
    const dims = [dimA, dimA, dimB, dimB];
    for (let i = 0; i < atomIds.length; i += 1) {
      await pool.query(
        `INSERT INTO product_atom_instances
           (atom_id, tenant_id, product_space_id, pool_id, candidate_id, content, normalized,
            aliases, risk_level, risk_source, status, reference_count, fid, fact_type, dimension_id)
         VALUES ($1, $2, $3, $4, $5, $6::text, $9::varchar, '[]'::jsonb, 'low', 'ai',
                 'approved', 1, $7, 'fact', $8)`,
        [
          atomIds[i],
          tenantId,
          psId,
          poolId,
          candidateId,
          contents[i] ?? `atom-${i}`,
          `fid-${i}`,
          dims[i],
          `norm-${psId.slice(0, 8)}-${i}`,
        ],
      );
    }
    const fixture = { tenantId, intakeId, psId, poolId, dimA, dimB, atomIds };
    spaces.push(fixture);
    return fixture;
  }

  async function funnel(
    psId: string,
    payload: Record<string, unknown>,
    useAuth = true,
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/product-spaces/${psId}/pwc/funnel`,
      headers: useAuth ? headers : {},
      payload: { actor: { id: 'ops', roles: ['operations'] }, ...payload },
    });
  }

  async function consume(psId: string, payload: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: `/api/product-spaces/${psId}/pwc/consume`,
      headers,
      payload: { actor: { id: 'ops', roles: ['operations'] }, ...payload },
    });
  }

  async function updateConfig(key: string, value: unknown) {
    await pool.query(`UPDATE config_items SET value = $2::jsonb WHERE key = $1`, [
      key,
      JSON.stringify(value),
    ]);
  }

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO staff_api_keys (key_id, staff_id, staff_name, roles, key_hash, key_prefix, status)
       VALUES ($1, $2, 'zz pwc ops', '["operations"]'::jsonb, $3, $4, 'active')`,
      [keyId, `zz-pwc-staff-${suffix}`, hashKey(token), token.slice(0, 12)],
    );
    for (const code of ['ENGAGEMENT', 'CONVERSION', 'EDUCATION', 'TRUST', 'RETENTION']) {
      await pool.query(
        `INSERT INTO content_goals (code, status)
         SELECT $1::varchar, 'active'
          WHERE NOT EXISTS (SELECT 1 FROM content_goals WHERE code = $1::varchar)`,
        [code],
      );
    }
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = ANY($1)', [
      spaces.map((space) => space.tenantId),
    ]);
    await pool.query('DELETE FROM skill_runs WHERE tenant_id = ANY($1)', [
      spaces.map((space) => space.tenantId),
    ]);
    const psIds = spaces.map((space) => space.psId);
    await pool.query(
      `DELETE FROM pwc_usage_records
        WHERE pwc_id IN (SELECT pwc_id FROM condition_packages WHERE product_space_id = ANY($1))`,
      [psIds],
    );
    await pool.query(
      `DELETE FROM pwc_platform_states
        WHERE pwc_id IN (SELECT pwc_id FROM condition_packages WHERE product_space_id = ANY($1))`,
      [psIds],
    );
    await pool.query(
      `DELETE FROM pwc_combo_items
        WHERE pwc_id IN (SELECT pwc_id FROM condition_packages WHERE product_space_id = ANY($1))`,
      [psIds],
    );
    await pool.query('DELETE FROM condition_packages WHERE product_space_id = ANY($1)', [psIds]);
    await pool.query('DELETE FROM product_atom_instances WHERE product_space_id = ANY($1)', [psIds]);
    await pool.query('DELETE FROM atom_candidates WHERE product_space_id = ANY($1)', [psIds]);
    await pool.query('DELETE FROM atom_batches WHERE product_space_id = ANY($1)', [psIds]);
    await pool.query('DELETE FROM field_pools WHERE product_space_id = ANY($1)', [psIds]);
    await pool.query('DELETE FROM pwc_pool_configs WHERE product_space_id = ANY($1)', [psIds]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = ANY($1)', [psIds]);
    await pool.query(
      'DELETE FROM product_intake_applications WHERE intake_id = ANY($1)',
      [spaces.map((space) => space.intakeId)],
    );
    if (wordIds.length) {
      await pool.query('DELETE FROM compliance_wordlist WHERE entry_id = ANY($1)', [wordIds]);
    }
    await pool.query('DELETE FROM staff_api_keys WHERE key_id = $1', [keyId]);
    await pool.end();
  });

  it('requires verified operations token, validates structure and truncates funnel by score', async () => {
    const space = await seedSpace();
    const unauthorized = await funnel(
      space.psId,
      { combos: [{ atom_ids: [space.atomIds[0], space.atomIds[2]] }] },
      false,
    );
    expect(unauthorized.statusCode).toBe(401);

    const missing = await funnel(randomUUID(), {
      combos: [{ atom_ids: [space.atomIds[0], space.atomIds[2]] }],
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'product space not found' });

    const noPool = await funnel(
      (await seedSpace({ approvedPool: false })).psId,
      { combos: [{ atom_ids: [space.atomIds[0], space.atomIds[2]] }] },
    );
    expect(noPool.statusCode).toBe(409);
    expect(noPool.json()).toEqual({ detail: 'PWC funnel requires an approved FieldPool' });

    const unknown = await funnel(space.psId, {
      combos: [{ atom_ids: [space.atomIds[0], 'atom-nope'] }],
    });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json()).toEqual({ detail: 'atoms not found: atom-nope' });

    const duplicateAtom = await funnel(space.psId, {
      combos: [{ atom_ids: [space.atomIds[0], space.atomIds[0]] }],
    });
    expect(duplicateAtom.statusCode).toBe(422);
    expect(duplicateAtom.json()).toEqual({ detail: 'combo contains duplicate atoms' });

    const oneDim = await funnel(space.psId, {
      combos: [{ atom_ids: [space.atomIds[0], space.atomIds[1]] }],
    });
    expect(oneDim.statusCode).toBe(422);
    expect(oneDim.json()).toEqual({ detail: 'combo must span at least two field dimensions' });

    const badGoal = await funnel(space.psId, {
      combos: [{ atom_ids: [space.atomIds[0], space.atomIds[2]], goals: ['NOPE'] }],
    });
    expect(badGoal.statusCode).toBe(422);

    const duplicateRun = await funnel(space.psId, {
      combos: [
        { atom_ids: [space.atomIds[0], space.atomIds[2]] },
        { atom_ids: [space.atomIds[2], space.atomIds[0]] },
      ],
    });
    expect(duplicateRun.statusCode).toBe(422);
    expect(duplicateRun.json()).toEqual({
      detail: 'duplicate atom combo within the same funnel run',
    });

    const other = await seedSpace();
    const cross = await funnel(space.psId, {
      combos: [{ atom_ids: [space.atomIds[0], other.atomIds[2]] }],
    });
    expect(cross.statusCode).toBe(422);
    expect(cross.json()).toEqual({
      detail: `atom ${other.atomIds[2]} belongs to another product space`,
    });

    const result = await funnel(space.psId, {
      combos: [
        { atom_ids: [space.atomIds[0], space.atomIds[2]], logic_score: 0.9, fit_score: 0.9 },
        { atom_ids: [space.atomIds[0], space.atomIds[3]], logic_score: 0.2, fit_score: 0.2 },
        { atom_ids: [space.atomIds[1], space.atomIds[2]], logic_score: 0.8, fit_score: 0.6 },
      ],
      batch_size: 2,
    });
    expect(result.statusCode).toBe(200);
    const created = result.json() as Array<{
      pwc_id: string;
      score: number;
      gate_status: string;
      status: string;
      combo_atom_ids: string[];
      score_detail: { diversity: number };
    }>;
    expect(created.map((pwc) => Number(pwc.score.toFixed(6)))).toEqual([0.94, 0.82]);
    expect(created[0]).toMatchObject({
      gate_status: 'pending',
      status: 'pending_gate',
    });
    expect(created[0]!.score_detail.diversity).toBe(1);
    expect(created[0]!.combo_atom_ids).toHaveLength(2);
    const persisted = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${space.psId}/pwcs`,
    });
    expect(
      (persisted.json() as Array<{ score: number }>).map((pwc) => Number(pwc.score.toFixed(6))),
    ).toEqual([0.94, 0.82]);

    const unscored = await funnel(space.psId, {
      combos: [{ atom_ids: [space.atomIds[1], space.atomIds[3]] }],
    });
    const unscoredBody = unscored.json() as Array<{
      score: number | null;
      score_incomplete: boolean;
      score_detail: { logic: string; fit: string };
    }>;
    expect(unscoredBody[0]).toMatchObject({
      score: null,
      score_incomplete: true,
      score_detail: { logic: '—', fit: '—' },
    });
  });

  it('applies detector and prefilter switches and blocks banned combos including manual', async () => {
    const space = await seedSpace({ contents: ['温和根治护理', '水润肤感', '清爽质地', '绵密泡沫'] });
    const entryId = randomUUID();
    wordIds.push(entryId);
    await pool.query(
      `INSERT INTO compliance_wordlist
         (entry_id, word, level, action, country, layer, status, activated_at)
       VALUES ($1, '根治', 'critical', 'ban', NULL, 'base', 'active', now())`,
      [entryId],
    );
    const blocked = await funnel(space.psId, {
      combos: [{ atom_ids: [space.atomIds[0], space.atomIds[2]], logic_score: 0.8, fit_score: 0.6 }],
    });
    expect(blocked.statusCode).toBe(200);
    expect((blocked.json() as Array<{ gate_status: string; compliance: unknown }>)[0]).toMatchObject({
      gate_status: 'blocked',
      compliance: { ban: [{ word: '根治', level: 'critical' }] },
    });

    const manualBlocked = await funnel(space.psId, {
      combos: [{ atom_ids: [space.atomIds[0], space.atomIds[2]], logic_score: 0.8, fit_score: 0.6 }],
      source: 'manual',
    });
    expect((manualBlocked.json() as Array<{ gate_status: string }>)[0]!.gate_status).toBe('blocked');

    await updateConfig('pwc.detectors', [
      { name: 'compliance_wordlist', enabled: false },
      { name: 'logic_ai', enabled: false },
      { name: 'fit_ai', enabled: false },
    ]);
    try {
      const off = await funnel(space.psId, {
        combos: [{ atom_ids: [space.atomIds[0], space.atomIds[2]], logic_score: 0.8, fit_score: 0.6 }],
      });
      expect(off.statusCode).toBe(200);
      expect((off.json() as Array<{ gate_status: string }>)[0]!.gate_status).toBe('pending');

      await updateConfig('pwc.detectors', [{ name: 'logic_ai', enabled: true }]);
      const unimplemented = await funnel(space.psId, {
        combos: [{ atom_ids: [space.atomIds[0], space.atomIds[2]] }],
      });
      expect(unimplemented.statusCode).toBe(422);
      expect(unimplemented.json()).toMatchObject({
        detail: expect.stringContaining('not implemented'),
      });
    } finally {
      await updateConfig('pwc.detectors', [
        { name: 'compliance_wordlist', enabled: true },
        { name: 'logic_ai', enabled: false },
        { name: 'fit_ai', enabled: false },
      ]);
    }

    await updateConfig('pwc.prefilter_rules', [
      { name: 'dimension_mutex', enabled: false },
      { name: 'market_filter', enabled: true },
      { name: 'customer_exclusion', enabled: false },
    ]);
    try {
      const ai = await funnel(space.psId, {
        combos: [{ atom_ids: [space.atomIds[2], space.atomIds[3]], logic_score: 0.8, fit_score: 0.6 }],
      });
      expect(ai.statusCode).toBe(422);
      expect(ai.json()).toMatchObject({ detail: expect.stringContaining('not implemented') });
      const manual = await funnel(space.psId, {
        combos: [{ atom_ids: [space.atomIds[1], space.atomIds[2]], logic_score: 0.8, fit_score: 0.6 }],
        source: 'manual',
      });
      expect(manual.statusCode).toBe(200);
      expect((manual.json() as Array<{ source: string }>)[0]!.source).toBe('manual');
    } finally {
      await updateConfig('pwc.prefilter_rules', [
        { name: 'dimension_mutex', enabled: false },
        { name: 'market_filter', enabled: false },
        { name: 'customer_exclusion', enabled: false },
      ]);
    }
  });

  it('consumes by score, dedups slots, applies goals, cooldown, high reuse and terminal used', async () => {
    const space = await seedSpace();
    const first = await funnel(space.psId, {
      combos: [
        { atom_ids: [space.atomIds[0], space.atomIds[2]], logic_score: 0.2, fit_score: 0.2 },
      ],
    });
    const lowId = (first.json() as Array<{ pwc_id: string }>)[0]!.pwc_id;
    const second = await funnel(space.psId, {
      combos: [
        {
          atom_ids: [space.atomIds[0], space.atomIds[3]],
          logic_score: 0.9,
          fit_score: 0.9,
          goals: ['TRUST'],
        },
      ],
    });
    const highId = (second.json() as Array<{ pwc_id: string }>)[0]!.pwc_id;
    for (const id of [lowId, highId]) {
      const gate = await app.inject({
        method: 'POST',
        url: `/api/pwcs/${id}/gate`,
        payload: { decision: 'approve', actor: { id: 'rev', roles: ['product_reviewer'] } },
      });
      expect(gate.statusCode).toBe(200);
    }

    const missGoal = await consume(space.psId, {
      platform: 'xhs',
      account: 'acc1',
      slot: 'X-01',
      goals: ['CONVERSION'],
    });
    expect(missGoal.statusCode).toBe(409);

    const r1 = await consume(space.psId, {
      platform: 'xhs',
      account: 'acc1',
      slot: 'X-01',
      goals: ['TRUST'],
    });
    expect(r1.statusCode).toBe(200);
    const body1 = r1.json() as {
      pwc: { pwc_id: string };
      platform_state: { state: string; cooldown_until: string | null };
      pool_ready_count: number;
      pool_health: string;
      restock_hint: boolean;
      restock_run_id: string | null;
    };
    expect(body1.pwc.pwc_id).toBe(highId);
    expect(body1.platform_state.state).toBe('available');
    expect(body1.pool_ready_count).toBe(2);
    expect(body1.pool_health).toBe('critical');
    expect(body1.restock_hint).toBe(true);
    expect(body1.restock_run_id).not.toBeNull();

    const r2 = await consume(space.psId, {
      platform: 'xhs',
      account: 'acc1',
      slot: 'X-01',
    });
    expect(r2.statusCode).toBe(200);
    expect((r2.json() as { pwc: { pwc_id: string } }).pwc.pwc_id).toBe(lowId);
    expect((r2.json() as { restock_run_id: string | null }).restock_run_id).toBeNull();

    const r3 = await consume(space.psId, {
      platform: 'xhs',
      account: 'acc1',
      slot: 'X-01',
    });
    expect(r3.statusCode).toBe(409);
    expect(r3.json()).toEqual({
      detail: 'no available PWC for this platform/account/slot',
    });

    const crossPlatform = await consume(space.psId, {
      platform: 'douyin',
      account: 'acc1',
      slot: 'X-01',
    });
    expect(crossPlatform.statusCode).toBe(200);
    expect((crossPlatform.json() as { pwc: { pwc_id: string } }).pwc.pwc_id).toBe(highId);

    const audit = await pool.query(
      `SELECT COUNT(*) AS count FROM audit_logs WHERE action = 'pwc.consume' AND tenant_id = $1`,
      [space.tenantId],
    );
    expect(Number(audit.rows[0]?.count)).toBe(3);
    const restock = await pool.query(
      `SELECT COUNT(*) AS count FROM skill_runs
        WHERE source = 'restock_auto' AND product_space_id = $1`,
      [space.psId],
    );
    expect(Number(restock.rows[0]?.count)).toBe(1);
  });

  it('cools down after three platform hits and marks high reuse and used terminal states', async () => {
    const space = await seedSpace();
    await pool.query(
      `INSERT INTO pwc_pool_configs (product_space_id, target_platforms, high_reuse_n)
       VALUES ($1, '["xhs","douyin"]'::jsonb, 2)`,
      [space.psId],
    );
    const funnelResult = await funnel(space.psId, {
      combos: [{ atom_ids: [space.atomIds[0], space.atomIds[2]], logic_score: 0.8, fit_score: 0.6 }],
    });
    const pwcId = (funnelResult.json() as Array<{ pwc_id: string }>)[0]!.pwc_id;
    await app.inject({
      method: 'POST',
      url: `/api/pwcs/${pwcId}/gate`,
      payload: { decision: 'approve', actor: { id: 'rev', roles: ['product_reviewer'] } },
    });

    const third = await consume(space.psId, {
      platform: 'xhs',
      account: 'acc0',
      slot: 'X-01',
    });
    expect(third.statusCode).toBe(200);
    const second = await consume(space.psId, {
      platform: 'xhs',
      account: 'acc1',
      slot: 'X-01',
    });
    expect(second.statusCode).toBe(200);
    const first = await consume(space.psId, {
      platform: 'xhs',
      account: 'acc2',
      slot: 'X-01',
    });
    expect(first.statusCode).toBe(200);
    const state = (first.json() as {
      platform_state: { state: string; cooldown_until: string | null };
    }).platform_state;
    expect(state.state).toBe('cooldown');
    expect(state.cooldown_until).not.toBeNull();

    const blocked = await consume(space.psId, {
      platform: 'xhs',
      account: 'acc9',
      slot: 'X-02',
    });
    expect(blocked.statusCode).toBe(409);

    const other = await consume(space.psId, {
      platform: 'douyin',
      account: 'acc9',
      slot: 'X-02',
    });
    expect(other.statusCode).toBe(200);

    const detail = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${space.psId}/pwcs`,
    });
    expect((detail.json() as Array<{ status: string; high_reuse: boolean }>)[0]).toMatchObject({
      status: 'used',
      high_reuse: true,
    });
    const extra = await consume(space.psId, {
      platform: 'wechat',
      account: 'a',
      slot: 's',
    });
    expect(extra.statusCode).toBe(409);

    await pool.query(
      `UPDATE pwc_platform_states SET cooldown_until = now() - interval '1 day'
        WHERE pwc_id = $1 AND platform = 'xhs'`,
      [pwcId],
    );
    await pool.query(
      `UPDATE pwc_usage_records SET used_at = now() - interval '10 days'
        WHERE pwc_id = $1 AND platform = 'xhs'`,
      [pwcId],
    );
    await pool.query(`UPDATE condition_packages SET status = 'ready' WHERE pwc_id = $1`, [pwcId]);
    const recovered = await consume(space.psId, {
      platform: 'xhs',
      account: 'acc10',
      slot: 'X-03',
    });
    expect(recovered.statusCode).toBe(200);
    expect((recovered.json() as { platform_state: { state: string } }).platform_state.state).toBe(
      'available',
    );
  });
});
