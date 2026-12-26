import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('admin SLA sweep runner', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-sla-${suffix}`;
  const intakeId = randomUUID();
  const productSpaceId = randomUUID();
  const poolId = randomUUID();
  const batchId = randomUUID();
  const atomCandidateId = randomUUID();
  const purgeContentId = randomUUID();
  const admin = { id: 'pa-1', roles: ['platform_admin'] };
  const ops = { id: 'ops-1', roles: ['operations'] };
  let app: FastifyInstance;
  let purgeApp: FastifyInstance;
  let wordlistEntryId: string | null = null;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    purgeApp = buildApp({
      pool,
      staffAuthEnabled: false,
      slaJobs: { discardPurgeEnabled: true, discardPurgeBatch: 20 },
    });
    await app.ready();
    await purgeApp.ready();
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
    await pool.query(
      `INSERT INTO field_pools
         (pool_id, tenant_id, product_space_id, gate, compliant, violations, target_atom_min, target_atom_max)
       VALUES ($1, $2, $3, 'approved', true, '[]'::jsonb, 3, 10)`,
      [poolId, tenantId, productSpaceId],
    );
    await pool.query(
      `INSERT INTO atom_batches
         (batch_id, tenant_id, product_space_id, pool_id, batch_size, source, sensitive_snapshot)
       VALUES ($1, $2, $3, $4, 2, 'manual', false)`,
      [batchId, tenantId, productSpaceId, poolId],
    );
    await pool.query(
      `INSERT INTO atom_candidates
         (candidate_id, tenant_id, batch_id, product_space_id, pool_id, content,
          normalized, risk_level, risk_source, matched_words, low_affinity, aliases,
          status, evidence, evidence_due_at, fact_type)
       VALUES ($1, $2, $3, $4, $5, $6::text, $6::varchar, 'low', 'none', '[]'::jsonb, false, '[]'::jsonb,
               'pending_evidence', 'old evidence', now() - interval '1 hour', 'fact')`,
      [atomCandidateId, tenantId, batchId, productSpaceId, poolId, `atom ${suffix}`],
    );
    await pool.query(
      `INSERT INTO ops_todos
         (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role, detail, due_at, created_at)
       VALUES (gen_random_uuid(), $1, 'evidence', 'atom_candidate', $2, 'open', 'operations',
               '{}'::jsonb, now() + interval '1 day', now() - interval '2 hours')`,
      [tenantId, atomCandidateId],
    );
    await pool.query(
      `INSERT INTO content_products
         (content_id, tenant_id, product_space_id, final_id, goal, platform, kind, language,
          body, review_hits, status, discard_reason, updated_at)
       VALUES ($1, $2, $3, $4, 'sales', 'tiktok', 'video', 'en', 'old discarded', '{}'::jsonb,
               'discarded', 'ops discard', now() - interval '365 days')`,
      [purgeContentId, tenantId, productSpaceId, `zz-sla-purge-${suffix}`],
    );
  });

  afterAll(async () => {
    await app?.close();
    await purgeApp?.close();
    if (wordlistEntryId) {
      await pool.query('DELETE FROM compliance_wordlist WHERE entry_id = $1', [wordlistEntryId]);
      await pool.query('DELETE FROM audit_logs WHERE entity_id = $1', [wordlistEntryId]);
    }
    await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM audit_logs WHERE entity_id = $1', [purgeContentId]);
    await pool.query('DELETE FROM content_products WHERE content_id = $1', [purgeContentId]);
    await pool.query('DELETE FROM atom_candidates WHERE candidate_id = $1', [atomCandidateId]);
    await pool.query('DELETE FROM atom_batches WHERE batch_id = $1', [batchId]);
    await pool.query('DELETE FROM field_pools WHERE pool_id = $1', [poolId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.end();
  });

  it('requires platform_admin and reports per-job results', async () => {
    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/admin/sla/run',
      payload: { actor: ops },
    });
    expect(forbidden.statusCode).toBe(403);

    const response = await app.inject({
      method: 'POST',
      url: '/api/admin/sla/run',
      payload: { actor: admin },
    });
    expect(response.statusCode).toBe(200);
    const report = response.json() as Record<string, { changed?: number; error?: string }>;
    expect(report).toMatchObject({
      todo_escalation: { changed: expect.any(Number) },
      wordlist_activation: { changed: 0 },
      atom_evidence_timeout: { changed: expect.any(Number) },
      discard_purge: { changed: 0 },
      pcp_weekly_recalc_scan: { changed: 0 },
      pcp_ai_recalc_propose: { changed: 0 },
      video_generation_poll: { changed: 0 },
    });
  });

  it('escalates overdue todos and resolves timed-out evidence candidates', async () => {
    const todoId = randomUUID();
    await pool.query(
      `INSERT INTO ops_todos
         (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role, detail, due_at, created_at)
       VALUES ($1, $2, 'ops_assist', 'c1_record', $3, 'open', 'operations', '{}'::jsonb,
               now() - interval '1 hour', now() - interval '73 hours')`,
      [todoId, tenantId, `c1-${suffix}`],
    );
    const response = await app.inject({
      method: 'POST',
      url: '/api/admin/sla/run',
      payload: { actor: admin },
    });
    expect(response.statusCode).toBe(200);

    const todo = await pool.query<{ status: string }>(
      'SELECT status FROM ops_todos WHERE todo_id = $1',
      [todoId],
    );
    expect(todo.rows[0]?.status).toBe('escalated');
    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_id = $1`,
      [todoId],
    );
    expect(audit.rows.map((row) => row.action)).toContain('c1.todo_escalated');

    const cand = await pool.query<{ status: string; reject_reason: string }>(
      'SELECT status, reject_reason FROM atom_candidates WHERE candidate_id = $1',
      [atomCandidateId],
    );
    expect(cand.rows[0]).toEqual({ status: 'rejected', reject_reason: 'evidence_timeout' });
    const evidenceTodo = await pool.query<{ status: string; resolution: string }>(
      `SELECT status, resolution FROM ops_todos
        WHERE entity_type = 'atom_candidate' AND entity_id = $1`,
      [atomCandidateId],
    );
    expect(evidenceTodo.rows[0]).toEqual({ status: 'resolved', resolution: 'evidence_timeout' });
    const candAudit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_type = 'atom_candidate' AND entity_id = $1`,
      [atomCandidateId],
    );
    expect(candAudit.rows.map((row) => row.action)).toEqual(['atom.evidence_timeout']);
  });

  it('activates due future wordlist entries once and rescans', async () => {
    const inserted = await pool.query<{ entry_id: string }>(
      `INSERT INTO compliance_wordlist
         (entry_id, word, level, action, country, industry, layer, status, effective_from, activated_at)
       VALUES (gen_random_uuid(), $1, 'critical', 'ban', NULL, NULL, 'base', 'active',
               now() - interval '5 minutes', NULL)
       RETURNING entry_id`,
      [`zz-sla-word-${suffix}`],
    );
    wordlistEntryId = inserted.rows[0]!.entry_id;
    const first = await app.inject({
      method: 'POST',
      url: '/api/admin/sla/run',
      payload: { actor: admin },
    });
    expect((first.json() as Record<string, { changed: number }>).wordlist_activation?.changed).toBe(1);
    const second = await app.inject({
      method: 'POST',
      url: '/api/admin/sla/run',
      payload: { actor: admin },
    });
    expect((second.json() as Record<string, { changed: number }>).wordlist_activation?.changed).toBe(0);
    const entry = await pool.query<{ activated_at: Date | null }>(
      'SELECT activated_at FROM compliance_wordlist WHERE entry_id = $1',
      [wordlistEntryId],
    );
    expect(entry.rows[0]?.activated_at).not.toBeNull();
  });

  it('purges expired discarded content only when the env-gated flag is enabled', async () => {
    const disabled = await app.inject({
      method: 'POST',
      url: '/api/admin/sla/run',
      payload: { actor: admin },
    });
    expect((disabled.json() as Record<string, { changed: number }>).discard_purge?.changed).toBe(0);
    const stillThere = await pool.query(
      'SELECT 1 FROM content_products WHERE content_id = $1',
      [purgeContentId],
    );
    expect(stillThere.rowCount).toBe(1);

    const enabled = await purgeApp.inject({
      method: 'POST',
      url: '/api/admin/sla/run',
      payload: { actor: admin },
    });
    expect((enabled.json() as Record<string, { changed: number }>).discard_purge?.changed).toBe(1);
    const gone = await pool.query(
      'SELECT 1 FROM content_products WHERE content_id = $1',
      [purgeContentId],
    );
    expect(gone.rowCount).toBe(0);
    const audit = await pool.query<{ action: string; detail: Record<string, unknown> }>(
      `SELECT action, detail FROM audit_logs WHERE entity_id = $1`,
      [purgeContentId],
    );
    expect(audit.rows[0]?.action).toBe('content.discard_purged');
    expect(audit.rows[0]?.detail).toMatchObject({ retention_days: 180 });
  });
});
