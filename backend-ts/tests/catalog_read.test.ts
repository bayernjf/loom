import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('import job, admin wordlist, atom and PWC read routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-t-${suffix}`;
  const intakeId = `zz-intake-${suffix}`;
  const productSpaceId = `zz-ps-${suffix}`;
  const poolId = `zz-pool-${suffix}`;
  const batchId = `zz-batch-${suffix}`;
  const importJobA = randomUUID();
  const importJobB = randomUUID();
  const wordActive = `zz-w-active-${suffix}`;
  const wordArchived = `zz-w-arch-${suffix}`;
  const candIds = [randomUUID(), randomUUID(), randomUUID()];
  const conflictId = randomUUID();
  const atomIds = [randomUUID(), randomUUID()];
  const pwcIds = [randomUUID(), randomUUID()];
  const comboItemId = randomUUID();
  const g2CandidateId = randomUUID();
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO import_jobs
         (job_id, tenant_id, content_id, format, payload, filename, status,
          received, matched, orphan, upserted, row_count, requested_by, error,
          errors, created_at, completed_at)
       VALUES ($1, $3, 'content-1', 'csv', 'payload', 'one.csv', 'completed',
               3, 2, 1, 2, 3, 'ops', NULL, '[{"row":2},{"row":3,"msg":"bad"},1]'::text,
               '2026-12-22T10:00:00Z', '2026-12-22T10:01:00Z'),
              ($2, $3, 'content-2', 'xlsx', 'payload', NULL, 'failed',
               0, 0, 0, 0, 0, 'ops', 'bad file', 'not-json', '2026-12-22T11:00:00Z', NULL)`,
      [importJobA, importJobB, tenantId],
    );
    await pool.query(
      `INSERT INTO compliance_wordlist
         (entry_id, word, level, action, downgrade_target, country, industry,
          effective_from, effective_until, status, created_by, created_at, updated_at, layer, activated_at)
       VALUES ($1, $2, 'high', 'ban', NULL, NULL, NULL, NULL, NULL, 'active', 'ops', now(), now(), 'base', NULL),
              ($3, $4, 'low', 'downgrade', 'soft', 'US', 'food', NULL, NULL, 'archived', 'ops', now(), now(), 'country', now())`,
      [randomUUID(), wordActive, randomUUID(), wordArchived],
    );
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'approved', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, profile_snapshot)
       VALUES ($1, $2, $3, '{}'::jsonb)`,
      [productSpaceId, tenantId, intakeId],
    );
    await pool.query(
      `INSERT INTO field_pools
         (pool_id, tenant_id, product_space_id, gate, compliant, violations,
          target_atom_min, target_atom_max)
       VALUES ($1, $2, $3, 'approved', true, '[]'::jsonb, 1, 10)`,
      [poolId, tenantId, productSpaceId],
    );
    await pool.query(
      `INSERT INTO atom_batches
         (batch_id, tenant_id, product_space_id, pool_id, batch_size, source, sensitive_snapshot)
       VALUES ($1, $2, $3, $4, 3, 'manual', false)`,
      [batchId, tenantId, productSpaceId, poolId],
    );
    for (let i = 0; i < 3; i += 1) {
      await pool.query(
        `INSERT INTO atom_candidates
           (candidate_id, tenant_id, batch_id, product_space_id, pool_id,
            dimension_id, fid, content, normalized, fact_type, risk_level,
            risk_source, matched_words, affinity, low_affinity, evidence,
            evidence_due_at, cluster_id, aliases, alias_of, status,
            reject_reason, approved_atom_id, created_at)
         VALUES ($1, $2, $3, $4, $5, 'dim-1', 'fid-1', $6, $11, 'fact',
                 'low', 'lexicon', '[]'::jsonb, $7, false, $8,
                 '2026-12-23T00:00:00Z', NULL, '["alias"]'::jsonb, NULL, $9,
                 NULL, NULL, $10)`,
        [
          candIds[i], tenantId, batchId, productSpaceId, poolId,
          `content-${i}`, i === 0 ? 0.2 : i === 1 ? 0.8 : null,
          i === 1 ? 'evidence' : null,
          i === 1 ? 'approved' : 'pending',
          `2026-12-22T0${i + 1}:00:00Z`, `content-${i}`,
        ],
      );
    }
    await pool.query(
      `INSERT INTO atom_conflicts
         (conflict_id, candidate_id, type, status, detail, created_at, resolved_at)
       VALUES ($1, $2, 'numeric', 'open', '{}'::jsonb, now(), NULL)`,
      [conflictId, candIds[1]],
    );
    for (let i = 0; i < 2; i += 1) {
      await pool.query(
        `INSERT INTO product_atom_instances
           (atom_id, tenant_id, product_space_id, pool_id, candidate_id,
            dimension_id, fid, content, normalized, fact_type, aliases,
            risk_level, risk_source, affinity, status, reference_count,
            created_at)
         VALUES ($1, $2, $3, $4, $5, 'dim-1', 'fid-1', $6, $11, 'fact',
                 '[]'::jsonb, 'low', 'lexicon', $7, $8, $9, $10)`,
        [
          atomIds[i], tenantId, productSpaceId, poolId, candIds[i],
          `atom-${i}`, i === 0 ? 0.1 : 0.9,
          i === 0 ? 'active' : 'archived', i === 0 ? 2 : 0,
          `2026-12-22T0${i + 1}:00:00Z`, `atom-${i}`,
        ],
      );
    }
    for (let i = 0; i < 2; i += 1) {
      await pool.query(
        `INSERT INTO condition_packages
           (pwc_id, tenant_id, product_space_id, weight, goals, strategy_refs,
            structure_refs, expression_refs, compliance_result, score, score_detail,
            score_incomplete, source, dup_of, is_backup, gate_status, status,
            reject_reason, usage_count, high_reuse, is_hot, created_at)
         VALUES ($1, $2, $3, 5, '["sales"]'::jsonb, '[]'::jsonb, '[]'::jsonb,
                 '[]'::jsonb, '{"passed":true}'::jsonb, $4, '{}'::jsonb, false,
                 'manual', NULL, false, 'approved', $5, NULL, 1, false, false, $6)`,
        [
          pwcIds[i], tenantId, productSpaceId, i === 0 ? 0.3 : 0.9,
          i === 0 ? 'approved' : 'archived', `2026-12-22T0${i + 1}:00:00Z`,
        ],
      );
    }
    await pool.query(
      `INSERT INTO pwc_combo_items (item_id, pwc_id, atom_id, dimension_id, fid)
       VALUES ($1, $2, $3, 'dim-1', 'fid-1')`,
      [comboItemId, pwcIds[1], atomIds[0]],
    );
    await pool.query(
      `INSERT INTO g2_field_candidates
         (candidate_id, tenant_id, field_name, definition, source_layer,
          source_route, confidence, dup, related_fid, status)
       VALUES ($1, $2, 'zz field', 'def', 'llm', 'route-a', 0.75, false, 'fid-1', 'pending')`,
      [g2CandidateId, tenantId],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM import_jobs WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM compliance_wordlist WHERE word = ANY($1)', [
      [wordActive, wordArchived],
    ]);
    await pool.query('DELETE FROM pwc_combo_items WHERE pwc_id = ANY($1)', [pwcIds]);
    await pool.query('DELETE FROM g2_field_candidates WHERE candidate_id = $1', [g2CandidateId]);
    await pool.query('DELETE FROM condition_packages WHERE pwc_id = ANY($1)', [pwcIds]);
    await pool.query('DELETE FROM product_atom_instances WHERE atom_id = ANY($1)', [atomIds]);
    await pool.query('DELETE FROM atom_conflicts WHERE conflict_id = $1', [conflictId]);
    await pool.query('DELETE FROM atom_candidates WHERE candidate_id = ANY($1)', [candIds]);
    await pool.query('DELETE FROM atom_batches WHERE batch_id = $1', [batchId]);
    await pool.query('DELETE FROM field_pools WHERE pool_id = $1', [poolId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.end();
  });

  it('lists and reads tenant-scoped import jobs with parsed errors', async () => {
    const missingTenant = await app.inject({
      method: 'GET',
      url: '/api/effects/backfill/jobs',
    });
    expect(missingTenant.statusCode).toBe(422);

    const list = await app.inject({
      method: 'GET',
      url: `/api/effects/backfill/jobs?tenant_id=${tenantId}`,
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as { tenant_id: string; count: number; jobs: Array<Record<string, unknown>> };
    expect(body.tenant_id).toBe(tenantId);
    expect(body.count).toBe(2);
    expect(body.jobs[0]).toMatchObject({
      job_id: importJobB,
      status: 'failed',
      errors: null,
      completed_at: null,
    });
    expect(body.jobs[1]).toMatchObject({
      job_id: importJobA,
      errors: [{ row: 2 }, { row: 3, msg: 'bad' }],
      row_count: 3,
    });

    const filtered = await app.inject({
      method: 'GET',
      url: `/api/effects/backfill/jobs?tenant_id=${tenantId}&content_id=content-1`,
    });
    expect(filtered.json()).toMatchObject({ count: 1 });
    expect((filtered.json() as { jobs: Array<{ job_id: string }> }).jobs[0]?.job_id).toBe(importJobA);

    const detail = await app.inject({
      method: 'GET',
      url: `/api/effects/backfill/jobs/${importJobA}?tenant_id=${tenantId}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ job_id: importJobA, filename: 'one.csv', matched: 2 });

    const crossTenant = await app.inject({
      method: 'GET',
      url: `/api/effects/backfill/jobs/${importJobA}?tenant_id=other-${suffix}`,
    });
    expect(crossTenant.statusCode).toBe(404);
    expect(crossTenant.json()).toEqual({ detail: 'import job not found' });
  });

  it('serves admin wordlist with role gate and status/level filters', async () => {
    const noActor = await app.inject({ method: 'GET', url: '/api/admin/compliance-wordlist' });
    expect(noActor.statusCode).toBe(422);

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/compliance-wordlist?actor_id=u&roles=product_reviewer',
    });
    expect(forbidden.statusCode).toBe(403);

    const active = await app.inject({
      method: 'GET',
      url: '/api/admin/compliance-wordlist?actor_id=ops&roles=operations&level=high',
    });
    expect(active.statusCode).toBe(200);
    expect(active.json()).toContainEqual(
      expect.objectContaining({
        word: wordActive,
        entry_id: expect.any(String),
        status: 'active',
        downgrade_target: null,
        layer: 'base',
      }),
    );

    const archived = await app.inject({
      method: 'GET',
      url: '/api/admin/compliance-wordlist?actor_id=c&roles=internal_compliance&status=archived',
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toContainEqual(
      expect.objectContaining({
        word: wordArchived,
        status: 'archived',
        downgrade_target: 'soft',
        country: 'US',
      }),
    );
  });

  it('lists atom candidates with conflicts and supports created_at/affinity sorting', async () => {
    const created = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/atom-candidates`,
    });
    expect(created.statusCode).toBe(200);
    const rows = created.json() as Array<Record<string, unknown>>;
    expect(rows.map((row) => row.candidate_id)).toEqual(candIds);
    expect(rows[1]).toMatchObject({
      candidate_id: candIds[1],
      evidence: 'evidence',
      evidence_due_at: '2026-12-23T00:00:00.000Z',
      conflicts: [{ conflict_id: conflictId, type: 'numeric', status: 'open', resolved_at: null }],
    });

    const affinity = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/atom-candidates?sort=affinity`,
    });
    expect((affinity.json() as Array<{ candidate_id: string }>).map((row) => row.candidate_id)).toEqual([
      candIds[1],
      candIds[0],
      candIds[2],
    ]);

    const approved = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/atom-candidates?status=approved`,
    });
    expect(approved.json()).toHaveLength(1);

    const badSort = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/atoms?sort=bogus`,
    });
    expect(badSort.statusCode).toBe(422);
  });

  it('lists product atoms and condition packages with combo atom ids', async () => {
    const atoms = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/atoms?sort=affinity`,
    });
    expect(atoms.statusCode).toBe(200);
    const atomRows = atoms.json() as Array<Record<string, unknown>>;
    expect(atomRows.map((row) => row.atom_id)).toEqual([atomIds[1], atomIds[0]]);
    expect(atomRows[1]).toEqual({
      atom_id: atomIds[0],
      candidate_id: candIds[0],
      product_space_id: productSpaceId,
      pool_id: poolId,
      dimension_id: 'dim-1',
      fid: 'fid-1',
      content: 'atom-0',
      fact_type: 'fact',
      aliases: [],
      risk_level: 'low',
      risk_source: 'lexicon',
      status: 'active',
      reference_count: 2,
    });

    const activeAtoms = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/atoms?status=active`,
    });
    expect(activeAtoms.json()).toHaveLength(1);

    const pwcs = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/pwcs`,
    });
    expect(pwcs.statusCode).toBe(200);
    const pwcRows = pwcs.json() as Array<Record<string, unknown>>;
    expect(pwcRows.map((row) => row.pwc_id)).toEqual([pwcIds[1], pwcIds[0]]);
    expect(pwcRows[0]).toMatchObject({
      pwc_id: pwcIds[1],
      score: 0.9,
      goals: ['sales'],
      compliance: { passed: true },
      combo_atom_ids: [atomIds[0]],
      usage_count: 1,
    });

    const filtered = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/pwcs?status=approved`,
    });
    expect(filtered.json()).toHaveLength(1);
  });

  it('lists G2 candidates for dictionary admins', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/g2-candidates?actor_id=ops&roles=operations',
    });
    expect(forbidden.statusCode).toBe(403);

    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/g2-candidates?actor_id=dict&roles=dictionary_admin&status=pending',
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toContainEqual({
      candidate_id: g2CandidateId,
      tenant_id: tenantId,
      field_name: 'zz field',
      definition: 'def',
      source_layer: 'llm',
      source_route: 'route-a',
      confidence: 0.75,
      dup: false,
      related_fid: 'fid-1',
      status: 'pending',
    });
  });
});
