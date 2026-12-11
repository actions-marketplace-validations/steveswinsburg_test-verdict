import { stripTrailingSlashes } from '../core/path-normalizer.js';

export type UseAppMode = 'auto' | 'true' | 'false';

export interface ResolveAppTokenOptions {
  appUrl: string;
  useApp: UseAppMode;
  getIdToken: (audience: string) => Promise<string>;
  fetchImpl?: typeof fetch;
}

export interface ResolveAppTokenResult {
  token?: string;
  warning?: string;
  info?: string;
}

/** Validate the `use-app` action input (`auto`, `true`, or `false`). */
export function parseUseAppMode(raw: string): UseAppMode {
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized === 'auto') return 'auto';
  if (normalized === 'true' || normalized === 'false') return normalized;
  throw new Error(`Input "use-app" must be "auto", "true", or "false", got "${raw}"`);
}

/**
 * Exchange a GitHub Actions OIDC JWT for a single-repository GitHub App
 * installation token via the Cloudflare Worker broker.
 */
export async function resolveAppToken(options: ResolveAppTokenOptions): Promise<ResolveAppTokenResult> {
  const trimmedUrl = options.appUrl.trim();
  if (options.useApp === 'false' || !trimmedUrl) {
    return {};
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmedUrl);
  } catch {
    return {
      warning: `Invalid "app-url" (${trimmedUrl}); falling back to github-token.`,
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      warning: `Refusing to send GitHub OIDC token to non-HTTPS "app-url" (${trimmedUrl}); falling back to github-token.`,
    };
  }

  let oidcToken: string;
  try {
    oidcToken = await options.getIdToken(parsed.origin);
  } catch (error) {
    const msg = `Unable to obtain GitHub Actions OIDC token (ensure "id-token: write" is granted on non-fork PRs): ${error instanceof Error ? error.message : String(error)}`;
    return options.useApp === 'true' ? { warning: msg } : { info: `${msg}; falling back to github-token.` };
  }

  const endpoint = `${stripTrailingSlashes(trimmedUrl)}/v1/token`;
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const init: RequestInit = {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${oidcToken}`,
        Accept: 'application/json',
      },
      ...(typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? { signal: AbortSignal.timeout(10_000) } : {}),
    };

    const response = await fetchImpl(endpoint, init);
    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const errPayload = (await response.json()) as { error?: string };
        if (typeof errPayload.error === 'string' && errPayload.error.trim()) {
          detail = errPayload.error;
        }
      } catch {}

      if (response.status === 404 && options.useApp === 'auto') {
        return {
          info: `Test Verdict GitHub App broker returned 404 (${detail}); falling back to github-token.`,
        };
      }
      return {
        warning: `GitHub App token broker rejected request (${detail}); falling back to github-token.`,
      };
    }

    const body = (await response.json()) as { token?: unknown };
    if (typeof body.token !== 'string' || !body.token.trim()) {
      return {
        warning: 'GitHub App token broker returned an empty token; falling back to github-token.',
      };
    }

    return { token: body.token };
  } catch (error) {
    return {
      warning: `Failed to contact GitHub App token broker: ${error instanceof Error ? error.message : String(error)}; falling back to github-token.`,
    };
  }
}

/** Immediately revoke an installation token when the Action step finishes. */
export async function revokeInstallationToken(token: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!token) return;
  try {
    await fetchImpl('https://api.github.com/installation/token', {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'test-verdict-action',
      },
      ...(typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? { signal: AbortSignal.timeout(5_000) } : {}),
    });
  } catch {
    // Best-effort revocation; never fail the Action over cleanup.
  }
}
