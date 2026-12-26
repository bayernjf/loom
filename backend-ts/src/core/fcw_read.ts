import type { Pool } from 'pg';

interface FcwRow {
  final_id: string;
  task_id: string | null;
  tenant_id: string;
  product_space_id: string;
  pws_id: string;
  pwc_id: string;
  pcp_id: string;
  csp_package_id: string;
  cstp_package_id: string;
  cep_package_id: string;
  ccr_report_id: string | null;
  law_review_id: string | null;
  platform: string;
  slot_id: string;
  goal: string;
  country: string | null;
  score: number | null;
  score_detail: unknown;
  score_incomplete: boolean;
  guards: unknown;
  guards_passed: boolean;
  publish_status: string;
  issued_by: string;
  created_at: Date;
  published_at: Date | null;
}

const FCW_COLUMNS = `final_id, task_id, tenant_id, product_space_id, pws_id, pwc_id,
  pcp_id, csp_package_id, cstp_package_id, cep_package_id, ccr_report_id,
  law_review_id, platform, slot_id, goal, country, score, score_detail,
  score_incomplete, guards, guards_passed, publish_status, issued_by,
  created_at, published_at`;

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function fcwView(row: FcwRow, snapshot?: { status: string; revoked_at: Date | null; revoke_reason: string | null }) {
  return {
    final_id: row.final_id,
    task_id: row.task_id,
    tenant_id: row.tenant_id,
    product_space_id: row.product_space_id,
    pws_id: row.pws_id,
    pwc_id: row.pwc_id,
    pcp_id: row.pcp_id,
    csp_package_id: row.csp_package_id,
    cstp_package_id: row.cstp_package_id,
    cep_package_id: row.cep_package_id,
    ccr_report_id: row.ccr_report_id,
    platform: row.platform,
    slot_id: row.slot_id,
    goal: row.goal,
    country: row.country,
    score: row.score,
    score_detail: row.score_detail,
    score_incomplete: row.score_incomplete,
    guards_passed: row.guards_passed,
    guards: row.guards,
    publish_status: row.publish_status,
    issued_by: row.issued_by,
    created_at: iso(row.created_at),
    published_at: iso(row.published_at),
    snapshot_status: snapshot?.status ?? null,
    snapshot_revoked_at: snapshot ? iso(snapshot.revoked_at) : null,
    revoke_reason: snapshot?.revoke_reason ?? null,
  };
}

export async function listFcwByProductSpace(pool: Pool, productSpaceId: string) {
  const rows = await pool.query<FcwRow>(
    `SELECT ${FCW_COLUMNS} FROM final_content_whitelists
      WHERE product_space_id = $1 ORDER BY created_at DESC`,
    [productSpaceId],
  );
  return rows.rows.map((row) => fcwView(row));
}

export async function listTenantFcw(pool: Pool, tenantId: string) {
  const rows = await pool.query<FcwRow>(
    `SELECT ${FCW_COLUMNS} FROM final_content_whitelists
      WHERE tenant_id = $1 ORDER BY created_at DESC, final_id DESC`,
    [tenantId],
  );
  return rows.rows.map((row) => fcwView(row));
}

export async function getFcw(pool: Pool, finalId: string) {
  const result = await pool.query<FcwRow>(
    `SELECT ${FCW_COLUMNS} FROM final_content_whitelists WHERE final_id = $1`,
    [finalId],
  );
  return result.rows[0] ?? null;
}

export async function listFcwAdmin(
  pool: Pool,
  query: { tenant_id?: string | null; limit: number; offset: number },
) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (query.tenant_id) {
    params.push(query.tenant_id);
    where.push(`tenant_id = $${params.length}`);
  }
  const count = await pool.query<{ total: string }>(
    `SELECT count(*) AS total FROM final_content_whitelists${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`,
    params,
  );
  const total = Number(count.rows[0]?.total ?? 0);
  params.push(query.limit, query.offset);
  const rows = await pool.query<FcwRow>(
    `SELECT ${FCW_COLUMNS} FROM final_content_whitelists
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC, final_id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const snapshots = await latestSnapshotsFor(pool, rows.rows.map((row) => row.final_id));
  return {
    count: rows.rows.length,
    total,
    limit: query.limit,
    offset: query.offset,
    has_more: query.offset + rows.rows.length < total,
    items: rows.rows.map((row) => fcwView(row, snapshots.get(row.final_id))),
  };
}

async function latestSnapshotsFor(pool: Pool, finalIds: string[]) {
  const out = new Map<string, { status: string; revoked_at: Date | null; revoke_reason: string | null }>();
  if (!finalIds.length) return out;
  const rows = await pool.query<{ final_id: string; status: string; revoked_at: Date | null; revoke_reason: string | null }>(
    `SELECT final_id, status, revoked_at, revoke_reason FROM fcw_snapshots
      WHERE final_id = ANY($1) ORDER BY created_at DESC, snapshot_id DESC`,
    [finalIds],
  );
  for (const row of rows.rows) {
    if (!out.has(row.final_id)) {
      out.set(row.final_id, { status: row.status, revoked_at: row.revoked_at, revoke_reason: row.revoke_reason });
    }
  }
  return out;
}

export async function getAssemblyTask(pool: Pool, taskId: string) {
  const result = await pool.query<{
    task_id: string; tenant_id: string; product_space_id: string; pws_id: string;
    platform: string; goal: string; country: string | null; requested_count: number;
    slot_ids: unknown; status: string; results: unknown; created_by: string;
    created_at: Date; completed_at: Date | null;
  }>(
    `SELECT task_id, tenant_id, product_space_id, pws_id, platform, goal,
            country, requested_count, slot_ids, status, results, created_by,
            created_at, completed_at
       FROM fcw_assembly_tasks WHERE task_id = $1`,
    [taskId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    task_id: row.task_id,
    tenant_id: row.tenant_id,
    product_space_id: row.product_space_id,
    pws_id: row.pws_id,
    platform: row.platform,
    goal: row.goal,
    country: row.country,
    requested_count: row.requested_count,
    slot_ids: row.slot_ids,
    status: row.status,
    results: row.results,
    created_by: row.created_by,
    created_at: iso(row.created_at),
    completed_at: iso(row.completed_at),
  };
}

function refMissing(refId: string | null) {
  return { _ref: refId, available: false };
}

export async function buildFcwMaterialPack(pool: Pool, fcw: FcwRow) {
  const warnings: string[] = [];
  const pwsResult = await pool.query<{
    pws_id: string; version: string; status: string; is_active: boolean;
    fingerprint: string; pool_id: string | null; created_at: Date; snapshot: unknown;
  }>(
    `SELECT pws_id, version, status, is_active, fingerprint, pool_id, created_at, snapshot
       FROM pws_snapshots WHERE pws_id = $1`,
    [fcw.pws_id],
  );
  const pws = pwsResult.rows[0];
  let productLayer: Record<string, unknown>;
  if (!pws) {
    warnings.push(`pws ${fcw.pws_id} missing`);
    productLayer = refMissing(fcw.pws_id);
  } else {
    productLayer = {
      pws_id: pws.pws_id,
      version: pws.version,
      status: pws.status,
      is_active: pws.is_active,
      fingerprint: pws.fingerprint,
      pool_id: pws.pool_id,
      created_at: iso(pws.created_at),
      skeleton_pwc_id: fcw.pwc_id,
      snapshot: pws.snapshot,
    };
  }

  const pcpResult = await pool.query<{
    pcp_id: string; template_code: string | null; platform: string;
    weights: unknown; status: string;
  }>(
    `SELECT pcp_id, template_code, platform, weights, status
       FROM pcp_weight_tables WHERE pcp_id = $1`,
    [fcw.pcp_id],
  );
  const pcp = pcpResult.rows[0];
  const slotResult = await pool.query<{
    slot_id: string; platform: string; code: string; name: string; slot_type: string;
    chars_max: number | null; dur_min: number | null; dur_max: number | null;
    traffic: number; safe: number; conv: number; load: number; risk: string | null;
    source_url: string | null;
  }>(
    `SELECT slot_id, platform, code, name, slot_type, chars_max, dur_min, dur_max,
            traffic, safe, conv, load, risk, source_url
       FROM publish_slots WHERE slot_id = $1`,
    [fcw.slot_id],
  );
  const slot = slotResult.rows[0];
  let platformLayer: Record<string, unknown>;
  if (!pcp) {
    warnings.push(`pcp ${fcw.pcp_id} missing`);
    platformLayer = refMissing(fcw.pcp_id);
  } else {
    platformLayer = {
      pcp_id: pcp.pcp_id,
      template_code: pcp.template_code,
      platform: pcp.platform,
      weights: pcp.weights,
      status: pcp.status,
      slot: slot
        ? {
            slot_id: slot.slot_id,
            platform: slot.platform,
            code: slot.code,
            name: slot.name,
            slot_type: slot.slot_type,
            chars_max: slot.chars_max,
            dur_min: slot.dur_min,
            dur_max: slot.dur_max,
            traffic: slot.traffic,
            safe: slot.safe,
            conv: slot.conv,
            load: slot.load,
            risk: slot.risk,
            source_url: slot.source_url,
          }
        : refMissing(fcw.slot_id),
    };
  }
  if (!slot && pcp) warnings.push(`publish slot ${fcw.slot_id} missing`);

  const packageDefs = [
    ['strategy', 'csp', fcw.csp_package_id],
    ['structure', 'cstp', fcw.cstp_package_id],
    ['expression', 'cep', fcw.cep_package_id],
  ] as const;
  const packageLayers: Record<string, unknown> = {};
  for (const [layerName, kind, packageId] of packageDefs) {
    const pkgResult = await pool.query<{
      kind: string; package_id: string; platform: string; goal: string;
      payload: unknown; conf: number | null; gate: string; status: string;
    }>(
      `SELECT kind, package_id, platform, goal, payload, conf, gate, status
         FROM packages WHERE package_id = $1`,
      [packageId],
    );
    const pkg = pkgResult.rows[0];
    if (!pkg) {
      warnings.push(`${kind} package ${packageId} missing`);
      packageLayers[layerName] = refMissing(packageId);
    } else {
      packageLayers[layerName] = {
        kind: pkg.kind,
        package_id: pkg.package_id,
        platform: pkg.platform,
        goal: pkg.goal,
        payload: pkg.payload,
        conf: pkg.conf,
        gate: pkg.gate,
        status: pkg.status,
      };
    }
  }

  let ccr: {
    ccr_id: string; status: string; country: string | null; block_required: boolean;
    hits: unknown; wordlist_context: unknown; run_by: string | null;
    decided_by: string | null; decided_at: Date | null; created_at: Date;
  } | undefined;
  if (fcw.ccr_report_id) {
    const ccrResult = await pool.query<NonNullable<typeof ccr>>(
      `SELECT ccr_id, status, country, block_required, hits, wordlist_context,
              run_by, decided_by, decided_at, created_at
         FROM ccr_reports WHERE ccr_id = $1`,
      [fcw.ccr_report_id],
    );
    ccr = ccrResult.rows[0];
    if (!ccr) warnings.push(`ccr report ${fcw.ccr_report_id} missing`);
  }
  const lawResult = await pool.query<{
    law_review_id: string; domain: string; status: string; conclusion: string | null;
    decided_by: string | null; decided_at: Date | null; created_at: Date;
  }>(
    `SELECT law_review_id, domain, status, conclusion, decided_by, decided_at, created_at
       FROM law_reviews WHERE pws_id = $1 ORDER BY created_at ASC`,
    [fcw.pws_id],
  );

  return {
    schema: 'loom.fcw.material-pack.v1',
    final_id: fcw.final_id,
    issued: {
      tenant_id: fcw.tenant_id,
      product_space_id: fcw.product_space_id,
      platform: fcw.platform,
      slot_id: fcw.slot_id,
      goal: fcw.goal,
      country: fcw.country,
      score: fcw.score,
      score_incomplete: fcw.score_incomplete,
      score_detail: fcw.score_detail,
      publish_status: fcw.publish_status,
      issued_by: fcw.issued_by,
      created_at: iso(fcw.created_at),
      published_at: iso(fcw.published_at),
    },
    layers: {
      product: productLayer,
      platform: platformLayer,
      strategy: packageLayers.strategy,
      structure: packageLayers.structure,
      expression: packageLayers.expression,
      compliance: {
        ccr_report_id: fcw.ccr_report_id,
        report: ccr
          ? {
              ccr_id: ccr.ccr_id,
              status: ccr.status,
              country: ccr.country,
              block_required: ccr.block_required,
              hits: ccr.hits,
              wordlist_context: ccr.wordlist_context,
              run_by: ccr.run_by,
              decided_by: ccr.decided_by,
              decided_at: iso(ccr.decided_at),
              created_at: iso(ccr.created_at),
            }
          : fcw.ccr_report_id
            ? refMissing(fcw.ccr_report_id)
            : null,
        law_reviews: lawResult.rows.map((row) => ({
          law_review_id: row.law_review_id,
          domain: row.domain,
          status: row.status,
          conclusion: row.conclusion,
          decided_by: row.decided_by,
          decided_at: iso(row.decided_at),
          created_at: iso(row.created_at),
        })),
      },
    },
    guards: fcw.guards,
    warnings,
  };
}
