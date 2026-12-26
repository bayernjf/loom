import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('PWS CCR run route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const compliance = { id: 'ic-1', roles: ['internal_compliance'] };
  const ops = { id: 'ops-1', roles: ['operations'] };
  const tenantId = `zz-ccrrun-${suffix}`;
  const wordBans: string[] = [];
  const intakeIds: string[] = [];
  const productSpaceIds: string[] = [];
  const pwsIds: string[] = [];
  let app: FastifyInstance;

  async function seedSpace(options: {
    sensitive?: boolean;
    industry?: string;
    atoms: string[];
    status?: string;
    active?: boolean;
  }) {
    const psId = randomUUID();
    productSpaceIds.push(psId);
    const intake = randomUUID();
    intakeIds.push(intake);
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'stored', '{}'::jsonb)`,
      [intake, tenantId],
    );
    const industry = options.industry ?? `zz_ind_${suffix}`;
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot,
          industry_tag, sensitive_industry)
       VALUES ($1, $2, $3, 'modeling', '{}'::jsonb, $4, $5)`,
      [psId, tenantId, intake, industry, options.sensitive ?? false],
    );
    const pwsId = randomUUID();
    pwsIds.push(pwsId);
    await pool.query(
      `INSERT INTO pws_snapshots
         (pws_id, tenant_id, product_space_id, version, status, is_active, fingerprint,
          snapshot, readiness)
       VALUES ($1, $2, $3, 'v1.0', $4, $5, $6, $7::jsonb, '{}'::jsonb)`,
      [
        pwsId,
        tenantId,
        psId,
        options.status ?? 'frozen',
        options.active ?? true,
        `fp-${pwsId}`,
        JSON.stringify({ atoms: options.atoms.map((content) => ({ content })) }),
      ],
    );
    return { psId, pwsId, industry };
  }

  async function seedWord(input: {
    word: string;
    action: 'ban' | 'downgrade';
    level?: string;
    country?: string | null;
    layer?: string | null;
    downgrade_target?: string | null;
  }) {
    const entryId = randomUUID();
    wordBans.push(entryId);
    await pool.query(
      `INSERT INTO compliance_wordlist
         (entry_id, word, level, action, downgrade_target, country, industry, layer,
          status, effective_from, activated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, 'active', NULL, now())`,
      [
        entryId,
        input.word,
        input.level ?? 'critical',
        input.action,
        input.downgrade_target ?? null,
        input.country ?? null,
        input.layer ?? 'base',
      ],
    );
    return entryId;
  }

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM law_reviews WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ccr_reports WHERE pws_id = ANY($1)', [pwsIds]);
    await pool.query('DELETE FROM pws_snapshots WHERE pws_id = ANY($1)', [pwsIds]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = ANY($1)', [productSpaceIds]);
    if (intakeIds.length) {
      await pool.query(
        'DELETE FROM product_intake_applications WHERE intake_id = ANY($1)',
        [intakeIds],
      );
    }
    if (wordBans.length) {
      await pool.query('DELETE FROM compliance_wordlist WHERE entry_id = ANY($1)', [wordBans]);
    }
    await pool.end();
  });

  it('guards role/state/existence and appends clean, blocked and downgrade reports', async () => {
    const { pwsId: blockedPws } = await seedSpace({
      atoms: [`温和 zzban${suffix}`],
    });
    const { pwsId: cleanPws, psId: cleanPs } = await seedSpace({
      atoms: ['温和 水润'],
    });
    const { pwsId: downgradePws } = await seedSpace({
      atoms: [`温和 zzdg${suffix}`],
    });
    const banEntry = await seedWord({ word: `zzban${suffix}`, action: 'ban' });
    const downgradeEntry = await seedWord({
      word: `zzdg${suffix}`,
      action: 'downgrade',
      level: 'high',
      downgrade_target: 'mitigate',
    });
    // Same word also has a base downgrade: country/base priority keeps ban.
    await seedWord({ word: `zzban${suffix}`, action: 'downgrade', level: 'high' });

    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/pws/${blockedPws}/ccr/run`,
      payload: { actor: ops },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({ detail: 'requires internal_compliance role' });

    const missing = await app.inject({
      method: 'POST',
      url: `/api/pws/${randomUUID()}/ccr/run`,
      payload: { actor: compliance },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'pws snapshot not found' });

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/pws/${blockedPws}/ccr/run`,
      payload: { actor: compliance },
    });
    expect(blocked.statusCode).toBe(200);
    const blockedBody = blocked.json() as {
      report: Record<string, unknown>;
      law_review: unknown;
    };
    expect(blockedBody.law_review).toBeNull();
    expect(blockedBody.report).toMatchObject({
      pws_id: blockedPws,
      status: 'blocked',
      block_required: true,
      country: null,
      decided_by: null,
    });
    const hits = blockedBody.report.hits as {
      bans: Array<{ word: string; entry_id: string }>;
      downgrades: unknown[];
    };
    expect(hits.bans).toHaveLength(1);
    expect(hits.bans[0]).toMatchObject({ word: `zzban${suffix}`, entry_id: banEntry });
    expect(hits.downgrades).toEqual([]);

    const second = await app.inject({
      method: 'POST',
      url: `/api/pws/${blockedPws}/ccr/run`,
      payload: { actor: compliance },
    });
    expect(second.statusCode).toBe(200);
    const reports = await pool.query(
      'SELECT ccr_id FROM ccr_reports WHERE pws_id = $1',
      [blockedPws],
    );
    expect(reports.rowCount).toBe(2);

    const clean = await app.inject({
      method: 'POST',
      url: `/api/pws/${cleanPws}/ccr/run`,
      payload: { actor: compliance },
    });
    expect(clean.json()).toMatchObject({
      report: { status: 'clean', block_required: false },
    });

    const downgrade = await app.inject({
      method: 'POST',
      url: `/api/pws/${downgradePws}/ccr/run`,
      payload: { actor: compliance },
    });
    const dgBody = downgrade.json() as {
      report: { status: string; block_required: boolean; hits: { downgrades: unknown[] } };
    };
    expect(dgBody.report).toMatchObject({ status: 'downgrade_pending', block_required: false });
    expect(dgBody.report.hits.downgrades[0]).toMatchObject({
      word: `zzdg${suffix}`,
      entry_id: downgradeEntry,
      downgrade_target: 'mitigate',
    });

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE action = 'ccr.run' AND tenant_id = $1`,
      [tenantId],
    );
    expect(audits.rowCount).toBeGreaterThanOrEqual(4);
    void cleanPs;

    const wrongState = await seedSpace({
      atoms: ['x'],
      status: 'superseded',
      active: false,
    });
    const notCleanable = await app.inject({
      method: 'POST',
      url: `/api/pws/${wrongState.pwsId}/ccr/run`,
      payload: { actor: compliance },
    });
    expect(notCleanable.statusCode).toBe(409);
    expect(notCleanable.json()).toEqual({
      detail: `PWS ${wrongState.pwsId} is superseded, only active frozen is cleanable`,
    });
  });

  it('filters entries by market country and triggers idempotent sensitive law review', async () => {
    const { pwsId, industry } = await seedSpace({
      sensitive: true,
      atoms: [`zzcn${suffix} zzdg${suffix}`],
    });
    await seedWord({ word: `zzcn${suffix}`, action: 'ban', country: 'CN' });
    await seedWord({
      word: `zzdg${suffix}`,
      action: 'downgrade',
      level: 'high',
      country: 'US',
      downgrade_target: 'mitigate',
    });

    const us = await app.inject({
      method: 'POST',
      url: `/api/pws/${pwsId}/ccr/run`,
      payload: { actor: compliance, country: 'US' },
    });
    expect(us.statusCode).toBe(200);
    const usBody = us.json() as {
      report: { status: string; hits: { bans: unknown[]; downgrades: unknown[] } };
      law_review: { law_review_id: string; status: string; domain: string } | null;
    };
    expect(usBody.report.status).toBe('downgrade_pending');
    expect(usBody.report.hits.bans).toEqual([]);
    expect(usBody.law_review).toMatchObject({ status: 'pending', domain: industry });

    const repeat = await app.inject({
      method: 'POST',
      url: `/api/pws/${pwsId}/ccr/run`,
      payload: { actor: compliance, country: 'US' },
    });
    const repeatBody = repeat.json() as { law_review: { law_review_id: string } };
    expect(repeatBody.law_review.law_review_id).toBe(usBody.law_review?.law_review_id);
    const laws = await pool.query('SELECT 1 FROM law_reviews WHERE pws_id = $1', [pwsId]);
    expect(laws.rowCount).toBe(1);
    const todos = await pool.query<{ todo_type: string; assignee_role: string }>(
      `SELECT todo_type, assignee_role FROM ops_todos
        WHERE tenant_id = $1 AND todo_type = 'law_review'`,
      [tenantId],
    );
    expect(todos.rows).toEqual([{ todo_type: 'law_review', assignee_role: 'internal_compliance' }]);
    const triggerAudit = await pool.query(
      `SELECT 1 FROM audit_logs WHERE action = 'ccr.law_review_triggered' AND tenant_id = $1`,
      [tenantId],
    );
    expect(triggerAudit.rowCount).toBe(1);

    const cn = await app.inject({
      method: 'POST',
      url: `/api/pws/${pwsId}/ccr/run`,
      payload: { actor: compliance, country: 'CN' },
    });
    expect(cn.json()).toMatchObject({
      report: { status: 'blocked', block_required: true },
    });
  });
});
