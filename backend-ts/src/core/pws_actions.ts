import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';
import { getPwsReadiness } from './product_read.js';

export const REFREEZE_REASON_CODES = [
  'atom_compliance_suspend',
  'atom_deprecated',
  'wordlist_hit',
  'product_fact_change',
  'asset_increment',
  'unrelated_change',
] as const;

const DEFAULT_REFREEZE_TIER_MAP: Record<string, string> = {
  atom_compliance_suspend: 'forced',
  atom_deprecated: 'forced',
  wordlist_hit: 'forced',
  product_fact_change: 'forced',
  asset_increment: 'suggested',
  unrelated_change: 'none',
};

async function txKnobNumber(client: PoolClient, key: string, fallback: number): Promise<number> {
  const result = await client.query<{ value: unknown }>(
    'SELECT value FROM config_items WHERE key = $1',
    [key],
  );
  const raw = result.rows[0]?.value;
  if (raw === undefined || raw === null) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

async function refreezeTier(client: PoolClient, reasonCode: string): Promise<string> {
  const knob = await client.query<{ value: unknown }>(
    `SELECT value FROM config_items WHERE key = 'pws.refreeze_tier_map'`,
  );
  let tierMap: Record<string, unknown> = DEFAULT_REFREEZE_TIER_MAP;
  const raw = knob.rows[0]?.value;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    tierMap = raw as Record<string, unknown>;
  }
  if (!(reasonCode in tierMap)) {
    throw new AppError(422, `unknown refreeze reason: ${reasonCode}`);
  }
  const tier = tierMap[reasonCode];
  if (tier !== 'forced' && tier !== 'suggested' && tier !== 'none') {
    throw new AppError(422, `invalid refreeze tier for '${reasonCode}': '${String(tier)}'`);
  }
  return tier;
}

function nextVersion(existing: string[]): string {
  let major = 0;
  for (const raw of existing) {
    if (!raw.startsWith('v')) continue;
    const head = raw.slice(1).split('.')[0] ?? '';
    if (/^\d+$/.test(head)) major = Math.max(major, Number.parseInt(head, 10));
  }
  return `v${major + 1}.0`;
}

function fingerprint(atomIds: string[], pwcIds: string[]): string {
  const material = `${[...atomIds].sort().join(',')}|${[...pwcIds].sort().join(',')}`;
  return createHash('sha256').update(material, 'utf8').digest('hex');
}

function iso(value: Date | string | null | undefined): string | null {
  return value ? new Date(value).toISOString() : null;
}

interface SnapshotRow {
  pws_id: string;
  tenant_id: string;
  product_space_id: string;
  version: string;
  status: string;
  is_active: boolean;
  pool_id: string | null;
  fingerprint: string;
  readiness: unknown;
  refreeze_tier: string | null;
  reason_code: string | null;
  superseded_by: string | null;
  created_by: string | null;
  created_at: Date | null;
  revoked_by: string | null;
  revoked_at: Date | null;
  revoke_reason: string | null;
  snapshot: unknown;
}

const SNAPSHOT_COLUMNS = `pws_id, tenant_id, product_space_id, version, status, is_active,
  pool_id, fingerprint, readiness, refreeze_tier, reason_code, superseded_by,
  created_by, created_at, revoked_by, revoked_at, revoke_reason, snapshot`;

async function applyQ30Dispositions(
  client: PoolClient,
  input: {
    ps: { tenant_id: string; product_space_id: string };
    oldPws: { pws_id: string; version: string };
    newPws: { pws_id: string };
    tier: string | null;
    reasonCode: string | null;
    actor: { id: string; roles: string[] };
    via: CredentialVia;
  },
): Promise<{
  superseded_version: string;
  draft_fcws_voided: string[];
  unpublished_pending_recheck: boolean;
  published_marked_outdated: number;
}> {
  const forced = input.tier === 'forced';
  const now = new Date();
  const dueDays = await txKnobNumber(client, 'pws.ready_todo_due_days', 7);
  const fcws = await client.query<{
    final_id: string;
    platform: string;
    goal: string;
    country: string | null;
    slot_id: string;
    publish_status: string;
  }>(
    `SELECT final_id, platform, goal, country, slot_id, publish_status
       FROM final_content_whitelists WHERE pws_id = $1 ORDER BY final_id`,
    [input.oldPws.pws_id],
  );
  const draftVoided: string[] = [];
  let publishedOutdated = 0;
  for (const fcw of fcws.rows) {
    if (fcw.publish_status === 'draft') {
      const snapshot = await client.query<{
        snapshot_id: string;
        tenant_id: string;
        product_space_id: string;
        final_id: string;
        version: string;
        status: string;
        is_active: boolean;
      }>(
        `SELECT snapshot_id, tenant_id, product_space_id, final_id, version, status, is_active
           FROM fcw_snapshots WHERE final_id = $1 FOR UPDATE`,
        [fcw.final_id],
      );
      const snap = snapshot.rows[0];
      if (!snap) {
        throw new AppError(404, `no FCW snapshot for final_id ${fcw.final_id}`);
      }
      if (!snap.is_active || snap.status !== 'frozen') {
        throw new AppError(
          409,
          `FCW ${fcw.final_id} snapshot is ${snap.status} (is_active=${snap.is_active}), only active frozen can be revoked`,
        );
      }
      const reason = `Q30 ② old PWS ${input.oldPws.version} superseded by ${(await client.query<{ version: string }>('SELECT version FROM pws_snapshots WHERE pws_id = $1', [input.newPws.pws_id])).rows[0]?.version ?? ''}`;
      await client.query(
        `UPDATE fcw_snapshots
            SET status = 'revoked', is_active = FALSE, revoked_by = $2,
                revoked_at = now(), revoke_reason = $3
          WHERE snapshot_id = $1`,
        [snap.snapshot_id, input.actor.id, reason],
      );
      await client.query(
        `INSERT INTO fcw_freeze_logs
           (log_id, tenant_id, product_space_id, final_id, event, detail, actor_id)
         VALUES ($1, $2, $3, $4, 'revoke', $5::jsonb, $6)`,
        [
          randomUUID(),
          snap.tenant_id,
          snap.product_space_id,
          snap.final_id,
          JSON.stringify({ version: snap.version, reason }),
          input.actor.id,
        ],
      );
      await appendAudit(client, {
        tenantId: snap.tenant_id,
        actorId: input.actor.id,
        actorRoles: input.actor.roles,
        via: input.via,
        action: 'fcw.revoke',
        entityType: 'fcw_snapshot',
        entityId: snap.final_id,
        detail: { version: snap.version, reason },
      });
      await client.query(
        `INSERT INTO fcw_assembly_tasks
           (task_id, tenant_id, product_space_id, pws_id, platform, goal, country,
            requested_count, slot_ids, status, results, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8::jsonb, 'queued', $9::jsonb, $10)`,
        [
          randomUUID(),
          input.ps.tenant_id,
          input.ps.product_space_id,
          input.newPws.pws_id,
          fcw.platform,
          fcw.goal,
          fcw.country,
          JSON.stringify([fcw.slot_id]),
          JSON.stringify({ reissues: { voided_final_id: fcw.final_id } }),
          input.actor.id,
        ],
      );
      draftVoided.push(fcw.final_id);
    } else if (fcw.publish_status === 'published') {
      publishedOutdated += 1;
      if (forced) {
        await client.query(
          `INSERT INTO ops_todos
             (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role,
              detail, due_at)
           VALUES (gen_random_uuid(), $1, 'q30_fcw_outdated_notify', 'final_content_whitelist',
                   $2, 'open', 'operations', $3::jsonb, $4)`,
          [
            input.ps.tenant_id,
            fcw.final_id,
            JSON.stringify({
              reason_code: input.reasonCode,
              old_pws_id: input.oldPws.pws_id,
              new_pws_id: input.newPws.pws_id,
              action: 'notify_customer_self_check',
            }),
            new Date(now.getTime() + dueDays * 86400 * 1000),
          ],
        );
      }
    } else if (forced) {
      await client.query(
        `INSERT INTO ops_todos
           (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role,
            detail, due_at)
         VALUES (gen_random_uuid(), $1, 'q30_pws_recheck', 'final_content_whitelist',
                 $2, 'open', 'internal_compliance', $3::jsonb, $4)`,
        [
          input.ps.tenant_id,
          fcw.final_id,
          JSON.stringify({
            reason_code: input.reasonCode,
            old_pws_id: input.oldPws.pws_id,
            new_pws_id: input.newPws.pws_id,
          }),
          new Date(now.getTime() + dueDays * 86400 * 1000),
        ],
      );
    }
  }
  const unpublishedPending = forced;
  await appendAudit(client, {
    tenantId: input.ps.tenant_id,
    actorId: input.actor.id,
    actorRoles: input.actor.roles,
    via: input.via,
    action: 'pws.q30_dispositions',
    entityType: 'pws_snapshot',
    entityId: input.newPws.pws_id,
    detail: {
      old_version: input.oldPws.version,
      draft_voided: draftVoided,
      unpublished_pending_recheck: unpublishedPending,
      published_outdated: publishedOutdated,
      tier: input.tier,
    },
  });
  return {
    superseded_version: input.oldPws.version,
    draft_fcws_voided: draftVoided,
    unpublished_pending_recheck: unpublishedPending,
    published_marked_outdated: publishedOutdated,
  };
}

export async function freezePws(
  pool: Pool,
  productSpaceId: string,
  body: { reason_code?: string | null | undefined },
  actor: { id: string; roles: string[] },
  via: CredentialVia,
) {
  const readiness = await getPwsReadiness(pool, productSpaceId);
  if (!readiness.all_green) {
    throw new AppError(409, { message: 'pwsReadiness not green', ...readiness.checks });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const psResult = await client.query<{ tenant_id: string; product_space_id: string }>(
      'SELECT tenant_id, product_space_id FROM product_spaces WHERE product_space_id = $1',
      [productSpaceId],
    );
    const ps = psResult.rows[0];
    if (!ps) throw new AppError(404, 'product space not found');
    const activeResult = await client.query<{ pws_id: string; version: string }>(
      `SELECT pws_id, version FROM pws_snapshots
        WHERE product_space_id = $1 AND is_active = TRUE AND status = 'frozen'
        LIMIT 1`,
      [productSpaceId],
    );
    const active = activeResult.rows[0] ?? null;
    const reasonCode = body.reason_code ?? null;
    let tier: string | null = null;
    if (active) {
      if (reasonCode === null) {
        throw new AppError(422, 'refreeze requires a Q29 reason_code');
      }
      tier = await refreezeTier(client, reasonCode);
      if (tier === 'none') {
        throw new AppError(409, "reason maps to Q29 'none': no new version");
      }
    }
    const atoms = await client.query<{
      atom_id: string;
      dimension_id: string | null;
      fid: string | null;
      content: string;
      fact_type: string | null;
      status: string;
    }>(
      `SELECT atom_id, dimension_id, fid, content, fact_type, status
         FROM product_atom_instances
        WHERE product_space_id = $1 AND status = 'approved'
        ORDER BY created_at, atom_id`,
      [productSpaceId],
    );
    const pwcs = await client.query<{
      pwc_id: string;
      goals: unknown;
      score: number | null;
    }>(
      `SELECT pwc_id, goals, score FROM condition_packages
        WHERE product_space_id = $1 AND gate_status = 'approved'
          AND status IN ('ready', 'used')
        ORDER BY created_at, pwc_id`,
      [productSpaceId],
    );
    const pwcIds = pwcs.rows.map((row) => row.pwc_id);
    const itemsResult = await client.query<{
      item_id: string;
      pwc_id: string;
      atom_id: string;
      dimension_id: string | null;
      fid: string | null;
    }>(
      `SELECT item_id, pwc_id, atom_id, dimension_id, fid FROM pwc_combo_items
        WHERE pwc_id = ANY($1) ORDER BY item_id`,
      [pwcIds.length ? pwcIds : ['_']],
    );
    const itemsByPwc = new Map<string, typeof itemsResult.rows>();
    for (const item of itemsResult.rows) {
      const list = itemsByPwc.get(item.pwc_id) ?? [];
      list.push(item);
      itemsByPwc.set(item.pwc_id, list);
    }
    const versions = await client.query<{ version: string }>(
      'SELECT version FROM pws_snapshots WHERE product_space_id = $1',
      [productSpaceId],
    );
    const version = nextVersion(versions.rows.map((row) => row.version));
    const atomIds = atoms.rows.map((row) => row.atom_id);
    const fp = fingerprint(atomIds, pwcIds);
    const others = await client.query<{
      pws_id: string;
      product_space_id: string;
      version: string;
      fingerprint: string;
    }>(
      `SELECT pws_id, product_space_id, version, fingerprint FROM pws_snapshots
        WHERE tenant_id = $1 AND status = 'frozen' AND product_space_id != $2`,
      [ps.tenant_id, productSpaceId],
    );
    const dupHints = others.rows
      .filter((row) => row.fingerprint === fp)
      .map((row) => ({
        pws_id: row.pws_id,
        product_space_id: row.product_space_id,
        version: row.version,
      }));
    const snapshotPayload = {
      pool_id: readiness.pool_id,
      atoms: atoms.rows.map((atom) => ({
        atom_id: atom.atom_id,
        dimension_id: atom.dimension_id,
        fid: atom.fid,
        content: atom.content,
        fact_type: atom.fact_type,
        status: atom.status,
      })),
      pwcs: pwcs.rows.map((pwc) => ({
        pwc_id: pwc.pwc_id,
        goals: Array.isArray(pwc.goals) ? pwc.goals : [],
        score: pwc.score,
        combo: (itemsByPwc.get(pwc.pwc_id) ?? []).map((item) => ({
          atom_id: item.atom_id,
          dimension_id: item.dimension_id,
          fid: item.fid,
        })),
      })),
    };
    const snapshotId = randomUUID();
    const inserted = await client.query<SnapshotRow>(
      `INSERT INTO pws_snapshots
         (pws_id, tenant_id, product_space_id, version, status, is_active, pool_id,
          fingerprint, snapshot, readiness, refreeze_tier, reason_code, created_by)
       VALUES ($1, $2, $3, $4, 'frozen', TRUE, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11)
       RETURNING ${SNAPSHOT_COLUMNS}`,
      [
        snapshotId,
        ps.tenant_id,
        productSpaceId,
        version,
        readiness.pool_id,
        fp,
        JSON.stringify(snapshotPayload),
        JSON.stringify(readiness),
        tier,
        reasonCode,
        actor.id,
      ],
    );
    let seq = 0;
    for (const atom of atoms.rows) {
      seq += 1;
      await client.query(
        `INSERT INTO pws_snapshot_items
           (item_id, pws_id, kind, ref_id, dimension_id, seq, payload)
         VALUES ($1, $2, 'atom', $3, $4, $5, $6::jsonb)`,
        [
          randomUUID(),
          snapshotId,
          atom.atom_id,
          atom.dimension_id,
          seq,
          JSON.stringify({ content: atom.content, fid: atom.fid, fact_type: atom.fact_type }),
        ],
      );
    }
    for (const pwc of pwcs.rows) {
      seq += 1;
      await client.query(
        `INSERT INTO pws_snapshot_items
           (item_id, pws_id, kind, ref_id, dimension_id, seq, payload)
         VALUES ($1, $2, 'pwc', $3, NULL, $4, $5::jsonb)`,
        [
          randomUUID(),
          snapshotId,
          pwc.pwc_id,
          seq,
          JSON.stringify({
            goals: Array.isArray(pwc.goals) ? pwc.goals : [],
            score: pwc.score,
            combo: (itemsByPwc.get(pwc.pwc_id) ?? []).map((item) => ({
              atom_id: item.atom_id,
              dimension_id: item.dimension_id,
            })),
          }),
        ],
      );
    }
    let dispositions: Awaited<ReturnType<typeof applyQ30Dispositions>> | null = null;
    if (active) {
      await client.query(
        `UPDATE pws_snapshots
            SET is_active = FALSE, status = 'superseded', superseded_by = $2
          WHERE pws_id = $1`,
        [active.pws_id, snapshotId],
      );
      await client.query(
        `INSERT INTO pws_freeze_logs
           (log_id, tenant_id, product_space_id, pws_id, event, tier, reason_code, detail, actor_id)
         VALUES ($1, $2, $3, $4, 'supersede', $5, $6, $7::jsonb, $8)`,
        [
          randomUUID(),
          ps.tenant_id,
          productSpaceId,
          active.pws_id,
          tier,
          reasonCode,
          JSON.stringify({ new_version: version }),
          actor.id,
        ],
      );
      await client.query(
        `INSERT INTO pws_freeze_logs
           (log_id, tenant_id, product_space_id, pws_id, event, tier, reason_code, detail, actor_id)
         VALUES ($1, $2, $3, $4, 'refreeze', $5, $6, $7::jsonb, $8)`,
        [
          randomUUID(),
          ps.tenant_id,
          productSpaceId,
          snapshotId,
          tier,
          reasonCode,
          JSON.stringify({ supersedes: active.version }),
          actor.id,
        ],
      );
      dispositions = await applyQ30Dispositions(client, {
        ps,
        oldPws: active,
        newPws: { pws_id: snapshotId },
        tier,
        reasonCode,
        actor,
        via,
      });
    } else {
      await client.query(
        `INSERT INTO pws_freeze_logs
           (log_id, tenant_id, product_space_id, pws_id, event, actor_id)
         VALUES ($1, $2, $3, $4, 'freeze', $5)`,
        [randomUUID(), ps.tenant_id, productSpaceId, snapshotId, actor.id],
      );
    }
    await client.query(
      `UPDATE ops_todos
          SET status = 'resolved', resolved_at = now(), resolution = 'frozen'
        WHERE tenant_id = $1 AND todo_type = 'pws_ready' AND entity_type = 'product_space'
          AND entity_id = $2 AND status IN ('open', 'escalated')`,
      [ps.tenant_id, productSpaceId],
    );
    await appendAudit(client, {
      tenantId: ps.tenant_id,
      actorId: actor.id,
      actorRoles: actor.roles,
      via,
      action: active ? 'pws.refreeze' : 'pws.freeze',
      entityType: 'pws_snapshot',
      entityId: snapshotId,
      detail: { version, tier, reason_code: reasonCode },
    });
    await client.query('COMMIT');
    const row = inserted.rows[0]!;
    const items = await client.query<{
      item_id: string;
      kind: string;
      ref_id: string;
      dimension_id: string | null;
      seq: number;
      payload: unknown;
    }>(
      `SELECT item_id, kind, ref_id, dimension_id, seq, payload
         FROM pws_snapshot_items WHERE pws_id = $1 ORDER BY seq`,
      [snapshotId],
    );
    return {
      pws: {
        pws_id: row.pws_id,
        tenant_id: row.tenant_id,
        product_space_id: row.product_space_id,
        version: row.version,
        status: row.status,
        is_active: row.is_active,
        pool_id: row.pool_id,
        fingerprint: row.fingerprint,
        readiness: row.readiness,
        refreeze_tier: row.refreeze_tier,
        reason_code: row.reason_code,
        superseded_by: row.superseded_by,
        created_by: row.created_by,
        created_at: iso(row.created_at),
        revoked_by: row.revoked_by,
        revoked_at: iso(row.revoked_at),
        revoke_reason: row.revoke_reason,
        snapshot: row.snapshot,
        items: items.rows.map((item) => ({
          item_id: item.item_id,
          kind: item.kind,
          ref_id: item.ref_id,
          dimension_id: item.dimension_id,
          seq: item.seq,
          payload: item.payload,
        })),
      },
      dup_hints: dupHints,
      dispositions,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function evaluatePwsReadiness(
  pool: Pool,
  productSpaceId: string,
  actor: { id: string; roles: string[] },
  via: CredentialVia,
) {
  const readiness = await getPwsReadiness(pool, productSpaceId);
  let todoId: string | null = null;
  if (readiness.all_green) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const ps = await client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM product_spaces WHERE product_space_id = $1`, [productSpaceId],
      );
      if (!ps.rows[0]) throw new AppError(404, 'product space not found');
      const existing = await client.query<{ todo_id: string }>(
        `SELECT todo_id FROM ops_todos
          WHERE tenant_id = $1 AND todo_type = 'pws_ready' AND entity_type = 'product_space'
            AND entity_id = $2 AND status IN ('open', 'escalated') LIMIT 1`,
        [ps.rows[0].tenant_id, productSpaceId],
      );
      if (existing.rows[0]) {
        todoId = existing.rows[0].todo_id;
      } else {
        todoId = randomUUID();
        const knob = await client.query<{ value: unknown }>(
          `SELECT value FROM config_items WHERE key = 'pws.ready_todo_due_days'`,
        );
        const days = Number(knob.rows[0]?.value ?? 7);
        await client.query(
          `INSERT INTO ops_todos
             (todo_id, tenant_id, todo_type, entity_type, entity_id, status, assignee_role,
              detail, due_at)
           VALUES ($1, $2, 'pws_ready', 'product_space', $3, 'open', 'operations',
                   $4::jsonb, now() + ($5 || ' days')::interval)`,
          [todoId, ps.rows[0].tenant_id, productSpaceId,
            JSON.stringify({ summary: readiness.counts, proposed_by: actor.id }), days],
        );
        await appendAudit(client, {
          tenantId: ps.rows[0].tenant_id, actorId: actor.id, actorRoles: actor.roles, via,
          action: 'pws.readiness_todo', entityType: 'product_space', entityId: productSpaceId,
          detail: readiness.counts,
        });
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  return { ...readiness, todo_id: todoId };
}
