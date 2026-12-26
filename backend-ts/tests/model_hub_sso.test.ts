import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadConfig, type ModelHubSsoConfig } from '../src/config.js';
import {
  SESSION_COOKIE,
  STATE_COOKIE,
  decodeSession,
  decodeState,
  encodeSession,
  encodeState,
  hubSsoActor,
} from '../src/core/model_hub_sso.js';

const baseModelHub: ModelHubSsoConfig = {
  enabled: true,
  hubUrl: 'http://hub.internal:8791',
  hubPublicUrl: 'https://hub.example.com',
  projectToken: 'project-token',
  clientId: 'loom',
  publicUrl: 'https://loom.example.com',
  sessionSecret: 's3cret',
  roles: ['platform_admin'],
};

describe('model-hub SSO session helpers', () => {
  it('roundtrips and rejects tampered, wrong-secret and expired sessions', () => {
    const claims = {
      sub: 'usr_1',
      email: 'a@b.c',
      org: 'org_1',
      exp: Math.floor(Date.now() / 1000) + 60,
    };
    const token = encodeSession(claims, 'secret');
    expect(decodeSession(token, 'secret')).toEqual(claims);
    expect(decodeSession(`${token.slice(0, -2)}AA`, 'secret')).toBeNull();
    expect(decodeSession(token, 'other')).toBeNull();
    expect(decodeSession(encodeSession({ ...claims, exp: 1 }, 'secret'), 'secret')).toBeNull();
  });

  it('maps a valid hub session cookie to an internal actor', () => {
    const raw = encodeSession(
      { sub: 'usr_1', email: 'a@b.c', org: 'org_1', exp: Math.floor(Date.now() / 1000) + 60 },
      's3cret',
    );
    expect(hubSsoActor(raw, baseModelHub)).toEqual({
      id: 'model-hub:usr_1',
      roles: ['platform_admin'],
    });
    expect(hubSsoActor(raw, { ...baseModelHub, enabled: false })).toBeNull();
    expect(hubSsoActor(raw, { ...baseModelHub, roles: [] })).toBeNull();
    expect(hubSsoActor(raw, { ...baseModelHub, sessionSecret: '' })).toBeNull();
    expect(hubSsoActor(raw, { ...baseModelHub, sessionSecret: 'wrong' })).toBeNull();
  });
});

describe('model-hub SSO routes', () => {
  const pool = new Pool({ connectionString: loadConfig().databaseDsn });
  const disabledApp = buildApp({ pool, staffAuthEnabled: false });
  let app: FastifyInstance;
  let staffApp: FastifyInstance;
  let opsHubApp: FastifyInstance;

  beforeAll(async () => {
    await disabledApp.ready();
    const fetchStub: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'http://hub.internal:8791/pub/v1/auth/token') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        if (body.code === 'bad-code') {
          return new Response(JSON.stringify({ error: { code: 'invalid_grant' } }), { status: 400 });
        }
        return new Response(
          JSON.stringify({
            access_token: 'at',
            refresh_token: 'rt',
            expires_in: 3600,
            user: { id: 'usr_1', email: 'a@b.c' },
            org: { id: 'org_1' },
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    };
    app = buildApp({
      pool,
      staffAuthEnabled: false,
      modelHub: baseModelHub,
      modelHubFetch: fetchStub,
    });
    staffApp = buildApp({
      pool,
      staffAuthEnabled: true,
      modelHub: baseModelHub,
    });
    opsHubApp = buildApp({
      pool,
      staffAuthEnabled: true,
      modelHub: { ...baseModelHub, roles: ['operations'] },
    });
    await app.ready();
    await staffApp.ready();
    await opsHubApp.ready();
  });

  afterAll(async () => {
    await app?.close();
    await staffApp?.close();
    await opsHubApp?.close();
    await disabledApp?.close();
    await pool.end();
  });

  it('returns 404 when SSO is not configured, except logout', async () => {
    for (const url of [
      '/api/auth/model-hub/login',
      '/api/auth/model-hub/callback?code=x&state=y',
      '/api/auth/model-hub/me',
    ]) {
      const response = await disabledApp.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ detail: 'model-hub SSO is not configured' });
    }
    const logout = await disabledApp.inject({ method: 'POST', url: '/api/auth/model-hub/logout' });
    expect(logout.statusCode).toBe(200);
    expect(logout.json()).toEqual({ ok: true });
    expect(String(logout.headers['set-cookie'])).toContain(`${SESSION_COOKIE}=;`);
  });

  it('starts login with PKCE authorize redirect and state cookie', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/auth/model-hub/login' });
    expect(response.statusCode).toBe(302);
    const location = new URL(String(response.headers.location));
    expect(`${location.origin}${location.pathname}`).toBe('https://hub.example.com/auth/authorize');
    expect(location.searchParams.get('client_id')).toBe('loom');
    expect(location.searchParams.get('redirect_uri')).toBe(
      'https://loom.example.com/api/auth/model-hub/callback',
    );
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('code_challenge')).toBeTruthy();
    const state = location.searchParams.get('state');
    expect(state).toBeTruthy();
    const setCookie = String(response.headers['set-cookie']);
    expect(setCookie).toContain(`${STATE_COOKIE}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Path=/api/auth/model-hub');
    const cookieValue = setCookie.split(';')[0]?.split('=')[1] ?? '';
    const stored = decodeState(cookieValue);
    expect(stored?.state).toBe(state);
    expect(stored?.verifier).toBeTruthy();
  });

  it('rejects callback with missing or mismatched state', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/auth/model-hub/callback?code=code-1&state=state-1',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ detail: 'invalid SSO state; start the sign-in again' });
    expect(String(response.headers['set-cookie'])).toContain(`${STATE_COOKIE}=;`);
  });

  it('exchanges code, sets signed session cookie and serves /me', async () => {
    const state = 'state-1';
    const statePayload = encodeState({
      state,
      verifier: 'verifier-1',
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    const callback = await app.inject({
      method: 'GET',
      url: `/api/auth/model-hub/callback?code=code-1&state=${state}`,
      headers: { cookie: `${STATE_COOKIE}=${statePayload}` },
    });
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe('/');
    const setCookies = ([] as string[]).concat(callback.headers['set-cookie'] ?? []);
    const sessionSetCookie = setCookies.find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`));
    expect(sessionSetCookie).toBeTruthy();
    const sessionValue = String(sessionSetCookie).split(';')[0]?.split('=')[1] ?? '';
    const claims = decodeSession(sessionValue, 's3cret');
    expect(claims).toMatchObject({ sub: 'usr_1', email: 'a@b.c', org: 'org_1' });

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/model-hub/me',
      headers: { cookie: `${SESSION_COOKIE}=${sessionValue}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({ user: { id: 'usr_1', email: 'a@b.c' }, org: { id: 'org_1' } });

    const anonymous = await app.inject({ method: 'GET', url: '/api/auth/model-hub/me' });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.json()).toEqual({ detail: 'not signed in' });

    const logout = await app.inject({ method: 'POST', url: '/api/auth/model-hub/logout' });
    expect(logout.statusCode).toBe(200);
    expect(String(logout.headers['set-cookie'])).toContain(`${SESSION_COOKIE}=;`);
  });

  it('returns 502 with upstream error code when code exchange fails', async () => {
    const state = 'state-bad';
    const statePayload = encodeState({
      state,
      verifier: 'verifier-1',
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    const response = await app.inject({
      method: 'GET',
      url: `/api/auth/model-hub/callback?code=bad-code&state=${state}`,
      headers: { cookie: `${STATE_COOKIE}=${statePayload}` },
    });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({ detail: 'model-hub sign-in failed', code: 'invalid_grant' });
  });

  it('treats a valid hub cookie as verified staff when staff auth is enabled', async () => {
    const raw = encodeSession(
      { sub: 'usr_9', email: 'x@y.z', org: 'org_9', exp: Math.floor(Date.now() / 1000) + 60 },
      's3cret',
    );
    const response = await staffApp.inject({
      method: 'GET',
      url: '/api/admin/config?actor_id=ignored&roles=platform_admin',
      headers: { cookie: `${SESSION_COOKIE}=${raw}` },
    });
    expect(response.statusCode).toBe(200);
    expect(Array.isArray(response.json())).toBe(true);

    const forbidden = await opsHubApp.inject({
      method: 'GET',
      url: '/api/admin/config?actor_id=ignored&roles=platform_admin',
      headers: { cookie: `${SESSION_COOKIE}=${raw}` },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({ detail: 'requires one of roles: platform_admin' });
  });
});
