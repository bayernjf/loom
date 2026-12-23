import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { appendAudit } from './audit.js';
import type { Actor } from './config_center.js';
import { AppError } from '../errors.js';

export interface PromptView {
  skill_id: string;
  current_version: string;
}

export interface PromptVersionView {
  version_id: string;
  skill_id: string;
  version: string;
  change_note: string | null;
  created_by: string | null;
}

export interface PromptVersionDetailView extends PromptVersionView {
  template: string;
  variables: Record<string, unknown>;
}

interface PromptVersionRow extends PromptVersionView {
  template?: string;
  variables?: Record<string, unknown>;
}

function assertPlatformAdmin(actor: Actor): void {
  if (!actor.roles.includes('platform_admin')) {
    throw new AppError(403, 'requires one of roles: platform_admin');
  }
}

export async function listPrompts(pool: Pool): Promise<PromptView[]> {
  const result = await pool.query<PromptView>(
    `SELECT skill_id, current_version FROM skill_prompts ORDER BY skill_id`,
  );
  return result.rows.map((row) => ({
    skill_id: row.skill_id,
    current_version: row.current_version,
  }));
}

export async function listPromptVersions(
  pool: Pool,
  skillId: string,
): Promise<PromptVersionView[]> {
  const result = await pool.query<PromptVersionRow>(
    `SELECT version_id, skill_id, version, change_note, created_by
       FROM skill_prompt_versions
      WHERE skill_id = $1
      ORDER BY created_at DESC, version_id DESC`,
    [skillId],
  );
  return result.rows.map((row) => ({
    version_id: row.version_id,
    skill_id: row.skill_id,
    version: row.version,
    change_note: row.change_note,
    created_by: row.created_by,
  }));
}

export async function getPromptVersion(
  pool: Pool,
  skillId: string,
  version: string,
): Promise<PromptVersionDetailView> {
  const result = await pool.query<PromptVersionRow>(
    `SELECT version_id, skill_id, version, change_note, created_by, template, variables
       FROM skill_prompt_versions
      WHERE skill_id = $1 AND version = $2`,
    [skillId, version],
  );
  const row = result.rows[0];
  if (!row) throw new AppError(404, 'prompt version not found');
  return {
    version_id: row.version_id,
    skill_id: row.skill_id,
    version: row.version,
    change_note: row.change_note,
    created_by: row.created_by,
    template: row.template ?? '',
    variables: row.variables ?? {},
  };
}

export async function publishPrompt(
  pool: Pool,
  skillId: string,
  input: { template: string; change_note?: string | null | undefined; variables?: Record<string, unknown> | undefined },
  actor: Actor,
  via: 'staff_token' | 'declared',
): Promise<PromptVersionView> {
  assertPlatformAdmin(actor);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const pointer = await client.query<{ current_version: string }>(
      `SELECT current_version FROM skill_prompts WHERE skill_id = $1 FOR UPDATE`,
      [skillId],
    );
    let version: string;
    if (pointer.rows.length === 0) {
      version = 'v0.1';
      await client.query(
        `INSERT INTO skill_prompts (skill_id, current_version, updated_by, updated_at)
         VALUES ($1, $2, $3, now())`,
        [skillId, version, actor.id],
      );
    } else {
      const current = pointer.rows[0]!.current_version;
      const minor = Number.parseInt(current.split('.')[1] ?? '0', 10) + 1;
      version = `v0.${minor}`;
      await client.query(
        `UPDATE skill_prompts
            SET current_version = $2, updated_by = $3, updated_at = now()
          WHERE skill_id = $1`,
        [skillId, version, actor.id],
      );
    }
    const inserted = await client.query<PromptVersionView>(
      `INSERT INTO skill_prompt_versions
         (version_id, skill_id, version, template, change_note, variables, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, now())
       RETURNING version_id, skill_id, version, change_note, created_by`,
      [
        randomUUID(),
        skillId,
        version,
        input.template,
        input.change_note ?? null,
        JSON.stringify(input.variables ?? {}),
        actor.id,
      ],
    );
    const row = inserted.rows[0]!;
    await appendAudit(client, {
      tenantId: '_platform',
      actorId: actor.id,
      actorRoles: actor.roles,
      action: 'skill_prompt.publish',
      entityType: 'skill_prompt',
      entityId: skillId,
      detail: { version, change_note: input.change_note ?? null },
      via,
    });
    await client.query('COMMIT');
    return {
      version_id: row.version_id,
      skill_id: row.skill_id,
      version: row.version,
      change_note: row.change_note,
      created_by: row.created_by,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
