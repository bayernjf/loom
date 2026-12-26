import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import { fcwView, getAssemblyTask } from './fcw_read.js';

type Actor = { id: string; roles: string[] };

interface ManualInput {
  product_space_id: string;
  pws_id?: string | null | undefined;
  platform: string;
  slot_id: string;
  goal: string;
  country?: string | null | undefined;
}

interface TaskInput {
  product_space_id: string;
  pws_id?: string | null | undefined;
  platform: string;
  goal: string;
  country?: string | null | undefined;
  count: number;
  slot_ids?: string[] | null | undefined;
}

interface PwsRow {
  pws_id: string;
  tenant_id: string;
  product_space_id: string;
  status: string;
  is_active: boolean;
}

interface SlotRow {
  slot_id: string;
  platform: string;
  status: string;
  traffic: number;
  safe: number;
  conv: number;
  load: number;
}

interface PackageRow {
  package_id: string;
  kind: string;
  tenant_id: string;
  product_space_id: string;
  status: string;
  gate: string;
  conf: number | null;
  usage_count: number;
}

interface GuardResult {
  code: string;
  passed: boolean;
  detail: Record<string, unknown>;
}

interface Prepared {
  pws: PwsRow;
  slot: SlotRow;
  pcp: { pcp_id: string; tenant_id: string; product_space_id: string; status: string };
  csp: PackageRow;
  cstp: PackageRow;
  cep: PackageRow;
  pwc: { ref_id: string; score: number | null };
  gate: {
    latest_report_id: string | null;
    report_status: string | null;
    block_required: boolean;
    cleaning_passed: boolean;
    law_review_required: boolean;
    law_review_status: string | null;
    law_review_passed: boolean;
  };
  guards: GuardResult[];
  guardsPassed: boolean;
  score: number | null;
  scoreDetail: Record<string, unknown>;
  scoreIncomplete: boolean;
}

async function knob(client: PoolClient, key: string, fallback: number): Promise<number> {
  const result = await client.query<{ value: unknown }>('SELECT value FROM config_items WHERE key = $1', [key]);
  if (result.rows.length === 0) return fallback;
  const value = Number(result.rows[0]!.value);
  return Number.isFinite(value) ? value : fallback;
}

async function resolvePws(client: PoolClient, productSpaceId: string, pwsId: string | null | undefined): Promise<PwsRow> {
  const result = pwsId
    ? await client.query<PwsRow>(
      'SELECT pws_id, tenant_id, product_space_id, status, is_active FROM pws_snapshots WHERE pws_id = $1',
      [pwsId],
    )
    : await client.query<PwsRow>(
      `SELECT pws_id, tenant_id, product_space_id, status, is_active FROM pws_snapshots
        WHERE product_space_id = $1 AND is_active = true LIMIT 1`,
      [productSpaceId],
    );
  const pws = result.rows[0];
  if (!pws || (pwsId && pws.product_space_id !== productSpaceId)) {
    throw new AppError(404, pwsId ? String(pwsId) : `active pws for ${productSpaceId}`);
  }
  return pws;
}

async function resolveSlot(client: PoolClient, slotId: string, platform: string): Promise<SlotRow> {
  const result = await client.query<SlotRow>(
    `SELECT slot_id, platform, status, traffic, safe, conv, load
       FROM publish_slots WHERE slot_id = $1`,
    [slotId],
  );
  const slot = result.rows[0];
  if (!slot || slot.status !== 'active') throw new AppError(404, slotId);
  if (slot.platform !== platform) {
    throw new AppError(422, `slot ${slotId} platform ${slot.platform} != ${platform}`);
  }
  return slot;
}

async function prepare(client: PoolClient, input: ManualInput): Promise<Prepared> {
  const goalResult = await client.query<{ status: string }>('SELECT status FROM content_goals WHERE code = $1', [input.goal]);
  const goalRow = goalResult.rows[0];
  if (!goalRow || goalRow.status !== 'active') {
    throw new AppError(404, `unknown or inactive goal: ${input.goal}`);
  }
  const pws = await resolvePws(client, input.product_space_id, input.pws_id ?? null);
  const slot = await resolveSlot(client, input.slot_id, input.platform);

  const pcpResult = await client.query<{ pcp_id: string; tenant_id: string; product_space_id: string; status: string }>(
    `SELECT pcp_id, tenant_id, product_space_id, status FROM pcp_weight_tables
      WHERE product_space_id = $1 AND tenant_id = $2 AND platform = $3 AND status = 'active' LIMIT 1`,
    [input.product_space_id, pws.tenant_id, input.platform],
  );
  const pcp = pcpResult.rows[0];
  if (!pcp) throw new AppError(409, `materials missing: active PCP for ${input.product_space_id}/${input.platform}`);

  const packageResult = await client.query<PackageRow>(
    `SELECT package_id, kind, tenant_id, product_space_id, status, gate, conf, usage_count
       FROM packages
      WHERE product_space_id = $1 AND tenant_id = $2 AND platform = $3 AND goal = $4 AND status = 'active'`,
    [input.product_space_id, pws.tenant_id, input.platform, input.goal],
  );
  const byKind: Record<string, PackageRow> = {};
  for (const row of packageResult.rows) if (!(row.kind in byKind)) byKind[row.kind] = row;
  const missing = ['csp', 'cstp', 'cep'].filter((kind) => !byKind[kind]);
  if (missing.length) throw new AppError(409, `materials missing: active packages missing: ${missing.join(',')}`);
  const csp = byKind.csp!;
  const cstp = byKind.cstp!;
  const cep = byKind.cep!;

  const itemsResult = await client.query<{ ref_id: string; payload: Record<string, unknown> }>(
    `SELECT ref_id, payload FROM pws_snapshot_items WHERE pws_id = $1 AND kind = 'pwc'`,
    [pws.pws_id],
  );
  const pwcCandidates = itemsResult.rows
    .filter((row) => Array.isArray(row.payload?.goals) && (row.payload.goals as unknown[]).includes(input.goal))
    .sort((a, b) => {
      const aScore = typeof a.payload?.score === 'number' ? a.payload.score : null;
      const bScore = typeof b.payload?.score === 'number' ? b.payload.score : null;
      if ((aScore === null) !== (bScore === null)) return aScore === null ? -1 : 1;
      return (aScore ?? 0) - (bScore ?? 0);
    });
  const pwcItem = pwcCandidates[pwcCandidates.length - 1];
  if (!pwcItem) throw new AppError(409, `materials missing: frozen PWC serving goal ${input.goal}`);
  const pwcScore = typeof pwcItem.payload?.score === 'number' ? pwcItem.payload.score : null;

  const country = input.country ?? null;
  const reportResult = await client.query<{ ccr_id: string; status: string; block_required: boolean }>(
    country === null
      ? `SELECT ccr_id, status, block_required FROM ccr_reports
          WHERE pws_id = $1 AND country IS NULL ORDER BY created_at DESC, ccr_id DESC LIMIT 1`
      : `SELECT ccr_id, status, block_required FROM ccr_reports
          WHERE pws_id = $1 AND country = $2 ORDER BY created_at DESC, ccr_id DESC LIMIT 1`,
    country === null ? [pws.pws_id] : [pws.pws_id, country],
  );
  const report = reportResult.rows[0] ?? null;
  const lawResult = await client.query<{ status: string }>('SELECT status FROM law_reviews WHERE pws_id = $1 LIMIT 1', [pws.pws_id]);
  const law = lawResult.rows[0] ?? null;
  const gate = {
    latest_report_id: report?.ccr_id ?? null,
    report_status: report?.status ?? null,
    block_required: report?.block_required ?? false,
    cleaning_passed: report !== null && (report.status === 'clean' || report.status === 'approved'),
    law_review_required: law !== null,
    law_review_status: law?.status ?? null,
    law_review_passed: law !== null && law.status === 'approved',
  };

  const guards: GuardResult[] = [
    { code: 'g1_pws_frozen', passed: pws.status === 'frozen', detail: { pws_status: pws.status, required: 'frozen' } },
    {
      code: 'g2_compliance_clear',
      passed: !gate.block_required && gate.cleaning_passed,
      detail: {
        latest_report_id: gate.latest_report_id,
        report_status: gate.report_status,
        block_required: gate.block_required,
        cleaning_passed: gate.cleaning_passed,
      },
    },
    {
      code: 'g3_packages_active',
      passed: pcp.status === 'active' && csp.status === 'active' && cstp.status === 'active' && cep.status === 'active'
        && csp.gate === 'approved' && cstp.gate === 'approved' && cep.gate === 'approved',
      detail: {
        pcp: { id: pcp.pcp_id, status: pcp.status },
        csp: { id: csp.package_id, status: csp.status, gate: csp.gate },
        cstp: { id: cstp.package_id, status: cstp.status, gate: cstp.gate },
        cep: { id: cep.package_id, status: cep.status, gate: cep.gate },
      },
    },
    {
      code: 'g4_product_space_consistent',
      passed: [pws.product_space_id, pcp.product_space_id, csp.product_space_id, cstp.product_space_id, cep.product_space_id]
        .every((value) => value === input.product_space_id),
      detail: {
        product_space_ids: {
          pws: pws.product_space_id, pcp: pcp.product_space_id, csp: csp.product_space_id,
          cstp: cstp.product_space_id, cep: cep.product_space_id,
        },
        request: input.product_space_id,
      },
    },
    {
      code: 'g5_tenant_consistent',
      passed: [pws.tenant_id, pcp.tenant_id, csp.tenant_id, cstp.tenant_id, cep.tenant_id]
        .every((value) => value === pws.tenant_id),
      detail: {
        tenant_ids: {
          pws: pws.tenant_id, pcp: pcp.tenant_id, csp: csp.tenant_id,
          cstp: cstp.tenant_id, cep: cep.tenant_id,
        },
      },
    },
    {
      code: 'g6_law_review',
      passed: !gate.law_review_required || gate.law_review_passed,
      detail: {
        law_review_required: gate.law_review_required,
        law_review_status: gate.law_review_status,
        law_review_passed: gate.law_review_passed,
      },
    },
    {
      code: 'g7_pws_active_version',
      passed: pws.is_active && pws.status === 'frozen',
      detail: { pws_is_active: pws.is_active, pws_status: pws.status },
    },
  ];

  const wPwc = await knob(client, 'fcw.w_pwc_skeleton', 0.4);
  const wFit = await knob(client, 'fcw.w_slot_fit', 0.3);
  const wConf = await knob(client, 'fcw.w_package_conf', 0.3);
  const fitRow = await client.query<{ weights: Record<string, number> }>('SELECT weights FROM goal_fit_weights WHERE goal = $1', [input.goal]);
  const fitWeights = fitRow.rows[0]?.weights;
  const slotFit = fitWeights
    ? slot.traffic * fitWeights.traffic! + slot.safe * fitWeights.safe! + slot.conv * fitWeights.conv! + slot.load * fitWeights.load!
    : null;
  const packageConfs = [csp.conf, cstp.conf, cep.conf];
  const confs = packageConfs.filter((value): value is number => value !== null);
  const missingScore: string[] = [];
  if (pwcScore === null) missingScore.push('pwc_score');
  if (slotFit === null) missingScore.push('slot_fit_score');
  if (!confs.length) missingScore.push('package_conf');
  if (confs.length !== packageConfs.length) missingScore.push('package_conf');
  const scoreDetail: Record<string, unknown> = {
    formula: 'pwc*0.4 + fit*0.3 + conf_avg*0.3',
    weights: { pwc: wPwc, fit: wFit, conf: wConf },
    raw: { pwc_score: pwcScore, slot_fit_score: slotFit, package_confs: packageConfs },
  };
  let score: number | null = null;
  let scoreIncomplete = true;
  if (missingScore.length) {
    scoreDetail.missing = missingScore;
  } else {
    const confAvg = confs.reduce((a, b) => a + b, 0) / confs.length;
    score = pwcScore! * 100 * wPwc + slotFit! * wFit + confAvg * 100 * wConf;
    scoreDetail.scaled = { pwc_x100: pwcScore! * 100, conf_avg_x100: confAvg * 100 };
    scoreDetail.score = score;
    scoreIncomplete = false;
  }

  return {
    pws, slot, pcp, csp, cstp, cep, pwc: { ref_id: pwcItem.ref_id, score: pwcScore }, gate, guards,
    guardsPassed: guards.every((guard) => guard.passed), score, scoreDetail, scoreIncomplete,
  };
}

function previewMaterials(prepared: Prepared, input: ManualInput) {
  return {
    pws_id: prepared.pws.pws_id,
    pwc_id: prepared.pwc.ref_id,
    pcp_id: prepared.pcp.pcp_id,
    csp_package_id: prepared.csp.package_id,
    cstp_package_id: prepared.cstp.package_id,
    cep_package_id: prepared.cep.package_id,
    ccr_report_id: prepared.gate.latest_report_id,
    platform: input.platform,
    slot_id: input.slot_id,
    goal: input.goal,
    country: input.country ?? null,
  };
}

export async function previewFcwAssembly(pool: Pool, input: ManualInput) {
  const client = await pool.connect();
  try {
    const prepared = await prepare(client, input);
    return {
      guards_passed: prepared.guardsPassed,
      guards: prepared.guards,
      score: prepared.score,
      score_detail: prepared.scoreDetail,
      score_incomplete: prepared.scoreIncomplete,
      materials: previewMaterials(prepared, input),
    };
  } finally {
    client.release();
  }
}

async function assembleOne(
  client: PoolClient,
  input: ManualInput,
  actor: Actor,
  via: CredentialVia,
  taskId: string | null = null,
): Promise<Record<string, unknown> | null> {
  const prepared = await prepare(client, input);
  if (!prepared.guardsPassed) {
    await appendAudit(client, {
      tenantId: prepared.pws.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: 'fcw.assembly_blocked',
      entityType: 'fcw_assembly',
      entityId: prepared.pws.pws_id,
      detail: {
        task_id: taskId,
        platform: input.platform,
        slot_id: input.slot_id,
        goal: input.goal,
        country: input.country ?? null,
        pwc_id: prepared.pwc.ref_id,
        guards: prepared.guards,
      },
    });
    return null;
  }
  const existing = await client.query<{ final_id: string }>(
    `SELECT final_id FROM final_content_whitelists
      WHERE pws_id = $1 AND pwc_id = $2 AND platform = $3 AND slot_id = $4
        AND country IS NOT DISTINCT FROM $5 LIMIT 1`,
    [prepared.pws.pws_id, prepared.pwc.ref_id, input.platform, input.slot_id, input.country ?? null],
  );
  if (existing.rows[0]) throw new AppError(409, `FCW already issued: ${existing.rows[0].final_id}`);

  const finalId = randomUUID();
  const materials = previewMaterials(prepared, input);
  const guardPayload = prepared.guards;
  const rowResult = await client.query<Record<string, unknown>>(
    `INSERT INTO final_content_whitelists
       (final_id, task_id, tenant_id, product_space_id, pws_id, pwc_id, pcp_id,
        csp_package_id, cstp_package_id, cep_package_id, ccr_report_id, law_review_id,
        platform, slot_id, goal, country, score, score_detail, score_incomplete,
        guards, guards_passed, publish_status, issued_by, published_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL,
             $12, $13, $14, $15, $16, $17::jsonb, $18,
             $19::jsonb, true, 'published', $20, now())
     RETURNING final_id, task_id, tenant_id, product_space_id, pws_id, pwc_id,
               pcp_id, csp_package_id, cstp_package_id, cep_package_id, ccr_report_id,
               law_review_id, platform, slot_id, goal, country, score, score_detail,
               score_incomplete, guards, guards_passed, publish_status, issued_by,
               created_at, published_at`,
    [
      finalId, taskId, prepared.pws.tenant_id, input.product_space_id, prepared.pws.pws_id,
      prepared.pwc.ref_id, prepared.pcp.pcp_id, prepared.csp.package_id, prepared.cstp.package_id,
      prepared.cep.package_id, prepared.gate.latest_report_id, input.platform, input.slot_id,
      input.goal, input.country ?? null, prepared.score, JSON.stringify(prepared.scoreDetail),
      prepared.scoreIncomplete, JSON.stringify({ guards: guardPayload }), actor.id,
    ],
  );
  await client.query(
    `INSERT INTO fcw_snapshots
       (snapshot_id, final_id, tenant_id, product_space_id, version, status, is_active,
        platform, slot_id, goal, country, snapshot, created_by)
     VALUES ($1, $2, $3, $4, 'v1', 'frozen', true, $5, $6, $7, $8, $9::jsonb, $10)`,
    [
      randomUUID(), finalId, prepared.pws.tenant_id, input.product_space_id, input.platform,
      input.slot_id, input.goal, input.country ?? null,
      JSON.stringify({
        materials: {
          ...materials,
          law_review_id: null,
        },
        score: prepared.score,
        score_detail: prepared.scoreDetail,
        score_incomplete: prepared.scoreIncomplete,
        guards: guardPayload,
      }),
      actor.id,
    ],
  );
  await client.query(
    `INSERT INTO fcw_freeze_logs
       (log_id, tenant_id, product_space_id, final_id, event, reason_code, detail, actor_id)
     VALUES ($1, $2, $3, $4, 'freeze', NULL, $5::jsonb, $6)`,
    [
      randomUUID(), prepared.pws.tenant_id, input.product_space_id, finalId,
      JSON.stringify({ version: 'v1', task_id: taskId, platform: input.platform, goal: input.goal, country: input.country ?? null }),
      actor.id,
    ],
  );
  await appendAudit(client, {
    tenantId: prepared.pws.tenant_id,
    actorId: actor.id,
    actorRoles: actor.roles,
    via,
    action: 'fcw.issued',
    entityType: 'final_content_whitelist',
    entityId: finalId,
    detail: {
      task_id: taskId,
      E1_owner: 'publishFCW',
      materials,
      score: prepared.score,
      guards: guardPayload,
    },
  });

  const threshold = await knob(client, 'package.reuse_threshold', 20);
  for (const pkg of [prepared.csp, prepared.cstp, prepared.cep]) {
    const before = pkg.usage_count;
    const next = before + 1;
    await client.query('UPDATE packages SET usage_count = $2 WHERE package_id = $1', [pkg.package_id, next]);
    if (before < threshold && threshold <= next) {
      await appendAudit(client, {
        tenantId: prepared.pws.tenant_id,
        actorId: actor.id,
        actorRoles: actor.roles,
        via,
        action: 'package.reuse_threshold_reached',
        entityType: 'package',
        entityId: pkg.package_id,
        detail: {
          kind: pkg.kind, platform: input.platform, goal: input.goal,
          final_id: finalId, usage_count: next, threshold,
        },
      });
    }
  }
  return fcwView(rowResult.rows[0] as unknown as Parameters<typeof fcwView>[0]);
}

export async function assembleFcw(
  pool: Pool,
  input: ManualInput,
  actor: Actor,
  via: CredentialVia,
) {
  const client = await pool.connect();
  let failedGuards = false;
  try {
    await client.query('BEGIN');
    const result = await assembleOne(client, input, actor, via);
    if (result === null) {
      failedGuards = true;
      await client.query('COMMIT');
    } else {
      await client.query('COMMIT');
      return result;
    }
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  if (failedGuards) {
    const prepared = await (async () => {
      const probe = await pool.connect();
      try { return await prepare(probe, input); } finally { probe.release(); }
    })();
    throw new AppError(409, {
      message: 'FCW guards failed; final_id not generated',
      guards: prepared.guards,
    });
  }
  throw new AppError(500, 'FCW assembly failed');
}

async function resolveTaskSlots(client: PoolClient, input: TaskInput): Promise<string[]> {
  if (input.slot_ids && input.slot_ids.length) {
    if (input.slot_ids.length !== input.count) {
      throw new AppError(422, 'slot_ids length must equal count');
    }
    const unique = [...new Set(input.slot_ids)];
    if (unique.length !== input.slot_ids.length) throw new AppError(422, 'duplicate slot_ids');
    for (const slotId of unique) await resolveSlot(client, slotId, input.platform);
    return unique;
  }
  const result = await client.query<{ slot_id: string }>(
    `SELECT slot_id FROM publish_slots WHERE platform = $1 AND status = 'active' LIMIT $2`,
    [input.platform, input.count],
  );
  return result.rows.map((row) => row.slot_id);
}

export async function createFcwAssemblyTask(
  pool: Pool,
  input: TaskInput,
  actor: Actor,
  via: CredentialVia,
) {
  const client = await pool.connect();
  let taskId: string | null = null;
  try {
    await client.query('BEGIN');
    const goalResult = await client.query<{ status: string }>('SELECT status FROM content_goals WHERE code = $1', [input.goal]);
    if (!goalResult.rows[0] || goalResult.rows[0].status !== 'active') {
      throw new AppError(404, `unknown or inactive goal: ${input.goal}`);
    }
    const pws = await resolvePws(client, input.product_space_id, input.pws_id ?? null);
    const slotIds = await resolveTaskSlots(client, input);
    taskId = randomUUID();
    await client.query(
      `INSERT INTO fcw_assembly_tasks
         (task_id, tenant_id, product_space_id, pws_id, platform, goal, country,
          requested_count, slot_ids, status, results, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, 'running', '{}'::jsonb, $10)`,
      [
        taskId, pws.tenant_id, input.product_space_id, pws.pws_id, input.platform,
        input.goal, input.country ?? null, input.count, JSON.stringify(slotIds), actor.id,
      ],
    );
    const issued: { slot_id: string; final_id: string }[] = [];
    const failures: { slot_id: string; detail: unknown }[] = [];
    for (const slotId of slotIds) {
      const savepoint = `sp_${randomUUID().replace(/-/g, '')}`;
      await client.query(`SAVEPOINT ${savepoint}`);
      try {
        const result = await assembleOne(client, { ...input, slot_id: slotId }, actor, via, taskId);
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        if (result && typeof result.final_id === 'string') {
          issued.push({ slot_id: slotId, final_id: result.final_id });
        } else {
          failures.push({ slot_id: slotId, detail: { guards: (await prepare(client, { ...input, slot_id: slotId })).guards } });
        }
      } catch (err) {
        await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        if (err instanceof AppError) {
          if (err.statusCode === 409 && typeof err.detail === 'string' && err.detail.startsWith('FCW already issued:')) {
            failures.push({ slot_id: slotId, detail: { reason: err.detail } });
          } else if (err.statusCode === 409 && err.detail === 'materials missing' || typeof err.detail === 'string' && err.detail.startsWith('materials missing:')) {
            failures.push({ slot_id: slotId, detail: { reason: err.detail } });
          } else {
            throw err;
          }
        } else {
          throw err;
        }
      }
    }
    const results = {
      requested: input.count,
      resolved_slots: slotIds.length,
      issued,
      failures,
    };
    await client.query(
      `UPDATE fcw_assembly_tasks
          SET results = $2::jsonb, status = 'completed', completed_at = now()
        WHERE task_id = $1`,
      [taskId, JSON.stringify(results)],
    );
    await appendAudit(client, {
      tenantId: pws.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: 'fcw.assembly_task',
      entityType: 'fcw_assembly_task',
      entityId: taskId,
      detail: { requested: input.count, issued_count: issued.length, failure_count: failures.length },
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return (await getAssemblyTask(pool, taskId!))!;
}
