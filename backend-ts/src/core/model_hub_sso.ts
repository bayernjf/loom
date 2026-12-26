import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import type { ModelHubSsoConfig } from '../config.js';
import type { Actor } from './config_center.js';

export const SESSION_COOKIE = 'loom_hub_session';
export const STATE_COOKIE = 'loom_hub_state';
export const STATE_TTL_SECONDS = 300;
export const SESSION_TTL_SECONDS = 12 * 3600;

export interface SessionClaims {
  sub: string;
  email: string;
  org: string;
  exp: number;
}

export interface PkcePair {
  verifier: string;
  challenge: string;
}

export function sign(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

export function encodeSession(claims: SessionClaims, secret: string): string {
  const body = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

export function decodeSession(raw: string | null | undefined, secret: string | null | undefined): SessionClaims | null {
  if (!raw || !secret || !raw.includes('.')) return null;
  const index = raw.lastIndexOf('.');
  const body = raw.slice(0, index);
  const signature = raw.slice(index + 1);
  const expected = sign(body, secret);
  const actualBuf = Buffer.from(signature, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) return null;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return null;
  const record = claims as Record<string, unknown>;
  if (typeof record.exp !== 'number' || !Number.isInteger(record.exp)) return null;
  if (record.exp <= Math.floor(Date.now() / 1000)) return null;
  return {
    sub: typeof record.sub === 'string' ? record.sub : '',
    email: typeof record.email === 'string' ? record.email : '',
    org: typeof record.org === 'string' ? record.org : '',
    exp: record.exp,
  };
}

export function createPkcePair(): PkcePair {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return { verifier, challenge };
}

export function ssoEnabled(config: ModelHubSsoConfig): boolean {
  return config.enabled && Boolean(config.projectToken);
}

export function hubSsoActor(raw: string | null | undefined, config: ModelHubSsoConfig): Actor | null {
  if (!config.enabled) return null;
  if (config.roles.length === 0) return null;
  if (!config.sessionSecret) return null;
  const claims = decodeSession(raw, config.sessionSecret);
  if (!claims || !claims.sub) return null;
  return { id: `model-hub:${claims.sub}`, roles: [...config.roles] };
}

export function authorizeUrl(
  config: ModelHubSsoConfig,
  state: string,
  codeChallenge: string,
  browser: boolean,
): string {
  const hubUrl = (browser && config.hubPublicUrl ? config.hubPublicUrl : config.hubUrl).replace(/\/+$/, '');
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: `${config.publicUrl.replace(/\/+$/, '')}/api/auth/model-hub/callback`,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  return `${hubUrl}/auth/authorize?${params.toString()}`;
}

export class ModelHubAuthError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super('model-hub code exchange failed');
    this.name = 'ModelHubAuthError';
  }
}

export async function exchangeCode(
  config: ModelHubSsoConfig,
  code: string,
  verifier: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<{ user: Record<string, unknown>; org: Record<string, unknown> }> {
  const body: Record<string, unknown> = {
    code,
    redirect_uri: `${config.publicUrl.replace(/\/+$/, '')}/api/auth/model-hub/callback`,
  };
  if (verifier) body.code_verifier = verifier;
  let status = 0;
  let payload: unknown = null;
  try {
    const response = await fetchImpl(`${config.hubUrl.replace(/\/+$/, '')}/pub/v1/auth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.projectToken}`,
      },
      body: JSON.stringify(body),
    });
    status = response.status;
    const text = await response.text();
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
  } catch (error) {
    throw new ModelHubAuthError('code_exchange_failed', 0);
  }
  if (status !== 200 || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
    const errorObj = record?.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : null;
    const codeName = typeof errorObj?.code === 'string' ? errorObj.code : 'code_exchange_failed';
    throw new ModelHubAuthError(codeName, status);
  }
  const data = payload as Record<string, unknown>;
  const user = data.user && typeof data.user === 'object' ? (data.user as Record<string, unknown>) : {};
  const org = data.org && typeof data.org === 'object' ? (data.org as Record<string, unknown>) : {};
  return { user, org };
}

export function parseCookies(header: string | undefined | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    if (!name || name in cookies) continue;
    cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

export interface StatePayload {
  state: string;
  verifier: string;
  exp: number;
}

export function encodeState(payload: StatePayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeState(raw: string | null | undefined): StatePayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.state !== 'string' || typeof record.verifier !== 'string') return null;
    if (typeof record.exp !== 'number' || !Number.isInteger(record.exp)) return null;
    return { state: record.state, verifier: record.verifier, exp: record.exp };
  } catch {
    return null;
  }
}
