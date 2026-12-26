import type { Pool } from 'pg';

import { AppError } from '../errors.js';

type Queryable = { query: Pool['query'] };

export const CONTENT_GOALS = [
  'ENGAGEMENT',
  'CONVERSION',
  'EDUCATION',
  'TRUST',
  'RETENTION',
] as const;

export const DETECTOR_COMPLIANCE_WORDLIST = 'compliance_wordlist';
const DETECTOR_NAMES = new Set([DETECTOR_COMPLIANCE_WORDLIST, 'logic_ai', 'fit_ai']);
const PREFILTER_RULE_NAMES = new Set([
  'dimension_mutex',
  'market_filter',
  'customer_exclusion',
]);

const KNOB_DEFAULTS: Record<string, number> = {
  'pwc.funnel_batch_limit': 50,
  'pwc.pool_target': 100,
  'pwc.pool_min': 70,
  'pwc.pool_critical': 50,
  'pwc.restock_cooldown_minutes': 5,
  'pwc.default_capacity': 100,
  'pwc.reasonableness_weight': 0.6,
  'pwc.diversity_weight': 0.4,
  'pwc.w_logic': 0.5,
  'pwc.w_fit': 0.5,
  'pwc.category_multiplier': 1,
  'pwc.dup_overlap_line': 0.8,
  'pwc.cooldown_window_days': 7,
  'pwc.cooldown_hits': 3,
  'pwc.cooldown_duration_days': 14,
};

export async function pwcKnob(pool: Queryable, key: string): Promise<number> {
  const result = await pool.query<{ value: unknown }>(
    `SELECT value FROM config_items WHERE key = $1`,
    [key],
  );
  const raw = result.rows[0]?.value;
  if (raw === undefined || raw === null) {
    const fallback = KNOB_DEFAULTS[key];
    if (fallback === undefined) throw new AppError(500, `missing pwc knob ${key}`);
    return fallback;
  }
  return Number(raw);
}

async function orderedSwitches(
  pool: Queryable,
  key: string,
  known: Set<string>,
  fallback: Array<{ name: string; enabled: boolean }>,
): Promise<Array<[string, boolean]>> {
  const result = await pool.query<{ value: unknown }>(
    `SELECT value FROM config_items WHERE key = $1`,
    [key],
  );
  const raw = result.rows[0]?.value ?? fallback;
  if (!Array.isArray(raw)) {
    throw new Error(`config ${key} must be a list of switch objects`);
  }
  const switches: Array<[string, boolean]> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || !('name' in item) || !('enabled' in item)) {
      throw new Error(
        `config ${key} entries must carry name/enabled: ${JSON.stringify(item)}`,
      );
    }
    const name = String((item as { name: unknown }).name);
    if (!known.has(name)) {
      throw new Error(`config ${key} has unknown entry name: '${name}'`);
    }
    switches.push([name, Boolean((item as { enabled: unknown }).enabled)]);
  }
  return switches;
}

export async function pwcDetectors(pool: Queryable): Promise<Array<[string, boolean]>> {
  return orderedSwitches(pool, 'pwc.detectors', DETECTOR_NAMES, [
    { name: 'compliance_wordlist', enabled: true },
    { name: 'logic_ai', enabled: false },
    { name: 'fit_ai', enabled: false },
  ]);
}

export async function pwcPrefilterRules(pool: Queryable): Promise<Array<[string, boolean]>> {
  return orderedSwitches(pool, 'pwc.prefilter_rules', PREFILTER_RULE_NAMES, [
    { name: 'dimension_mutex', enabled: false },
    { name: 'market_filter', enabled: false },
    { name: 'customer_exclusion', enabled: false },
  ]);
}

export function overlapRatio(a: Set<string>, b: Set<string>): number {
  const union = new Set([...a, ...b]);
  if (union.size === 0) return 0;
  let intersection = 0;
  for (const item of a) if (b.has(item)) intersection += 1;
  return intersection / union.size;
}

export interface ScoreOutcome {
  scored: boolean;
  score: number | null;
  detail: Record<string, unknown>;
  needsManualGate: boolean;
}

export async function scoreCombo(
  pool: Queryable,
  input: {
    logic: number | null;
    fit: number | null;
    maxPoolOverlap: number;
  },
): Promise<ScoreOutcome> {
  const wLogic = await pwcKnob(pool, 'pwc.w_logic');
  const wFit = await pwcKnob(pool, 'pwc.w_fit');
  const categoryMultiplier = await pwcKnob(pool, 'pwc.category_multiplier');
  if (input.logic === null || input.fit === null) {
    return {
      scored: false,
      score: null,
      needsManualGate: true,
      detail: {
        logic: input.logic === null ? '—' : input.logic,
        fit: input.fit === null ? '—' : input.fit,
        diversity: 1 - input.maxPoolOverlap,
        category_multiplier: categoryMultiplier,
        w_logic: wLogic,
        w_fit: wFit,
      },
    };
  }
  const reasonableness = input.logic * wLogic + input.fit * wFit;
  const diversity = 1 - input.maxPoolOverlap;
  const score =
    (reasonableness * (await pwcKnob(pool, 'pwc.reasonableness_weight')) +
      diversity * (await pwcKnob(pool, 'pwc.diversity_weight'))) *
    categoryMultiplier;
  return {
    scored: true,
    score,
    needsManualGate: false,
    detail: {
      logic: input.logic,
      fit: input.fit,
      reasonableness,
      diversity,
      category_multiplier: categoryMultiplier,
      w_logic: wLogic,
      w_fit: wFit,
    },
  };
}

export function goalsIntersect(pwcGoals: unknown, requestedGoals: string[] | null): boolean {
  if (!requestedGoals || requestedGoals.length === 0) return true;
  const goals = Array.isArray(pwcGoals) ? pwcGoals.map(String) : [];
  return goals.some((goal) => requestedGoals.includes(goal));
}

export async function poolHealth(pool: Queryable, readyCount: number): Promise<string> {
  const critical = await pwcKnob(pool, 'pwc.pool_critical');
  const min = await pwcKnob(pool, 'pwc.pool_min');
  const target = await pwcKnob(pool, 'pwc.pool_target');
  if (readyCount < critical) return 'critical';
  if (readyCount < min) return 'low';
  if (readyCount < target) return 'healthy_below_target';
  return 'target';
}
