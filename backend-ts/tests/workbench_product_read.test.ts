import { randomBytes, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { hashKey } from '../src/core/staff_auth.js';

describe('product, workbench, analytics and v1 content read routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const tenantId = `zz-w-${suffix}`;
  const intakeId = randomUUID();
  const productSpaceId = randomUUID();
  const pwsId = randomUUID();
  const poolId = randomUUID();
  const batchId = randomUUID();
  const selectedDimId = randomUUID();
  const backupDimId = randomUUID();
  const candidateA = randomUUID();
  const candidateB = randomUUID();
  const conflictId = randomUUID();
  const adapterCandidateId = randomUUID();
  const effectRecordId = randomUUID();
  const effectContentId = randomUUID();
  const orphanRecordId = randomUUID();
  const runBatchId = randomUUID();
  const runPackageId = randomUUID();
  const skillCandidateBatch = randomUUID();
  const skillCandidatePackage = randomUUID();
  const legacyCandidateId = randomUUID();
  const legacyProductId = `zz-product-${suffix}`;
  const clientSecret = `loom_client_${randomBytes(24).toString('base64url')}`;
  const agentSecret = `loom_${randomBytes(24).toString('base64url')}`;
  const clientHeaders = { authorization: `Bearer ${clientSecret}` };
  const agentHeaders = { authorization: `Bearer ${agentSecret}` };
  const opsQuery = 'actor_id=ops-reader&roles=operations';
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
    await pool.query(
      `INSERT INTO client_access_tokens (token_id, tenant_id, client_name, key_hash, key_prefix, status)
       VALUES ($1, $2, 'zz-workbench-client', $3, $4, 'active')`,
      [randomUUID(), tenantId, hashKey(clientSecret), clientSecret.slice(0, 12)],
    );
    await pool.query(
      `INSERT INTO agent_api_keys (key_id, name, key_hash, key_prefix, status)
       VALUES ($1, 'zz-workbench-key', $2, $3, 'active')`,
      [randomUUID(), hashKey(agentSecret), agentSecret.slice(0, 12)],
    );
    await pool.query(
      `INSERT INTO product_intake_applications
         (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'approved', $3::jsonb)`,
      [intakeId, tenantId, JSON.stringify({ product_name: 'ZZ Workbench Product' })],
    );
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, profile_snapshot)
       VALUES ($1, $2, $3, '{}'::jsonb)`,
      [productSpaceId, tenantId, intakeId],
    );
    await pool.query(
      `INSERT INTO pws_snapshots
         (pws_id, tenant_id, product_space_id, version, status, is_active,
          fingerprint, snapshot, readiness, created_at)
       VALUES ($1, $2, $3, 'v1.0', 'frozen', true, 'fp-w', '{}'::jsonb, '{}'::jsonb,
               '2026-12-22T09:00:00Z')`,
      [pwsId, tenantId, productSpaceId],
    );
    await pool.query(
      `INSERT INTO field_pools
         (pool_id, tenant_id, product_space_id, gate, compliant, violations,
          target_atom_min, target_atom_max)
       VALUES ($1, $2, $3, 'approved', true, '[]'::jsonb, 3, 10)`,
      [poolId, tenantId, productSpaceId],
    );
    for (const [dimensionId, status, sortOrder, fieldName] of [
      [backupDimId, 'backup', 2, 'backup_field'],
      [selectedDimId, 'selected', 1, 'selected_field'],
    ] as const) {
      await pool.query(
        `INSERT INTO fp_dimensions
           (dimension_id, pool_id, role, source_route, source_ref, field_name,
            definition, confidence, needs_detail, dup, status, sort_order)
         VALUES ($1, $2, 'core', 'profile', 'ref', $3, 'def', 0.9, false, false, $4, $5)`,
        [dimensionId, poolId, fieldName, status, sortOrder],
      );
    }
    await pool.query(
      `INSERT INTO atom_batches
         (batch_id, tenant_id, product_space_id, pool_id, batch_size, source, sensitive_snapshot)
       VALUES ($1, $2, $3, $4, 2, 'manual', false)`,
      [batchId, tenantId, productSpaceId, poolId],
    );
    for (const [candidateId, affinity, clusterId] of [
      [candidateA, 0.7, `zz-cluster-${suffix}`],
      [candidateB, 0.9, `zz-cluster-${suffix}`],
    ] as const) {
      await pool.query(
        `INSERT INTO atom_candidates
           (candidate_id, tenant_id, batch_id, product_space_id, pool_id, content,
            normalized, risk_level, risk_source, matched_words, low_affinity, aliases,
            status, affinity, cluster_id, fact_type)
         VALUES ($1, $2, $7, $3, $4, $8::text, $8::varchar,
                 'low', 'none', '[]'::jsonb, false, '[]'::jsonb, 'pending_review', $5, $6, 'fact')`,
        [candidateId, tenantId, productSpaceId, poolId, affinity, clusterId, batchId, `atom ${candidateId}`],
      );
    }
    await pool.query(
      `INSERT INTO atom_conflicts (conflict_id, candidate_id, type, status)
       VALUES ($1, $2, 'contradiction', 'open')`,
      [conflictId, candidateB],
    );
    await pool.query(
      `INSERT INTO platform_adapter_candidates
         (candidate_id, pws_snapshot_id, platform, slot_type, coalesce_slot_id,
          source, reason, refs, missing, status, country, decision, created_at)
       VALUES ($1, $2, 'tiktok', 'feed', 'zz-coalesce', 'match', 'best fit',
               '[]'::jsonb, false, 'pending', 'US', 'use_slot', '2026-12-22T10:00:00Z')`,
      [adapterCandidateId, pwsId],
    );
    await pool.query(
      `INSERT INTO content_products
         (content_id, tenant_id, product_space_id, final_id, goal, platform, review_hits, status)
       VALUES ($1, $2, $3, $4, 'sales', 'tiktok', '[]'::jsonb, 'published')`,
      [effectContentId, tenantId, productSpaceId, `zz-final-${suffix}`],
    );
    for (const [recordId, status, contentId, metrics, capturedAt] of [
      [
        effectRecordId,
        'matched',
        effectContentId,
        JSON.stringify({ plays: 100, likes: 10, comments: 2, shares: 1, inquiries: 3, conversions: 1, read_rate: 0.25 }),
        '2026-12-22T10:00:00Z',
      ],
      [orphanRecordId, 'orphan', null, JSON.stringify({ plays: 50 }), '2026-12-22T11:00:00Z'],
    ] as const) {
      await pool.query(
        `INSERT INTO effect_records
           (record_id, source, external_content_id, matched_content_id, tenant_id,
            platform_post_id, captured_at, metrics, status)
         VALUES ($1, 'agent', $2, $3, $4, 'post-1', $5, $6::jsonb, $7)`,
        [recordId, recordId, contentId, tenantId, capturedAt, metrics, status],
      );
    }
    for (const [runId, confidence, candidateId, index, skillId, wfId, targetType, payload] of [
      [
        runBatchId,
        0.9,
        skillCandidateBatch,
        0,
        'SK-ATOM-EXPAND',
        'WF-03',
        'atom_batch',
        JSON.stringify({ items: [{ ai_risk: 'low' }, { ai_risk: 'high' }] }),
      ],
      [
        runPackageId,
        0.9,
        skillCandidatePackage,
        0,
        'SK-PACKAGE',
        'WF-07',
        'package_draft',
        JSON.stringify({ draft: { confidence: 0.8 } }),
      ],
    ] as const) {
      await pool.query(
        `INSERT INTO skill_runs
           (run_id, skill_id, wf_id, tenant_id, product_space_id, status, source, confidence)
         VALUES ($1, $2, $3, $4, $5, 'completed', 'api', $6)`,
        [runId, skillId, wfId, tenantId, productSpaceId, confidence],
      );
      await pool.query(
        `INSERT INTO skill_candidates
           (candidate_id, run_id, candidate_index, skill_id, wf_id, tenant_id,
            product_space_id, target_type, payload, state, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, 'pending_review', '2026-12-22T10:00:00Z')`,
        [candidateId, runId, index, skillId, wfId, tenantId, productSpaceId, targetType, payload],
      );
    }
    await pool.query(
      `INSERT INTO content_candidates
         (candidate_id, product_id, channel, content_type, body, evidence_refs,
          status, final_body, review_note, reviewed_by, reviewed_at, created_at)
       VALUES ($1, $2, 'tiktok', 'article', '{"text":"hello"}'::jsonb, '[{"ref":"1"}]'::jsonb,
               'approved', '{"text":"final"}'::jsonb, 'ok', 'rev',
               '2026-12-22T11:00:00Z', '2026-12-22T10:00:00Z')`,
      [legacyCandidateId, legacyProductId],
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.query('DELETE FROM content_candidates WHERE candidate_id = $1', [legacyCandidateId]);
    await pool.query('DELETE FROM skill_candidates WHERE candidate_id = ANY($1)', [[skillCandidateBatch, skillCandidatePackage]]);
    await pool.query('DELETE FROM skill_runs WHERE run_id = ANY($1)', [[runBatchId, runPackageId]]);
    await pool.query('DELETE FROM effect_records WHERE record_id = ANY($1)', [[effectRecordId, orphanRecordId]]);
    await pool.query('DELETE FROM content_products WHERE content_id = $1', [effectContentId]);
    await pool.query('DELETE FROM platform_adapter_candidates WHERE candidate_id = $1', [adapterCandidateId]);
    await pool.query('DELETE FROM atom_conflicts WHERE conflict_id = $1', [conflictId]);
    await pool.query('DELETE FROM atom_candidates WHERE candidate_id = ANY($1)', [[candidateA, candidateB]]);
    await pool.query('DELETE FROM atom_batches WHERE batch_id = $1', [batchId]);
    await pool.query('DELETE FROM fp_dimensions WHERE dimension_id = ANY($1)', [[selectedDimId, backupDimId]]);
    await pool.query('DELETE FROM field_pools WHERE pool_id = $1', [poolId]);
    await pool.query('DELETE FROM pws_snapshots WHERE pws_id = $1', [pwsId]);
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [productSpaceId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
    await pool.query('DELETE FROM client_access_tokens WHERE key_prefix = $1', [clientSecret.slice(0, 12)]);
    await pool.query('DELETE FROM agent_api_keys WHERE key_prefix = $1', [agentSecret.slice(0, 12)]);
    await pool.end();
  });

  it('returns current field pool dimensions in Python order and evaluates PWS readiness', async () => {
    const current = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/field-pools/current`,
    });
    expect(current.statusCode).toBe(200);
    expect(current.json()).toMatchObject({
      pool_id: poolId,
      product_space_id: productSpaceId,
      gate: 'approved',
      dimensions: [
        { dimension_id: backupDimId, status: 'backup', sort_order: 2 },
        { dimension_id: selectedDimId, status: 'selected', sort_order: 1 },
      ],
    });
    const missing = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/nope-${suffix}/field-pools/current`,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'product space not found' });

    const readiness = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/${productSpaceId}/pws/readiness`,
    });
    expect(readiness.statusCode).toBe(200);
    expect(readiness.json()).toEqual({
      checks: {
        approved_field_pool: true,
        enough_approved_atoms: false,
        active_pwc: false,
        no_unresolved_blocked_conflict: true,
        no_pending_gate_fields: true,
      },
      all_green: false,
      counts: {
        approved_atoms: 0,
        active_pwcs: 0,
        unresolved_blocked_conflicts: 0,
        pending_gate_fields: 0,
      },
      pool_id: poolId,
    });
    const missingReadiness = await app.inject({
      method: 'GET',
      url: `/api/product-spaces/nope-${suffix}/pws/readiness`,
    });
    expect(missingReadiness.statusCode).toBe(404);
  });

  it('serves platform adapter candidates, atom cluster members, compliance overview and effect analytics', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/platform-adapter/candidates?actor_id=x&roles=product_reviewer',
    });
    expect(forbidden.statusCode).toBe(403);
    const candidates = await app.inject({
      method: 'GET',
      url: `/api/admin/platform-adapter/candidates?${opsQuery}&status=pending`,
    });
    expect(candidates.statusCode).toBe(200);
    expect(candidates.json()).toEqual([
      expect.objectContaining({
        candidate_id: adapterCandidateId,
        slot_id: null,
        status: 'pending',
        created_at: '2026-12-22T10:00:00.000Z',
      }),
    ]);

    const cluster = await app.inject({
      method: 'GET',
      url: `/api/atom-clusters/zz-cluster-${suffix}/members`,
    });
    expect(cluster.statusCode).toBe(200);
    expect(cluster.json()).toMatchObject({
      cluster_id: `zz-cluster-${suffix}`,
      recommended_keeper_id: candidateB,
    });
    const members = (cluster.json() as { members: Array<Record<string, unknown>> }).members;
    expect(new Set(members.map((row) => row.candidate_id))).toEqual(new Set([candidateA, candidateB]));
    expect(members.find((row) => row.candidate_id === candidateB)!.conflicts).toEqual([
      {
        conflict_id: conflictId,
        candidate_id: candidateB,
        type: 'contradiction',
        status: 'open',
        resolved_at: null,
      },
    ]);

    const overviewMissing = await app.inject({ method: 'GET', url: '/api/compliance/overview' });
    expect(overviewMissing.statusCode).toBe(422);
    const overview = await app.inject({
      method: 'GET',
      url: `/api/compliance/overview?tenant_id=${tenantId}`,
    });
    expect(overview.statusCode).toBe(200);
    expect(overview.json()).toEqual({
      items: [
        {
          pws_id: pwsId,
          product_space_id: productSpaceId,
          intake_id: intakeId,
          product_name: 'ZZ Workbench Product',
          version: 'v1.0',
          ccr: null,
          law_review: null,
        },
      ],
    });
    const unknownTenant = await app.inject({
      method: 'GET',
      url: `/api/compliance/overview?tenant_id=nope-${suffix}`,
    });
    expect(unknownTenant.json()).toEqual({ items: [] });

    const noToken = await app.inject({
      method: 'GET',
      url: `/api/effects/analytics?tenant_id=${tenantId}`,
    });
    expect(noToken.statusCode).toBe(401);
    const analytics = await app.inject({
      method: 'GET',
      url: `/api/effects/analytics?tenant_id=${tenantId}&date_from=2026-12-01&date_to=2026-12-31`,
      headers: clientHeaders,
    });
    expect(analytics.statusCode).toBe(200);
    expect(analytics.json()).toMatchObject({
      tenant_id: tenantId,
      records_total: 1,
      contents_covered: 1,
      metrics_totals: { plays: 100, likes: 10, comments: 2, shares: 1, inquiries: 3, conversions: 1 },
      read_rate_avg: 0.25,
      read_rate_samples: 1,
      truncated: false,
      scan_limit: 10000,
      by_content: [
        {
          content_id: effectContentId,
          records: 1,
          metrics: { plays: 100, likes: 10, comments: 2, shares: 1, inquiries: 3, conversions: 1 },
        },
      ],
    });
    const badRange = await app.inject({
      method: 'GET',
      url: `/api/effects/analytics?tenant_id=${tenantId}&date_from=2026-12-31&date_to=2026-12-01`,
      headers: clientHeaders,
    });
    expect(badRange.statusCode).toBe(422);
  });

  it('lists review workbench candidates with risk, confidence and needs_detail enrichment', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/review-workbench/candidates?actor_id=x&roles=dictionary_admin',
    });
    expect(forbidden.statusCode).toBe(403);
    const response = await app.inject({
      method: 'GET',
      url: `/api/review-workbench/candidates?actor_id=rev&roles=product_reviewer&limit=50&offset=0`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      total: number;
      batch_pass_confidence: number;
      candidates: Array<Record<string, unknown>>;
    };
    expect(body.batch_pass_confidence).toBe(0.85);
    const batch = body.candidates.find((row) => row.candidate_id === skillCandidateBatch);
    const pkg = body.candidates.find((row) => row.candidate_id === skillCandidatePackage);
    expect(batch).toMatchObject({
      risk_level: 'high',
      risk_rank: 2,
      risk_reason: 'atom_batch.max_ai_risk',
      needs_detail: false,
      confidence: 0.9,
      batch_eligible: false,
    });
    expect(pkg).toMatchObject({
      risk_level: 'low',
      risk_rank: 0,
      risk_reason: 'no_risk_signal',
      needs_detail: true,
      confidence: 0.9,
      batch_eligible: true,
    });
    const highOnly = await app.inject({
      method: 'GET',
      url: '/api/review-workbench/candidates?actor_id=rev&roles=platform_admin&risk_level=high&limit=50',
    });
    expect(highOnly.statusCode).toBe(200);
    const highBody = highOnly.json() as { candidates: Array<Record<string, unknown>> };
    expect(highBody.candidates.map((row) => row.candidate_id)).toContain(skillCandidateBatch);
    expect(highBody.candidates.map((row) => row.candidate_id)).not.toContain(skillCandidatePackage);
    const invalid = await app.inject({
      method: 'GET',
      url: '/api/review-workbench/candidates?actor_id=rev&roles=operations&state=bogus',
    });
    expect(invalid.statusCode).toBe(422);
  });

  it('serves v1 content candidates behind an active agent key', async () => {
    const noKey = await app.inject({ method: 'GET', url: `/api/v1/content?product_id=${legacyProductId}` });
    expect(noKey.statusCode).toBe(401);
    expect(noKey.json()).toEqual({ detail: 'invalid or revoked agent API key' });
    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/content?product_id=${legacyProductId}&status=approved&channel=tiktok`,
      headers: agentHeaders,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({
      candidates: [
        {
          candidate_id: legacyCandidateId,
          product_id: legacyProductId,
          channel: 'tiktok',
          content_type: 'article',
          body: { text: 'hello' },
          evidence_refs: [{ ref: '1' }],
          status: 'approved',
          final_body: { text: 'final' },
          review_note: 'ok',
          reviewed_by: 'rev',
          reviewed_at: '2026-12-22T11:00:00.000Z',
          created_at: '2026-12-22T10:00:00.000Z',
        },
      ],
    });
    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/content/${legacyCandidateId}`,
      headers: agentHeaders,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ candidate_id: legacyCandidateId, status: 'approved' });
    const missing = await app.inject({
      method: 'GET',
      url: '/api/v1/content/nope',
      headers: agentHeaders,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'content candidate not found' });
  });
});