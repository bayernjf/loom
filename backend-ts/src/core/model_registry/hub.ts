import { readFileSync } from 'node:fs';

import { createFernetCipher } from './crypto.js';

export interface HubModelRecord {
  assignment_id: string;
  alias: string | null;
  role: string;
  model: string;
  api_key_enc: string;
  base_url: string;
  modalities: string[];
  endpoints: Record<string, unknown>;
  adapter: Record<string, unknown> | null;
  pricing: Record<string, unknown> | null;
  is_default: boolean;
  provider: string;
  daily_budget_micros: number | null;
}

export interface HubProjection {
  revision: number;
  models: HubModelRecord[];
}

const KNOWN_PROVIDERS: Record<string, string> = {
  'api.openai.com': 'openai',
  'api.anthropic.com': 'anthropic',
  'api.deepseek.com': 'deepseek',
  'dashscope.aliyuncs.com': 'qwen',
  'open.bigmodel.cn': 'zhipu',
  'api.moonshot.cn': 'moonshot',
  'apihub.agnes-ai.com': 'agnes',
  'ark.cn-beijing.volces.com': 'ark',
};

export function providerFromBaseUrl(baseUrl: string): string {
  let host = baseUrl;
  try {
    host = new URL(baseUrl).hostname || baseUrl;
  } catch {
    host = baseUrl;
  }
  host = host.toLowerCase();
  if (KNOWN_PROVIDERS[host]) return KNOWN_PROVIDERS[host]!;
  const bare = host.replace(/^www\./, '');
  const parts = bare.split('.');
  if (parts.length >= 2) return parts[parts.length - 2]!;
  return bare.split(':')[0]!;
}

export function hubSettings(): { url: string; token: string; cachePath: string } | null {
  const url = (process.env.MODEL_HUB_URL ?? '').trim();
  const token = (process.env.MODEL_HUB_TOKEN ?? '').trim();
  if (!url || !token) return null;
  const cachePath = (process.env.MODEL_HUB_CACHE_PATH ?? '').trim() || './data/model-hub-cache.json';
  return { url: url.replace(/\/+$/, ''), token, cachePath };
}

export function isHubConfigured(): boolean {
  return hubSettings() !== null;
}

let projection: HubProjection | null = null;

export function resetHubProjection(): void {
  projection = null;
}

export function loadProjection(): HubProjection | null {
  return projection ? structuredClone(projection) : null;
}

function readCache(path: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

interface RawModel {
  assignment_id?: unknown;
  alias?: unknown;
  role?: unknown;
  model?: unknown;
  api_key?: unknown;
  base_url?: unknown;
  modalities?: unknown;
  endpoints?: unknown;
  adapter?: unknown;
  pricing?: unknown;
  daily_budget_micros?: unknown;
}

function toProjection(catalog: Record<string, unknown>): HubProjection {
  const rawModels = Array.isArray(catalog.models) ? (catalog.models as RawModel[]) : [];
  const masterKey = (process.env.LOOM_MASTER_KEY ?? '').trim() || undefined;
  const cipher = createFernetCipher(masterKey);
  let defaultAssigned = false;
  const models: HubModelRecord[] = rawModels.map((m) => {
    const rawKey = m.api_key === undefined || m.api_key === null ? '' : String(m.api_key);
    const isPrimary = m.role === 'primary';
    const isDefault = isPrimary && !defaultAssigned;
    if (isDefault) defaultAssigned = true;
    const baseUrl = m.base_url === undefined || m.base_url === null ? '' : String(m.base_url);
    return {
      assignment_id: m.assignment_id === undefined || m.assignment_id === null ? '' : String(m.assignment_id),
      alias: m.alias === undefined || m.alias === null ? null : String(m.alias),
      role: m.role === undefined || m.role === null ? 'primary' : String(m.role),
      model: m.model === undefined || m.model === null ? '' : String(m.model),
      api_key_enc: rawKey ? cipher.encrypt(rawKey) : '',
      base_url: baseUrl,
      modalities: Array.isArray(m.modalities) ? m.modalities.map(String) : [],
      endpoints: m.endpoints && typeof m.endpoints === 'object' ? (m.endpoints as Record<string, unknown>) : {},
      adapter: m.adapter && typeof m.adapter === 'object' ? (m.adapter as Record<string, unknown>) : null,
      pricing: m.pricing && typeof m.pricing === 'object' ? (m.pricing as Record<string, unknown>) : null,
      is_default: isDefault,
      provider: providerFromBaseUrl(baseUrl),
      daily_budget_micros:
        m.daily_budget_micros !== undefined && m.daily_budget_micros !== null
          ? Number(m.daily_budget_micros)
          : null,
    };
  });
  const revision = Number(catalog.revision ?? 0);
  return { revision: Number.isFinite(revision) ? revision : 0, models };
}

export async function syncHubProjection(): Promise<{ revision: number; pulled: number } | null> {
  const settings = hubSettings();
  if (!settings) return null;
  const cached = readCache(settings.cachePath);
  let catalog: Record<string, unknown> | null = cached;
  const headers: Record<string, string> = { Authorization: `Bearer ${settings.token}` };
  if (catalog && catalog.revision !== undefined && catalog.revision !== null) {
    headers['If-None-Match'] = `"${String(catalog.revision)}"`;
  }
  try {
    const response = await fetch(`${settings.url}/pub/v1/models`, { headers });
    if (response.status !== 304 && response.ok) {
      const data = (await response.json()) as Record<string, unknown>;
      if (data && typeof data === 'object') catalog = data;
    }
  } catch {
    // keep cached catalog on transport errors
  }
  if (!catalog) catalog = {};
  projection = toProjection(catalog);
  return { revision: projection.revision, pulled: projection.models.length };
}

export function hubStatus() {
  if (!isHubConfigured()) {
    return { configured: false, disabled: false, revision: null, model_count: 0 };
  }
  const current = loadProjection();
  return {
    configured: true,
    disabled: false,
    revision: current ? current.revision : null,
    model_count: current ? current.models.length : 0,
  };
}
