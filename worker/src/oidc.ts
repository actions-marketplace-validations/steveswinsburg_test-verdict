import { base64UrlDecode, stripTrailingSlashes } from './crypto.js';
import type { JwksDocument, JwksKey, OidcClaims } from './types.js';

export const GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
export const GITHUB_OIDC_JWKS_URL = 'https://token.actions.githubusercontent.com/.well-known/jwks';

const ALLOWED_EVENTS = new Set(['pull_request', 'pull_request_target', 'merge_group']);
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CLOCK_SKEW_SEC = 30;
const JWKS_TTL_MS = 60 * 60 * 1000;

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

interface CachedJwks {
  keys: JwksKey[];
  fetchedAtMs: number;
}

let jwksCache: CachedJwks | null = null;

export class OidcVerificationError extends Error {
  readonly status: 401 | 403;

  constructor(message: string, status: 401 | 403 = 401) {
    super(message);
    this.name = 'OidcVerificationError';
    this.status = status;
  }
}

/** Clear the in-memory JWKS cache (used in unit tests). */
export function clearJwksCache(): void {
  jwksCache = null;
}

function decodeJsonSegment<T>(segment: string, label: string): T {
  try {
    const bytes = base64UrlDecode(segment);
    const parsed: unknown = JSON.parse(textDecoder.decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Not a JSON object');
    }
    return parsed as T;
  } catch {
    throw new OidcVerificationError(`Malformed OIDC JWT ${label}.`, 401);
  }
}

async function fetchJwksKeys(fetchImpl: typeof fetch, forceRefresh: boolean): Promise<JwksKey[]> {
  const nowMs = Date.now();
  if (!forceRefresh && jwksCache && nowMs - jwksCache.fetchedAtMs < JWKS_TTL_MS) {
    return jwksCache.keys;
  }

  const init: RequestInit = {
    headers: { Accept: 'application/json' },
    ...(typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? { signal: AbortSignal.timeout(5000) } : {}),
  };

  const res = await fetchImpl(GITHUB_OIDC_JWKS_URL, init);
  if (!res.ok) {
    throw new OidcVerificationError(`Unable to fetch GitHub OIDC JWKS (HTTP ${res.status}).`, 401);
  }

  const doc = (await res.json()) as JwksDocument;
  const keys = Array.isArray(doc.keys) ? doc.keys : [];
  jwksCache = { keys, fetchedAtMs: nowMs };
  return keys;
}

async function getJwkByKid(kid: string, fetchImpl: typeof fetch): Promise<JwksKey> {
  const cached = await fetchJwksKeys(fetchImpl, false);
  const match = cached.find((k) => k.kid === kid && k.kty === 'RSA');
  if (match) return match;

  // Refresh once in case GitHub rotated signing keys
  const refreshed = await fetchJwksKeys(fetchImpl, true);
  const refreshedMatch = refreshed.find((k) => k.kid === kid && k.kty === 'RSA');
  if (!refreshedMatch) {
    throw new OidcVerificationError('OIDC signing key was not found in GitHub JWKS.', 401);
  }
  return refreshedMatch;
}

function normalizeAudience(value: string): string {
  return stripTrailingSlashes(value.trim());
}

function audienceMatches(audClaim: unknown, expectedAudience: string): boolean {
  const target = normalizeAudience(expectedAudience);
  if (typeof audClaim === 'string') {
    return normalizeAudience(audClaim) === target;
  }
  if (Array.isArray(audClaim)) {
    return audClaim.some((item) => typeof item === 'string' && normalizeAudience(item) === target);
  }
  return false;
}

export interface VerifyOidcOptions {
  expectedAudience: string;
  fetchImpl?: typeof fetch;
  nowSec?: number;
}

/** Verify a GitHub Actions OIDC JWT signature and extract repository/event claims. */
export async function verifyGitHubOidcToken(token: string, options: VerifyOidcOptions): Promise<OidcClaims> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);

  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new OidcVerificationError('Malformed OIDC bearer token.', 401);
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  const header = decodeJsonSegment<{ alg?: unknown; kid?: unknown }>(headerSeg, 'header');
  if (header.alg !== 'RS256') {
    throw new OidcVerificationError('Unsupported OIDC JWT algorithm.', 401);
  }
  if (typeof header.kid !== 'string' || !header.kid.trim()) {
    throw new OidcVerificationError('OIDC JWT header is missing key id.', 401);
  }

  const jwk = await getJwkByKid(header.kid, fetchImpl);
  let cryptoKey: CryptoKey;
  try {
    cryptoKey = await crypto.subtle.importKey(
      'jwk',
      {
        kty: jwk.kty,
        n: jwk.n,
        e: jwk.e,
        alg: 'RS256',
        ext: true,
      },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
  } catch {
    throw new OidcVerificationError('Invalid RSA public key in GitHub JWKS.', 401);
  }

  const sigBytes = new Uint8Array(base64UrlDecode(sigSeg)).buffer;
  const verified = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    sigBytes,
    textEncoder.encode(`${headerSeg}.${payloadSeg}`),
  );
  if (!verified) {
    throw new OidcVerificationError('Invalid OIDC JWT signature.', 401);
  }

  const claims = decodeJsonSegment<Record<string, unknown>>(payloadSeg, 'payload');

  if (claims.iss !== GITHUB_OIDC_ISSUER) {
    throw new OidcVerificationError('Untrusted OIDC issuer.', 401);
  }
  if (!audienceMatches(claims.aud, options.expectedAudience)) {
    throw new OidcVerificationError('OIDC audience does not match this broker.', 401);
  }
  if (typeof claims.exp !== 'number' || nowSec > claims.exp + CLOCK_SKEW_SEC) {
    throw new OidcVerificationError('OIDC token has expired.', 401);
  }
  if (typeof claims.nbf === 'number' && nowSec + CLOCK_SKEW_SEC < claims.nbf) {
    throw new OidcVerificationError('OIDC token is not yet valid.', 401);
  }

  const repository = typeof claims.repository === 'string' ? claims.repository.trim() : '';
  if (!REPO_RE.test(repository)) {
    throw new OidcVerificationError('OIDC token is missing a valid repository claim.', 401);
  }

  const [owner, repo] = repository.split('/') as [string, string];
  if (typeof claims.repository_owner === 'string' && claims.repository_owner !== owner) {
    throw new OidcVerificationError('OIDC repository_owner does not match repository claim.', 401);
  }

  const eventName = typeof claims.event_name === 'string' ? claims.event_name.trim() : '';
  if (!ALLOWED_EVENTS.has(eventName)) {
    throw new OidcVerificationError(`OIDC event "${eventName || 'unknown'}" is not permitted for PR tokens.`, 403);
  }

  return {
    owner,
    repo,
    repository,
    eventName,
    ref: typeof claims.ref === 'string' ? claims.ref : undefined,
    sha: typeof claims.sha === 'string' ? claims.sha : undefined,
    runId: typeof claims.run_id === 'string' ? claims.run_id : undefined,
  };
}
