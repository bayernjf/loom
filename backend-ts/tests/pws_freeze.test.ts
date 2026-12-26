import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

interface GreenSpace {
  tenantId: string;
  intakeId: string;
  psId: string;
  poolId: string;
  atomIds: string[];
  pwcId: string;
  batchId: string;
  candidateId: string;
}

describe('PWS freeze and refreeze', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const ops = { id: 'ops-1', roles: ['operations'] };
  const reviewer = { id: 'rev-1', roles: ['product_reviewer'] };
  const spaces: GreenSpace[] = [];
  let app: FastifyInstance;

  async function createGreenSpace(): Promise<GreenSpace> {
    const tenantId = `zz-frz-${suffix}-${spaces.length}`;
    const intakeId = randomUUID();
    const psId = randomUUID();
    const poolId = randomUUID();
    const batchId = randomUUID();
    const candidateId = randomUUID();
    const pwcId = randomUUID();
    const atomIds = [randomUUID(), randomUUID(), randomUUID()];
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'submitted', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot)
       VALUES ($1, $2, $3, 'modeling', '{}'::jsonb)`,
      [psId, tenantId, intakeId],
    );
    await pool.query(
      `INSERT INTO field_pools (pool_id, tenant_id, product_space_id, gate, compliant, violations,
                                target_atom_min, target_atom_max)
       VALUES ($1, $2, $3, 'approved', TRUE, '[]'::jsonb, 1, 10)`,
      [poolId, tenantId, psId],
    );
    await pool.query(
      `INSERT INTO atom_batches (batch_id, tenant_id, product_space_id, pool_id, batch_size, source,
                                 sensitive_snapshot, submitted_by)
       VALUES ($1, $2, $3, $4, 3, 'manual', false, 'ops')`,
      [batchId, tenantId, psId, poolId],
    );
    await pool.query(
      `INSERT INTO atom_candidates
         (candidate_id, tenant_id, batch_id, product_space_id, pool_id, content, normalized,
          risk_level, risk_source, matched_words, low_affinity, aliases, status, evidence)
       VALUES ($1, $2, $3, $4, $5, 'atom', 'atom', 'low', 'ai', '[]'::jsonb, false, '[]'::jsonb,
               'approved', 'lab')`,
      [candidateId, tenantId, batchId, psId, poolId],
    );
    for (const atomId of atomIds) {
      await pool.query(
        `INSERT INTO product_atom_instances
           (atom_id, tenant_id, product_space_id, pool_id, candidate_id, content, normalized,
            aliases, risk_level, risk_source, status, reference_count, fid, fact_type)
         VALUES ($1, $2, $3, $4, $5, $6::text, $6::varchar, '[]'::jsonb, 'low', 'ai', 'approved', 1, $7, 'fact')`,
        [atomId, tenantId, psId, poolId, candidateId, `atom-${atomId.slice(0, 8)}`, `fid-${atomId.slice(0, 8)}`],
      );
    }
    await pool.query(
      `INSERT INTO condition_packages
         (pwc_id, tenant_id, product_space_id, goals, strategy_refs, structure_refs,
          expression_refs, compliance_result, score, score_detail, score_incomplete,
          source, is_backup, gate_status, status, usage_count, high_reuse, is_hot)
       VALUES ($1, $2, $3, '["sales"]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
               '{}'::jsonb, 0.8, '{}'::jsonb, false, 'funnel', false, 'approved', 'ready', 0, false, false)`,
      [pwcId, tenantId, psId],
    );
    for (const atomId of atomIds.slice(0, 2)) {
      await pool.query(
        `INSERT INTO pwc_combo_items (item_id, pwc_id, atom_id, dimension_id, fid)
         VALUES ($1, $2, $3, NULL, $4)`,
        [randomUUID(), pwcId, atomId, `fid-${atomId.slice(0, 8)}`],
      );
    }
    const space = { tenantId, intakeId, psId, poolId, atomIds, pwcId, batchId, candidateId };
    spaces.push(space);
    return space;
  }

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    for (const space of spaces) {
      const tenantId = space.tenantId;
      await pool.query(
        `DELETE FROM pws_snapshot_items
          WHERE pws_id IN (SELECT pws_id FROM pws_snapshots WHERE product_space_id = $1)`,
        [space.psId],
      );
      await pool.query('DELETE FROM pws_snapshots WHERE product_space_id = $1', [space.psId]);
      await pool.query('DELETE FROM pws_freeze_logs WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM fcw_freeze_logs WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM fcw_assembly_tasks WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM fcw_snapshots WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM final_content_whitelists WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM pwc_combo_items WHERE pwc_id = $1', [space.pwcId]);
      await pool.query('DELETE FROM condition_packages WHERE product_space_id = $1', [space.psId]);
      await pool.query('DELETE FROM product_atom_instances WHERE product_space_id = $1', [space.psId]);
      await pool.query('DELETE FROM atom_candidates WHERE product_space_id = $1', [space.psId]);
      await pool.query('DELETE FROM atom_batches WHERE product_space_id = $1', [space.psId]);
      await pool.query('DELETE FROM field_pools WHERE pool_id = $1', [space.poolId]);
      await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [space.psId]);
      await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [
        space.intakeId,
      ]);
    }
    await pool.end();
  });

  it('gates freeze by role and readiness, resolves the ready todo and persists v1 items', async () => {
    const space = await createGreenSpace();
    const reviewerAttempt = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${space.psId}/pws/freeze`,
      payload: { actor: reviewer },
    });
    expect(reviewerAttempt.statusCode).toBe(403);

    const missing = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${randomUUID()}/pws/freeze`,
      payload: { actor: ops },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'product space not found' });

    const evaluate = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${space.psId}/pws/evaluate`,
      payload: { actor: ops },
    });
    const todoId = (evaluate.json() as { todo_id: string }).todo_id;
    expect(todoId).toBeTruthy();

    const frozen = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${space.psId}/pws/freeze`,
      payload: { actor: ops },
    });
    expect(frozen.statusCode).toBe(200);
    const body = frozen.json() as {
      pws: Record<string, unknown>;
      dup_hints: unknown[];
      dispositions: unknown;
    };
    expect(body.pws).toMatchObject({
      version: 'v1.0',
      status: 'frozen',
      is_active: true,
      refreeze_tier: null,
      reason_code: null,
      created_by: 'ops-1',
    });
    expect((body.pws.items as Array<{ kind: string }>)).toHaveLength(4);
    expect(new Set((body.pws.items as Array<{ ref_id: string }>).map((i) => i.ref_id))).toEqual(
      new Set([...space.atomIds, space.pwcId]),
    );
    expect(body.dispositions).toBeNull();
    expect(body.dup_hints).toEqual([]);

    const todo = await pool.query<{ status: string; resolution: string }>(
      'SELECT status, resolution FROM ops_todos WHERE todo_id = $1',
      [todoId],
    );
    expect(todo.rows[0]).toEqual({ status: 'resolved', resolution: 'frozen' });
    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE tenant_id = $1 ORDER BY created_at`,
      [space.tenantId],
    );
    expect(audits.rows.map((row) => row.action)).toContain('pws.freeze');
    const logs = await pool.query<{ event: string }>(
      'SELECT event FROM pws_freeze_logs WHERE tenant_id = $1',
      [space.tenantId],
    );
    expect(logs.rows).toEqual([{ event: 'freeze' }]);
  });

  it('rejects non-green freeze with readiness checks detail', async () => {
    const tenantId = `zz-frz-red-${suffix}`;
    const intakeId = randomUUID();
    const psId = randomUUID();
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'submitted', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot)
       VALUES ($1, $2, $3, 'modeling', '{}'::jsonb)`,
      [psId, tenantId, intakeId],
    );
    const response = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${psId}/pws/freeze`,
      payload: { actor: ops },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      detail: { message: 'pwsReadiness not green', approved_field_pool: false },
    });
    await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [psId]);
    await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [intakeId]);
  });

  it('handles refreeze reason tiers, supersede chain and duplicate hints', async () => {
    const space = await createGreenSpace();
    const other = await createGreenSpace();
    const first = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${space.psId}/pws/freeze`,
      payload: { actor: ops },
    });
    expect(first.statusCode).toBe(200);
    const v1 = (first.json() as { pws: { pws_id: string } }).pws;

    const noReason = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${space.psId}/pws/freeze`,
      payload: { actor: ops },
    });
    expect(noReason.statusCode).toBe(422);
    const noneTier = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${space.psId}/pws/freeze`,
      payload: { actor: ops, reason_code: 'unrelated_change' },
    });
    expect(noneTier.statusCode).toBe(409);
    const badReason = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${space.psId}/pws/freeze`,
      payload: { actor: ops, reason_code: 'nope' },
    });
    expect(badReason.statusCode).toBe(422);

    // Make the other space look lexicographically later but same fingerprint for dup hint check.
    const expectedFp = createHash('sha256')
      .update(
        `${[...space.atomIds].sort().join(',')}|${[space.pwcId].sort().join(',')}`,
        'utf8',
      )
      .digest('hex');
    await pool.query(
      `UPDATE pws_snapshots SET fingerprint = $2 WHERE pws_id = $1`,
      [v1.pws_id, expectedFp],
    );

    const v2 = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${space.psId}/pws/freeze`,
      payload: { actor: ops, reason_code: 'asset_increment' },
    });
    expect(v2.statusCode).toBe(200);
    const v2Body = v2.json() as {
      pws: { pws_id: string; version: string; refreeze_tier: string };
      dispositions: Record<string, unknown>;
      dup_hints: unknown[];
    };
    expect(v2Body.pws).toMatchObject({ version: 'v2.0', refreeze_tier: 'suggested' });
    expect(v2Body.dispositions).toMatchObject({
      superseded_version: 'v1.0',
      draft_fcws_voided: [],
      unpublished_pending_recheck: false,
      published_marked_outdated: 0,
    });

    const old = await app.inject({ method: 'GET', url: `/api/pws/${v1.pws_id}` });
    expect(old.json()).toMatchObject({
      status: 'superseded',
      is_active: false,
      superseded_by: v2Body.pws.pws_id,
    });
    expect((old.json() as { items: unknown[] }).items).toHaveLength(4);

    // Same fingerprint on a second space should produce a hint, never a reject.
    const otherFreeze = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${other.psId}/pws/freeze`,
      payload: { actor: ops },
    });
    expect(otherFreeze.statusCode).toBe(200);
    expect(Array.isArray((otherFreeze.json() as { dup_hints: unknown[] }).dup_hints)).toBe(true);

    const forcedReason = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${space.psId}/pws/freeze`,
      payload: { actor: ops, reason_code: 'wordlist_hit' },
    });
    expect(forcedReason.statusCode).toBe(200);
    expect(forcedReason.json()).toMatchObject({
      pws: { version: 'v3.0', refreeze_tier: 'forced' },
      dispositions: { unpublished_pending_recheck: true },
    });
  });

  it('applies Q30 dispositions to draft, published and unpublished FCW rows', async () => {
    const space = await createGreenSpace();
    const frozen = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${space.psId}/pws/freeze`,
      payload: { actor: ops },
    });
    const v1 = (frozen.json() as { pws: { pws_id: string } }).pws;
    const draftFinal = randomUUID();
    const publishedFinal = randomUUID();
    const pendingFinal = randomUUID();
    for (const [finalId, publishStatus] of [
      [draftFinal, 'draft'],
      [publishedFinal, 'published'],
      [pendingFinal, 'generated'],
    ] as const) {
      const dummy = randomUUID();
      await pool.query(
        `INSERT INTO final_content_whitelists
           (final_id, tenant_id, product_space_id, pws_id, pwc_id, pcp_id, csp_package_id,
            cstp_package_id, cep_package_id, platform, slot_id, goal, score_detail,
            guards, guards_passed, publish_status, issued_by)
         VALUES ($1, $2, $3, $4, $5, $6, $6, $6, $6, 'xiaohongshu', $7, 'reach',
                 '{}'::jsonb, '{}'::jsonb, TRUE, $8, 'ops')`,
        [
          finalId,
          space.tenantId,
          space.psId,
          v1.pws_id,
          space.pwcId,
          dummy,
          randomUUID(),
          publishStatus,
        ],
      );
    }
    const draftSnapshot = randomUUID();
    await pool.query(
      `INSERT INTO fcw_snapshots
         (snapshot_id, final_id, tenant_id, product_space_id, version, status, is_active,
          platform, slot_id, goal, snapshot)
       VALUES ($1, $2, $3, $4, '1.0', 'frozen', TRUE, 'xiaohongshu', $5, 'reach', '{}'::jsonb)`,
      [draftSnapshot, draftFinal, space.tenantId, space.psId, randomUUID()],
    );

    const refreeze = await app.inject({
      method: 'POST',
      url: `/api/product-spaces/${space.psId}/pws/freeze`,
      payload: { actor: ops, reason_code: 'product_fact_change' },
    });
    expect(refreeze.statusCode).toBe(200);
    expect((refreeze.json() as { dispositions: Record<string, unknown> }).dispositions).toMatchObject({
      draft_fcws_voided: [draftFinal],
      published_marked_outdated: 1,
      unpublished_pending_recheck: true,
    });
    const snap = await pool.query<{ status: string; is_active: boolean }>(
      'SELECT status, is_active FROM fcw_snapshots WHERE snapshot_id = $1',
      [draftSnapshot],
    );
    expect(snap.rows[0]).toEqual({ status: 'revoked', is_active: false });
    const tasks = await pool.query<{ status: string; platform: string }>(
      'SELECT status, platform FROM fcw_assembly_tasks WHERE tenant_id = $1',
      [space.tenantId],
    );
    expect(tasks.rows).toEqual([{ status: 'queued', platform: 'xiaohongshu' }]);
    const todos = await pool.query<{ todo_type: string; entity_id: string }>(
      `SELECT todo_type, entity_id FROM ops_todos WHERE tenant_id = $1 ORDER BY todo_type`,
      [space.tenantId],
    );
    expect(todos.rows).toEqual(
      expect.arrayContaining([
        { todo_type: 'q30_fcw_outdated_notify', entity_id: publishedFinal },
        { todo_type: 'q30_pws_recheck', entity_id: pendingFinal },
      ]),
    );
  });
});
