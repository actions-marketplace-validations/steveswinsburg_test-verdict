export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface WorkerEnv {
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  EXPECTED_AUDIENCE?: string;
  ALLOWED_OWNERS?: string;
  ALLOWED_REPOS?: string;
  HOMEPAGE_URL?: string;
  TOKEN_RATE_LIMITER?: RateLimiter;
}

export interface OidcClaims {
  owner: string;
  repo: string;
  repository: string;
  eventName: string;
  ref?: string;
  sha?: string;
  runId?: string;
}

export interface JwksKey {
  kid?: string;
  kty?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

export interface JwksDocument {
  keys?: JwksKey[];
}

export interface BrokerDeps {
  fetchImpl?: typeof fetch;
  nowSec?: () => number;
}
