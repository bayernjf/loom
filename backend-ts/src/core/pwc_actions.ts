import type { Pool, PoolClient } from 'pg';

import { AppError } from '../errors.js';
import { appendAudit, type CredentialVia } from './audit.js';

type Actor = { id: string; roles: string[] };

interface PwcRow {
  pwc_id: string;
  tenant_id: string;
  product_space_id: string;
  source: string;
  goals: unknown;
  weight: number | null;
  compliance_result: unknown;
  score: number | null;
  score_detail: unknown;
  score_incomplete: boolean;
  dup_of: string | null;
  is_backup: boolean;
  gate_status: string;
  status: string;
  reject_reason: string | null;
  usage_count: number;
  high_reuse: boolean;
  is_hot: boolean;
}

const PWC_COLS = `pwc_id, tenant_id, product_space_id, source, goals, weight,
  compliance_result, score, score_detail, score_incomplete, dup_of, is_backup,
  gate_status, status, reject_reason, usage_count, high_reuse, is_hot`;

async function pwcView(client: PoolClient, row: PwcRow) {
  const items = await client.query<{ atom_id: string }>(
    `SELECT atom_id FROM pwc_combo_items WHERE pwc_id = $1 ORDER BY item_id`, [row.pwc_id],
  );
  return {
    pwc_id: row.pwc_id,
    product_space_id: row.product_space_id,
    source: row.source,
    goals: row.goals,
    weight: row.weight,
    compliance: row.compliance_result,
    score: row.score,
    score_detail: row.score_detail,
    score_incomplete: row.score_incomplete,
    dup_of: row.dup_of,
    is_backup: row.is_backup,
    gate_status: row.gate_status,
    status: row.status,
    reject_reason: row.reject_reason,
    usage_count: row.usage_count,
    high_reuse: row.high_reuse,
    is_hot: row.is_hot,
    combo_atom_ids: items.rows.map((item) => item.atom_id),
  };
}

async function inTx<T>(pool: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function gatePwc(
  pool: Pool,
  pwcId: string,
  decision: 'approve' | 'reject',
  reason: string | null | undefined,
  actor: Actor,
  via: CredentialVia,
) {
  return inTx(pool, async (client) => {
    const current = await client.query<PwcRow>(
      `SELECT ${PWC_COLS} FROM condition_packages WHERE pwc_id = $1 FOR UPDATE`, [pwcId],
    );
    const pwc = current.rows[0];
    if (!pwc) throw new AppError(404, 'PWC not found');
    if (!actor.roles.includes('product_reviewer')) {
      throw new AppError(403, 'PWC Gate requires product_reviewer role');
    }
    const rejectReason = reason ?? null;
    if (decision === 'reject') {
      if (pwc.status === 'archived') throw new AppError(409, 'PWC already archived');
      await client.query(
        `UPDATE condition_packages
            SET status = 'archived', reject_reason = $2, decided_by = $3, decided_at = now()
          WHERE pwc_id = $1`,
        [pwcId, rejectReason, actor.id],
      );
      await appendAudit(client, {
        tenantId: pwc.tenant_id, actorId: actor.id, actorRoles: actor.roles, via,
        action: 'pwc.reject', entityType: 'condition_package', entityId: pwcId,
        detail: { reason: rejectReason, score: pwc.score, score_incomplete: pwc.score_incomplete },
      });
      return pwcView(client, { ...pwc, status: 'archived', reject_reason: rejectReason });
    }
    if (pwc.gate_status !== 'pending') {
      throw new AppError(409, `PWC gate_status is ${pwc.gate_status}, only pending combos can be approved`);
    }
    if (pwc.status !== 'pending_gate') {
      throw new AppError(409, `PWC is ${pwc.status}, not pending Gate`);
    }
    const cfg = await client.query<{ capacity: number | null }>(
      `SELECT capacity FROM pwc_pool_configs WHERE product_space_id = $1`, [pwc.product_space_id],
    );
    let capacity: number | null;
    if (cfg.rows.length === 0) {
      const knob = await client.query<{ value: unknown }>(
        `SELECT value FROM config_items WHERE key = 'pwc.default_capacity'`,
      );
      capacity = knob.rows[0] ? Number(knob.rows[0].value) : 100;
    } else {
      capacity = cfg.rows[0]!.capacity === null ? null : Number(cfg.rows[0]!.capacity);
    }
    if (capacity !== null) {
      const ready = await client.query<{ count: string }>(
        `SELECT COUNT(*) AS count FROM condition_packages
          WHERE product_space_id = $1 AND gate_status = 'approved' AND status = 'ready'`,
        [pwc.product_space_id],
      );
      const readyCount = Number(ready.rows[0]?.count ?? 0);
      if (readyCount >= capacity) {
        throw new AppError(409, `ready pool holds ${readyCount}, capacity ${capacity} (Q27)`);
      }
    }
    await client.query(
      `UPDATE condition_packages
          SET gate_status = 'approved', status = 'ready', decided_by = $2, decided_at = now()
        WHERE pwc_id = $1`,
      [pwcId, actor.id],
    );
    await appendAudit(client, {
      tenantId: pwc.tenant_id, actorId: actor.id, actorRoles: actor.roles, via,
      action: 'pwc.approve', entityType: 'condition_package', entityId: pwcId,
      detail: { reason: rejectReason, score: pwc.score, score_incomplete: pwc.score_incomplete },
    });
    return pwcView(client, { ...pwc, gate_status: 'approved', status: 'ready' });
  });
}

export async function markPwcHot(
  pool: Pool, pwcId: string, isHot: boolean, actor: Actor, via: CredentialVia,
) {
  return inTx(pool, async (client) => {
    const current = await client.query<PwcRow>(
      `SELECT ${PWC_COLS} FROM condition_packages WHERE pwc_id = $1 FOR UPDATE`, [pwcId],
    );
    const pwc = current.rows[0];
    if (!pwc) throw new AppError(404, 'PWC not found');
    if (!actor.roles.includes('operations')) {
      throw new AppError(403, 'hot mark requires operations role');
    }
    await client.query(
      `UPDATE condition_packages SET is_hot = $2, hot_at = ${isHot ? 'now()' : 'NULL'} WHERE pwc_id = $1`,
      [pwcId, isHot],
    );
    await appendAudit(client, {
      tenantId: pwc.tenant_id, actorId: actor.id, actorRoles: actor.roles, via,
      action: isHot ? 'pwc.hot_mark' : 'pwc.hot_unmark',
      entityType: 'condition_package', entityId: pwcId,
    });
    return { pwc_id: pwcId, is_hot: isHot };
  });
}

export async function archivePwc(pool: Pool, pwcId: string, actor: Actor, via: CredentialVia) {
  return inTx(pool, async (client) => {
    const current = await client.query<PwcRow>(
      `SELECT ${PWC_COLS} FROM condition_packages WHERE pwc_id = $1 FOR UPDATE`, [pwcId],
    );
    const pwc = current.rows[0];
    if (!pwc) throw new AppError(404, 'PWC not found');
    if (!actor.roles.includes('operations')) {
      throw new AppError(403, 'archive requires operations role');
    }
    if (pwc.status === 'archived') throw new AppError(409, 'PWC already archived');
    await client.query(
      `UPDATE condition_packages SET status = 'archived', decided_by = $2, decided_at = now()
        WHERE pwc_id = $1`,
      [pwcId, actor.id],
    );
    await appendAudit(client, {
      tenantId: pwc.tenant_id, actorId: actor.id, actorRoles: actor.roles, via,
      action: 'pwc.archive', entityType: 'condition_package', entityId: pwcId,
      detail: { from: pwc.status },
    });
    return { pwc_id: pwcId, status: 'archived' };
  });
}
