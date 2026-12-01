import { createPrivateKey } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { base64UrlDecode, base64UrlEncode } from '../../worker/src/crypto.js';
import { createHandler } from '../../worker/src/index.js';
import { clearJwksCache, GITHUB_OIDC_ISSUER, GITHUB_OIDC_JWKS_URL } from '../../worker/src/oidc.js';
import type { WorkerEnv } from '../../worker/src/types.js';

const encoder = new TextEncoder();

async function generateRsaPair() {
  return crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
}

function toPem(der: ArrayBuffer, label: string): string {
  const b64 = Buffer.from(der).toString('base64');
  const lines = b64.match(/.{1,64}/g) ?? [b64];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

async function signJwt(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const h = base64UrlEncode(JSON.stringify(header));
  const p = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${h}.${p}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, encoder.encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

async function verifyJwtWithSpki(jwt: string, spkiDer: ArrayBuffer): Promise<{ header: Record<string, unknown>; payload: Record<string, unknown> }> {
  const [h, p, s] = jwt.split('.');
  const publicKey = await crypto.subtle.importKey(
    'spki',
    spkiDer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    publicKey,
    new Uint8Array(base64UrlDecode(s!)).buffer,
    encoder.encode(`${h}.${p}`),
  );
  expect(ok).toBe(true);
  return {
    header: JSON.parse(Buffer.from(base64UrlDecode(h!)).toString('utf8')) as Record<string, unknown>,
    payload: JSON.parse(Buffer.from(base64UrlDecode(p!)).toString('utf8')) as Record<string, unknown>,
  };
}

describe('Cloudflare Worker GitHub App OIDC token broker', () => {
  beforeEach(() => {
    clearJwksCache();
  });

  async function createFixtures() {
    const oidcPair = await generateRsaPair();
    const oidcPublicJwk = (await crypto.subtle.exportKey('jwk', oidcPair.publicKey)) as Record<string, unknown>;

    const appPair = await generateRsaPair();
    const appPkcs8Der = await crypto.subtle.exportKey('pkcs8', appPair.privateKey);
    const appSpkiDer = await crypto.subtle.exportKey('spki', appPair.publicKey);
    const appPkcs8Pem = toPem(appPkcs8Der, 'PRIVATE KEY');

    // Also produce a PKCS#1 RSA PRIVATE KEY PEM (GitHub App settings download format)
    const pkcs1Pem = createPrivateKey({
      key: Buffer.from(appPkcs8Der),
      format: 'der',
      type: 'pkcs8',
    }).export({ format: 'pem', type: 'pkcs1' }) as string;

    const nowSec = 1_750_000_000;
    const brokerOrigin = 'https://test-verdict-app.example.workers.dev';

    const makeOidcJwt = (overrides: Record<string, unknown> = {}, headerOverrides: Record<string, unknown> = {}) =>
      signJwt(
        oidcPair.privateKey,
        { alg: 'RS256', typ: 'JWT', kid: 'oidc-key-1', ...headerOverrides },
        {
          iss: GITHUB_OIDC_ISSUER,
          aud: brokerOrigin,
          exp: nowSec + 300,
          nbf: nowSec - 10,
          repository: 'acme/web',
          repository_owner: 'acme',
          event_name: 'pull_request',
          ref: 'refs/pull/42/merge',
          ...overrides,
        },
      );

    return { oidcPair, oidcPublicJwk, appPkcs8Pem, pkcs1Pem, appSpkiDer, nowSec, brokerOrigin, makeOidcJwt };
  }

  it('verifies OIDC JWT, mints single-repo pull_requests:write token, and sets security headers', async () => {
    const { oidcPublicJwk, appPkcs8Pem, appSpkiDer, nowSec, brokerOrigin, makeOidcJwt } = await createFixtures();
    const oidcToken = await makeOidcJwt();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === GITHUB_OIDC_JWKS_URL) {
        return new Response(
          JSON.stringify({ keys: [{ ...oidcPublicJwk, kid: 'oidc-key-1', kty: 'RSA', alg: 'RS256' }] }),
          { status: 200 },
        );
      }
      if (url === 'https://api.github.com/repos/acme/web/installation') {
        const auth = (init?.headers as Record<string, string>).Authorization ?? '';
        const appJwt = auth.replace(/^Bearer\s+/, '');
        const verified = await verifyJwtWithSpki(appJwt, appSpkiDer);
        expect(verified.payload.iss).toBe('987654');
        return new Response(JSON.stringify({ id: 555 }), { status: 200 });
      }
      if (url === 'https://api.github.com/app/installations/555/access_tokens') {
        const reqBody = JSON.parse(String(init?.body)) as { repositories: string[]; permissions: Record<string, string> };
        expect(reqBody).toEqual({
          repositories: ['web'],
          permissions: { pull_requests: 'write' },
        });
        return new Response(
          JSON.stringify({
            token: 'ghs_single_repo_token',
            expires_at: '2026-12-02T09:00:00Z',
            permissions: { pull_requests: 'write' },
          }),
          { status: 201 },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const handler = createHandler({ fetchImpl: fetchMock as typeof fetch, nowSec: () => nowSec });
    const env: WorkerEnv = {
      GITHUB_APP_ID: '987654',
      GITHUB_APP_PRIVATE_KEY: appPkcs8Pem,
    };

    const res = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${oidcToken}` },
      }),
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    const json = (await res.json()) as { token: string; expires_at: string; permissions: Record<string, string> };
    expect(json).toEqual({
      token: 'ghs_single_repo_token',
      expires_at: '2026-12-02T09:00:00Z',
      permissions: { pull_requests: 'write' },
    });
  });

  it('supports PKCS#1 BEGIN RSA PRIVATE KEY PEMs downloaded directly from GitHub', async () => {
    const { oidcPublicJwk, pkcs1Pem, appSpkiDer, nowSec, brokerOrigin, makeOidcJwt } = await createFixtures();
    const oidcToken = await makeOidcJwt();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === GITHUB_OIDC_JWKS_URL) {
        return new Response(
          JSON.stringify({ keys: [{ ...oidcPublicJwk, kid: 'oidc-key-1', kty: 'RSA', alg: 'RS256' }] }),
          { status: 200 },
        );
      }
      if (url === 'https://api.github.com/repos/acme/web/installation') {
        const appJwt = ((init?.headers as Record<string, string>).Authorization ?? '').replace(/^Bearer\s+/, '');
        await verifyJwtWithSpki(appJwt, appSpkiDer);
        return new Response(JSON.stringify({ id: 777 }), { status: 200 });
      }
      if (url === 'https://api.github.com/app/installations/777/access_tokens') {
        return new Response(JSON.stringify({ token: 'ghs_pkcs1_ok', expires_at: '2026-12-02T09:00:00Z' }), { status: 201 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const handler = createHandler({ fetchImpl: fetchMock as typeof fetch, nowSec: () => nowSec });
    const res = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${oidcToken}` },
      }),
      {
        GITHUB_APP_ID: '12345',
        GITHUB_APP_PRIVATE_KEY: pkcs1Pem,
      },
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as { token: string };
    expect(json.token).toBe('ghs_pkcs1_ok');
  });

  it('rejects missing auth, tampered signatures, alg:none, expired tokens, wrong issuer/audience, and non-PR events', async () => {
    const { oidcPublicJwk, appPkcs8Pem, nowSec, brokerOrigin, makeOidcJwt } = await createFixtures();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === GITHUB_OIDC_JWKS_URL) {
        return new Response(
          JSON.stringify({ keys: [{ ...oidcPublicJwk, kid: 'oidc-key-1', kty: 'RSA', alg: 'RS256' }] }),
          { status: 200 },
        );
      }
      throw new Error(`GitHub API should not be called on rejected OIDC token: ${url}`);
    });

    const handler = createHandler({ fetchImpl: fetchMock as typeof fetch, nowSec: () => nowSec });
    const env: WorkerEnv = { GITHUB_APP_ID: '987654', GITHUB_APP_PRIVATE_KEY: appPkcs8Pem };

    // Missing Authorization header
    const missingAuth = await handler.fetch(new Request(`${brokerOrigin}/v1/token`, { method: 'POST' }), env);
    expect(missingAuth.status).toBe(401);

    // Tampered signature
    const valid = await makeOidcJwt();
    const [h, p, s] = valid.split('.');
    const tampered = `${h}.${p}.${s!.slice(0, -2)}AA`;
    const tamperedRes = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, { method: 'POST', headers: { Authorization: `Bearer ${tampered}` } }),
      env,
    );
    expect(tamperedRes.status).toBe(401);

    // alg: none
    const algNone = `${base64UrlEncode(JSON.stringify({ alg: 'none', kid: 'oidc-key-1' }))}.${p}.sig`;
    const algNoneRes = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, { method: 'POST', headers: { Authorization: `Bearer ${algNone}` } }),
      env,
    );
    expect(algNoneRes.status).toBe(401);

    // Expired
    const expired = await makeOidcJwt({ exp: nowSec - 120 });
    const expiredRes = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, { method: 'POST', headers: { Authorization: `Bearer ${expired}` } }),
      env,
    );
    expect(expiredRes.status).toBe(401);

    // Wrong issuer
    const wrongIss = await makeOidcJwt({ iss: 'https://evil.example.com' });
    const wrongIssRes = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, { method: 'POST', headers: { Authorization: `Bearer ${wrongIss}` } }),
      env,
    );
    expect(wrongIssRes.status).toBe(401);

    // Wrong audience
    const wrongAud = await makeOidcJwt({ aud: 'https://other-worker.workers.dev' });
    const wrongAudRes = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, { method: 'POST', headers: { Authorization: `Bearer ${wrongAud}` } }),
      env,
    );
    expect(wrongAudRes.status).toBe(401);

    // Disallowed event (push)
    const pushEvent = await makeOidcJwt({ event_name: 'push' });
    const pushRes = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, { method: 'POST', headers: { Authorization: `Bearer ${pushEvent}` } }),
      env,
    );
    expect(pushRes.status).toBe(403);
  });

  it('enforces ALLOWED_OWNERS / ALLOWED_REPOS, maps 404 uninstalled apps, and serves health + redirect routes', async () => {
    const { oidcPublicJwk, appPkcs8Pem, nowSec, brokerOrigin, makeOidcJwt } = await createFixtures();
    const oidcToken = await makeOidcJwt();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === GITHUB_OIDC_JWKS_URL) {
        return new Response(
          JSON.stringify({ keys: [{ ...oidcPublicJwk, kid: 'oidc-key-1', kty: 'RSA', alg: 'RS256' }] }),
          { status: 200 },
        );
      }
      if (url === 'https://api.github.com/repos/acme/web/installation') {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const handler = createHandler({ fetchImpl: fetchMock as typeof fetch, nowSec: () => nowSec });

    // Health and root redirect
    const health = await handler.fetch(new Request(`${brokerOrigin}/health`), {});
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, service: 'test-verdict-app' });

    const root = await handler.fetch(new Request(`${brokerOrigin}/`), { HOMEPAGE_URL: 'https://example.com/docs' });
    expect(root.status).toBe(302);
    expect(root.headers.get('Location')).toBe('https://example.com/docs');

    const wrongMethod = await handler.fetch(new Request(`${brokerOrigin}/v1/token`, { method: 'GET' }), {});
    expect(wrongMethod.status).toBe(405);

    // Owner allowlist blocks acme
    const blockedOwner = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, { method: 'POST', headers: { Authorization: `Bearer ${oidcToken}` } }),
      { GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: appPkcs8Pem, ALLOWED_OWNERS: 'other-org' },
    );
    expect(blockedOwner.status).toBe(403);

    // Repo allowlist blocks acme/web when only acme/api is listed
    const blockedRepo = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, { method: 'POST', headers: { Authorization: `Bearer ${oidcToken}` } }),
      { GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: appPkcs8Pem, ALLOWED_REPOS: 'acme/api' },
    );
    expect(blockedRepo.status).toBe(403);

    // Uninstalled repo returns 404
    const notInstalled = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, { method: 'POST', headers: { Authorization: `Bearer ${oidcToken}` } }),
      { GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: appPkcs8Pem, ALLOWED_REPOS: 'acme/web' },
    );
    expect(notInstalled.status).toBe(404);
  });

  it('enforces per-IP and per-repo rate limits via TOKEN_RATE_LIMITER', async () => {
    const { oidcPublicJwk, appPkcs8Pem, nowSec, brokerOrigin, makeOidcJwt } = await createFixtures();
    const oidcToken = await makeOidcJwt();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === GITHUB_OIDC_JWKS_URL) {
        return new Response(
          JSON.stringify({ keys: [{ ...oidcPublicJwk, kid: 'oidc-key-1', kty: 'RSA', alg: 'RS256' }] }),
          { status: 200 },
        );
      }
      throw new Error(`GitHub API should not be called when rate-limited: ${url}`);
    });

    const handler = createHandler({ fetchImpl: fetchMock as typeof fetch, nowSec: () => nowSec });

    // 1. Per-IP rate limit rejects before calling JWKS or GitHub API
    const ipLimiter = { limit: vi.fn().mockResolvedValue({ success: false }) };
    const ipLimited = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${oidcToken}`, 'CF-Connecting-IP': '203.0.113.10' },
      }),
      { GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: appPkcs8Pem, TOKEN_RATE_LIMITER: ipLimiter },
    );
    expect(ipLimited.status).toBe(429);
    expect(ipLimited.headers.get('Retry-After')).toBe('60');
    expect(ipLimiter.limit).toHaveBeenCalledWith({ key: 'ip:203.0.113.10' });
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Per-repo rate limit rejects after OIDC verification and before GitHub App API
    const repoLimiter = {
      limit: vi.fn(async ({ key }: { key: string }) => ({ success: !key.startsWith('repo:') })),
    };
    const repoLimited = await handler.fetch(
      new Request(`${brokerOrigin}/v1/token`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${oidcToken}`, 'CF-Connecting-IP': '203.0.113.10' },
      }),
      { GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: appPkcs8Pem, TOKEN_RATE_LIMITER: repoLimiter },
    );
    expect(repoLimited.status).toBe(429);
    expect(repoLimited.headers.get('Retry-After')).toBe('60');
    expect(repoLimiter.limit).toHaveBeenCalledWith({ key: 'ip:203.0.113.10' });
    expect(repoLimiter.limit).toHaveBeenCalledWith({ key: 'repo:acme/web' });
  });
});
