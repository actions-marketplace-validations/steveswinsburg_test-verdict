import { stripTrailingSlashes } from './crypto.js';
import { mintRepoInstallationToken } from './github-app.js';
import { OidcVerificationError, verifyGitHubOidcToken } from './oidc.js';
import type { BrokerDeps, WorkerEnv } from './types.js';

const DEFAULT_HOMEPAGE = 'https://steveswinsburg.github.io/test-verdict/';

const SECURITY_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function parseAllowlist(raw?: string): Set<string> | null {
  if (!raw || !raw.trim()) return null;
  const items = raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  return items.length > 0 ? new Set(items) : null;
}

function extractBearerToken(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match ? match[1]! : null;
}

/** Create the Cloudflare Worker fetch handler with injectable dependencies for tests. */
export function createHandler(deps: BrokerDeps = {}) {
  return {
    async fetch(request: Request, env: WorkerEnv): Promise<Response> {
      const url = new URL(request.url);

      if (url.pathname === '/health') {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return jsonResponse({ error: 'Method not allowed.' }, 405, { Allow: 'GET, HEAD' });
        }
        return jsonResponse({ ok: true, service: 'test-verdict-app' }, 200);
      }

      if (url.pathname === '/') {
        const target = env.HOMEPAGE_URL?.trim() || DEFAULT_HOMEPAGE;
        return new Response(null, {
          status: 302,
          headers: {
            Location: target,
            ...SECURITY_HEADERS,
          },
        });
      }

      if (url.pathname === '/v1/token') {
        if (request.method !== 'POST') {
          return jsonResponse({ error: 'Method not allowed.' }, 405, { Allow: 'POST' });
        }

        const appId = env.GITHUB_APP_ID?.trim();
        const privateKeyPem = env.GITHUB_APP_PRIVATE_KEY?.trim();
        if (!appId || !privateKeyPem) {
          return jsonResponse({ error: 'Broker is missing GitHub App credentials.' }, 500);
        }

        const bearer = extractBearerToken(request.headers.get('Authorization'));
        if (!bearer) {
          return jsonResponse({ error: 'Missing Authorization Bearer OIDC token.' }, 401);
        }

        if (env.TOKEN_RATE_LIMITER) {
          const clientIp = request.headers.get('CF-Connecting-IP')?.trim() || 'unknown';
          const ipLimit = await env.TOKEN_RATE_LIMITER.limit({ key: `ip:${clientIp}` });
          if (!ipLimit.success) {
            return jsonResponse({ error: 'Rate limit exceeded. Try again shortly.' }, 429, { 'Retry-After': '60' });
          }
        }

        const expectedAudience = stripTrailingSlashes(env.EXPECTED_AUDIENCE?.trim() || url.origin);
        let claims;
        try {
          claims = await verifyGitHubOidcToken(bearer, {
            expectedAudience,
            fetchImpl: deps.fetchImpl,
            nowSec: deps.nowSec?.(),
          });
        } catch (error) {
          if (error instanceof OidcVerificationError) {
            return jsonResponse({ error: error.message }, error.status);
          }
          return jsonResponse({ error: 'Unable to verify OIDC token.' }, 401);
        }

        const allowedOwners = parseAllowlist(env.ALLOWED_OWNERS);
        if (allowedOwners && !allowedOwners.has(claims.owner.toLowerCase())) {
          return jsonResponse({ error: 'Repository owner is not allowed by this broker.' }, 403);
        }

        const allowedRepos = parseAllowlist(env.ALLOWED_REPOS);
        if (allowedRepos && !allowedRepos.has(claims.repository.toLowerCase())) {
          return jsonResponse({ error: 'Repository is not allowed by this broker.' }, 403);
        }

        if (env.TOKEN_RATE_LIMITER) {
          const repoLimit = await env.TOKEN_RATE_LIMITER.limit({ key: `repo:${claims.repository.toLowerCase()}` });
          if (!repoLimit.success) {
            return jsonResponse(
              { error: 'Rate limit exceeded for repository. Try again shortly.' },
              429,
              { 'Retry-After': '60' },
            );
          }
        }

        try {
          const result = await mintRepoInstallationToken({
            owner: claims.owner,
            repo: claims.repo,
            appId,
            privateKeyPem,
            fetchImpl: deps.fetchImpl,
            nowSec: deps.nowSec?.(),
          });

          if (!result.ok) {
            return jsonResponse({ error: result.error }, result.status);
          }

          return jsonResponse(
            {
              token: result.token,
              expires_at: result.expiresAt,
              permissions: result.permissions,
            },
            200,
          );
        } catch {
          return jsonResponse({ error: 'Failed to mint GitHub App installation token.' }, 500);
        }
      }

      return jsonResponse({ error: 'Not found.' }, 404);
    },
  };
}

export default createHandler();
