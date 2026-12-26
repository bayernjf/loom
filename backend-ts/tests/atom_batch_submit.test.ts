import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

interface SpaceSeed {
  tenantId: string;
  intakeId: string;
  psId: string;
  poolId: string;
  dimA: string;
  dimB: string;
  dimBackup: string;
}

describe('atom batch submit route', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const suffix = randomBytes(4).toString('hex');
  const spaces: SpaceSeed[] = [];
  const wordIds: string[] = [];
  let app: FastifyInstance;

  async function seedSpace(options: {
    gate?: string;
    targetMax?: number;
  } = {}): Promise<SpaceSeed> {
    const tenantId = `zz-atom-${suffix}-${spaces.length}`;
    const intakeId = randomUUID();
    const psId = randomUUID();
    const poolId = randomUUID();
    const dimA = randomUUID();
    const dimB = randomUUID();
    const dimBackup = randomUUID();
    spaces.push({ tenantId, intakeId, psId, poolId, dimA, dimB, dimBackup });
    await pool.query(
      `INSERT INTO product_intake_applications (intake_id, tenant_id, status, profile)
       VALUES ($1, $2, 'submitted', '{}'::jsonb)`,
      [intakeId, tenantId],
    );
    await pool.query(
      `INSERT INTO product_spaces
         (product_space_id, tenant_id, intake_id, lifecycle, profile_snapshot, industry_tag)
       VALUES ($1, $2, $3, 'modeling', '{}'::jsonb, $4)`,
      [psId, tenantId, intakeId, `zz_atom_ind_${suffix}`],
    );
    await pool.query(
      `INSERT INTO field_pools
         (pool_id, tenant_id, product_space_id, gate, compliant, violations,
          target_atom_min, target_atom_max, submitted_by)
       VALUES ($1, $2, $3, $4, TRUE, '[]'::jsonb, 1, $5, 'ops')`,
      [poolId, tenantId, psId, options.gate ?? 'approved', options.targetMax ?? 30],
    );
    for (const [dimensionId, status] of [
      [dimA, 'selected'],
      [dimB, 'selected'],
      [dimBackup, 'backup'],
    ] as const) {
      await pool.query(
        `INSERT INTO fp_dimensions
           (dimension_id, pool_id, role, source_route, source_ref, field_name, fid,
            confidence, needs_detail, dup, status, sort_order)
         VALUES ($1, $2, 'product_attribute', 'user_input', 'ref', $3, $4, 0.9, false, false, $5, 0)`,
        [dimensionId, poolId, `dim-${dimensionId.slice(0, 8)}`, `fid-${dimensionId.slice(0, 8)}`, status],
      );
    }
    return spaces[spaces.length - 1]!;
  }

  async function submit(psId: string, payload: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: `/api/product-spaces/${psId}/atom-batches`,
      payload: { actor: { id: 'ops-1', roles: ['operations'] }, ...payload },
    });
  }

  beforeAll(async () => {
    app = buildApp({ pool, staffAuthEnabled: false });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    for (const space of spaces) {
      await pool.query('DELETE FROM audit_logs WHERE tenant_id = $1', [space.tenantId]);
      await pool.query('DELETE FROM ops_todos WHERE tenant_id = $1', [space.tenantId]);
      await pool.query(
        `DELETE FROM atom_conflicts
          WHERE candidate_id IN (SELECT candidate_id FROM atom_candidates WHERE product_space_id = $1)`,
        [space.psId],
      );
      await pool.query('DELETE FROM atom_candidates WHERE product_space_id = $1', [space.psId]);
      await pool.query('DELETE FROM atom_batches WHERE product_space_id = $1', [space.psId]);
      await pool.query('DELETE FROM fp_dimensions WHERE pool_id = $1', [space.poolId]);
      await pool.query('DELETE FROM field_pools WHERE pool_id = $1', [space.poolId]);
      await pool.query('DELETE FROM product_spaces WHERE product_space_id = $1', [space.psId]);
      await pool.query('DELETE FROM product_intake_applications WHERE intake_id = $1', [
        space.intakeId,
      ]);
    }
    if (wordIds.length) {
      await pool.query('DELETE FROM compliance_wordlist WHERE entry_id = ANY($1)', [wordIds]);
    }
    await pool.end();
  });

  it('validates ownership, batch size, facts and creates candidates with conflicts and todos', async () => {
    const missing = await submit(randomUUID(), {
      items: [{ content: 'x', dimension_id: randomUUID() }],
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'product space not found' });

    const noPool = await pool.query(
      `SELECT product_space_id FROM product_spaces WHERE product_space_id = ANY($1)`,
      [spaces.map((space) => space.psId)],
    );
    void noPool;
    const pendingSpace = await seedSpace({ gate: 'pending_gate' });
    const notApproved = await submit(pendingSpace.psId, {
      items: [{ content: `x-${suffix}`, dimension_id: pendingSpace.dimA }],
    });
    expect(notApproved.statusCode).toBe(409);
    expect(notApproved.json()).toEqual({
      detail: 'atoms expand only under an approved FieldPool',
    });

    const space = await seedSpace();
    const wrongDim = await submit(space.psId, {
      items: [{ content: `wrong-dim-${suffix}`, dimension_id: space.dimBackup }],
    });
    expect(wrongDim.statusCode).toBe(422);
    expect(wrongDim.json()).toEqual({
      detail: `dimension ${space.dimBackup} is not a selected dimension of the pool`,
    });

    const dup = await submit(space.psId, {
      items: [
        { content: `dup ${suffix}`, dimension_id: space.dimA },
        { content: ` DUP ${suffix} `, dimension_id: space.dimB },
      ],
    });
    expect(dup.statusCode).toBe(422);
    expect(dup.json()).toEqual({ detail: `duplicate atom content within batch:  DUP ${suffix} ` });

    const tooMany = await submit(space.psId, {
      items: [
        { content: `many1-${suffix}`, dimension_id: space.dimA },
        { content: `many2-${suffix}`, dimension_id: space.dimB },
      ],
      batch_size: 1,
    });
    expect(tooMany.statusCode).toBe(422);
    expect(tooMany.json()).toEqual({
      detail: 'batch has 2 items, exceeding batch size 1 (Q14)',
    });

    const targetSpace = await seedSpace({ targetMax: 0 });
    const reached = await submit(targetSpace.psId, {
      items: [{ content: `target-${suffix}`, dimension_id: targetSpace.dimA }],
    });
    expect(reached.statusCode).toBe(409);
    expect(reached.json()).toEqual({
      detail: 'approved atoms 0 reached target 0 (Q15)',
    });

    const factSpace = await seedSpace();
    const factContent = `fact-${suffix}`;
    const existingCandidate = randomUUID();
    const existingBatch = randomUUID();
    await pool.query(
      `INSERT INTO atom_batches
         (batch_id, tenant_id, product_space_id, pool_id, batch_size, source,
          sensitive_snapshot, submitted_by)
       VALUES ($1, $2, $3, $4, 1, 'manual', false, 'ops')`,
      [existingBatch, factSpace.tenantId, factSpace.psId, factSpace.poolId],
    );
    await pool.query(
      `INSERT INTO atom_candidates
         (candidate_id, tenant_id, batch_id, product_space_id, pool_id, content, normalized,
          fact_type, risk_level, risk_source, matched_words, low_affinity, aliases, status)
       VALUES ($1, $2, $3, $4, $5, $6::text, $6::varchar, 'capacity', 'low', 'ai', '[]'::jsonb, false,
               '[]'::jsonb, 'pending_review')`,
      [
        existingCandidate,
        factSpace.tenantId,
        existingBatch,
        factSpace.psId,
        factSpace.poolId,
        factContent,
      ],
    );
    const factConflict = await submit(factSpace.psId, {
      items: [{ content: factContent, dimension_id: factSpace.dimA, fact_type: 'capacity' }],
    });
    expect(factConflict.statusCode).toBe(409);
    expect(factConflict.json()).toEqual({
      detail: `product-fact atom value already exists: ${factContent} (capacity)`,
    });

    const main = await seedSpace();
    const banWord = `zzban${suffix}`;
    const entryId = randomUUID();
    wordIds.push(entryId);
    await pool.query(
      `INSERT INTO compliance_wordlist
         (entry_id, word, level, action, country, layer, status, activated_at)
       VALUES ($1, $2, 'critical', 'ban', NULL, 'base', 'active', now())`,
      [entryId, banWord],
    );
    const response = await submit(main.psId, {
      items: [
        {
          content: `ok-${suffix}`,
          dimension_id: main.dimA,
          evidence: '客服语料',
          affinity: 0.8,
        },
        { content: `need-evidence-${suffix}`, dimension_id: main.dimB, ai_risk: 'high' },
        { content: `banned ${banWord} ${suffix}`, dimension_id: main.dimA },
        { content: `low-aff-${suffix}`, dimension_id: main.dimB, affinity: 0.2, evidence: 'x' },
      ],
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      batch_id: string;
      batch_size: number;
      source: string;
      candidates: Array<{
        candidate_id: string;
        content: string;
        risk_level: string;
        risk_source: string;
        matched_words: unknown;
        low_affinity: boolean;
        status: string;
        evidence_due_at: string | null;
        conflicts: Array<{ type: string; status: string }>;
      }>;
    };
    expect(body.batch_size).toBe(50);
    expect(body.source).toBe('ai');
    expect(body.candidates).toHaveLength(4);
    const byContent = new Map(body.candidates.map((cand) => [cand.content, cand]));
    const ok = byContent.get(`ok-${suffix}`)!;
    expect(ok).toMatchObject({
      status: 'pending_review',
      risk_level: 'low',
      risk_source: 'ai',
      evidence_due_at: null,
      low_affinity: false,
    });
    expect(ok.conflicts).toEqual([]);
    const need = byContent.get(`need-evidence-${suffix}`)!;
    expect(need).toMatchObject({
      status: 'pending_evidence',
      risk_level: 'high',
      risk_source: 'ai',
    });
    expect(need.evidence_due_at).not.toBeNull();
    expect(need.conflicts.map((conflict) => [conflict.type, conflict.status])).toEqual([
      ['high_risk_single_review', 'pending_gate'],
      ['evidence_required', 'blocked'],
    ]);
    const banned = byContent.get(`banned ${banWord} ${suffix}`)!;
    expect(banned).toMatchObject({
      status: 'pending_evidence',
      risk_level: 'critical',
      risk_source: 'wordlist',
    });
    expect(banned.matched_words).toEqual([{ word: banWord, level: 'critical', action: 'ban' }]);
    expect(banned.conflicts.map((conflict) => [conflict.type, conflict.status])).toEqual([
      ['disabled_expression', 'blocked'],
    ]);
    expect(byContent.get(`low-aff-${suffix}`)!.low_affinity).toBe(true);

    const todos = await pool.query(
      `SELECT todo_type, assignee_role FROM ops_todos WHERE tenant_id = $1`,
      [main.tenantId],
    );
    expect(todos.rows).toHaveLength(2);
    expect(todos.rows.every((todo) => todo.todo_type === 'evidence')).toBe(true);
    const audit = await pool.query(
      `SELECT 1 FROM audit_logs WHERE action = 'atom.batch_submit' AND tenant_id = $1`,
      [main.tenantId],
    );
    expect(audit.rowCount).toBe(1);
  });
});
