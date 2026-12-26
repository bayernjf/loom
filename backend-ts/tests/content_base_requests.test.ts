import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('content base v1 requests route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const keyId = randomUUID();
  const secret = `loom_${randomBytes(24).toString('base64url')}`;
  const headers = { authorization: `Bearer ${secret}` };
  const candidateIds: string[] = [];
  const idempotencyKey = `zz-cb-${randomBytes(4).toString('hex')}`;
  const actor = { id: 'owner-1', roles: ['owner'] };
  let app: FastifyInstance;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO agent_api_keys (key_id, name, key_hash, key_prefix, status)
       VALUES ($1, 'content-base-agent', $2, $3, 'active')`,
      [keyId, hashKey(secret), secret.slice(0, 12)],
    );
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    if (candidateIds.length) {
      await pool.query('DELETE FROM audit_logs WHERE entity_id = ANY($1)', [candidateIds]);
      await pool.query('DELETE FROM content_candidates WHERE candidate_id = ANY($1)', [candidateIds]);
    }
    await pool.query('DELETE FROM agent_api_keys WHERE key_id = $1', [keyId]);
    await pool.end();
  });

  function requestBody(overrides: Record<string, unknown> = {}) {
    return {
      product_id: `sku-${idempotencyKey}`,
      channel: 'douyin',
      content_type: 'detail',
      inputs: { title: '纯棉T恤' },
      actor,
      ...overrides,
    };
  }

  it('requires an agent key for all v1 content endpoints', async () => {
    const submit = await app.inject({
      method: 'POST',
      url: '/api/v1/content/requests',
      payload: requestBody(),
    });
    expect(submit.statusCode).toBe(401);
    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/content/requests',
      headers: { authorization: 'Bearer loom_nope' },
      payload: requestBody(),
    });
    expect(bad.statusCode).toBe(401);
  });

  it('submits candidates, enforces idempotency and rejects banned words', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/content/requests',
      headers,
      payload: requestBody({ idempotency_key: idempotencyKey }),
    });
    expect(created.statusCode).toBe(201);
    const candidate = created.json() as Record<string, unknown>;
    candidateIds.push(String(candidate.candidate_id));
    expect(candidate).toMatchObject({
      status: 'pending_review',
      final_body: null,
      content_type: 'detail',
      evidence_refs: ['content-base:deterministic-assembly'],
    });

    const repeated = await app.inject({
      method: 'POST',
      url: '/api/v1/content/requests',
      headers,
      payload: requestBody({ idempotency_key: idempotencyKey }),
    });
    expect(repeated.statusCode).toBe(201);
    expect(repeated.json()).toMatchObject({ candidate_id: candidate.candidate_id });

    const banned = await app.inject({
      method: 'POST',
      url: '/api/v1/content/requests',
      headers,
      payload: requestBody({
        inputs: { title: '全网最有效' },
        constraints: { banned: ['最有效'] },
      }),
    });
    expect(banned.statusCode).toBe(422);
    expect(banned.json()).toEqual({ detail: "content input hits banned word: '最有效'" });

    const locale = await app.inject({
      method: 'POST',
      url: '/api/v1/content/requests',
      headers,
      payload: requestBody({ locale: 'en-US' }),
    });
    expect(locale.statusCode).toBe(201);
    candidateIds.push(String((locale.json() as { candidate_id: string }).candidate_id));

    const invalidLocale = await app.inject({
      method: 'POST',
      url: '/api/v1/content/requests',
      headers,
      payload: requestBody({ constraints: { locale: 'not a locale!' } }),
    });
    expect(invalidLocale.statusCode).toBe(422);
  });

  it('lists, gets and reviews candidates with terminal-state guards', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/content/requests',
      headers,
      payload: requestBody(),
    });
    const candidateId = String((created.json() as { candidate_id: string }).candidate_id);
    candidateIds.push(candidateId);

    const listed = await app.inject({
      method: 'GET',
      url: `/api/v1/content?status=pending_review&product_id=sku-${idempotencyKey}`,
      headers,
    });
    expect(listed.statusCode).toBe(200);
    expect(
      (listed.json() as { candidates: Array<{ candidate_id: string }> }).candidates.map(
        (row) => row.candidate_id,
      ),
    ).toContain(candidateId);

    const got = await app.inject({
      method: 'GET',
      url: `/api/v1/content/${candidateId}`,
      headers,
    });
    expect(got.statusCode).toBe(200);
    expect(got.json()).toMatchObject({ candidate_id: candidateId });

    const missing = await app.inject({
      method: 'GET',
      url: '/api/v1/content/zz-missing',
      headers,
    });
    expect(missing.statusCode).toBe(404);

    const modifiedWithoutBody = await app.inject({
      method: 'POST',
      url: `/api/v1/content/${candidateId}/review`,
      headers,
      payload: { decision: 'modified', actor },
    });
    expect(modifiedWithoutBody.statusCode).toBe(422);

    const confirmed = await app.inject({
      method: 'POST',
      url: `/api/v1/content/${candidateId}/review`,
      headers,
      payload: { decision: 'confirmed', actor },
    });
    expect(confirmed.statusCode).toBe(200);
    const confirmedBody = confirmed.json() as { final_body: unknown; body: unknown };
    expect(confirmedBody.final_body).toEqual(confirmedBody.body);

    const secondDecision = await app.inject({
      method: 'POST',
      url: `/api/v1/content/${candidateId}/review`,
      headers,
      payload: { decision: 'rejected', actor },
    });
    expect(secondDecision.statusCode).toBe(409);

    const missingReview = await app.inject({
      method: 'POST',
      url: '/api/v1/content/zz-missing/review',
      headers,
      payload: { decision: 'confirmed', actor },
    });
    expect(missingReview.statusCode).toBe(404);

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY created_at, id`,
      [candidateId],
    );
    expect(audits.rows.map((row) => row.action)).toEqual([
      'content_base.candidate_submitted',
      'content_base.candidate_confirmed',
    ]);
  });
});
