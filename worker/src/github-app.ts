import { importAppPrivateKey, signAppJwt } from './crypto.js';

const GITHUB_API_BASE = 'https://api.github.com';
const USER_AGENT = 'test-verdict-app-broker';

export interface MintTokenOptions {
  owner: string;
  repo: string;
  appId: string;
  privateKeyPem: string;
  fetchImpl?: typeof fetch;
  nowSec?: number;
}

export type MintTokenResult =
  | {
      ok: true;
      token: string;
      expiresAt: string;
      permissions: Record<string, string>;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

function githubHeaders(bearer: string): Record<string, string> {
  return {
    Authorization: `Bearer ${bearer}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': USER_AGENT,
  };
}

/**
 * Look up the repository's GitHub App installation and mint a single-repo
 * installation access token scoped strictly to `pull_requests: write`.
 */
export async function mintRepoInstallationToken(options: MintTokenOptions): Promise<MintTokenResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const privateKey = await importAppPrivateKey(options.privateKeyPem);
  const appJwt = await signAppJwt(options.appId, privateKey, options.nowSec);

  const installUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/installation`;
  const installRes = await fetchImpl(installUrl, {
    method: 'GET',
    headers: githubHeaders(appJwt),
  });

  if (installRes.status === 404) {
    return {
      ok: false,
      status: 404,
      error: 'Test Verdict GitHub App is not installed on this repository.',
    };
  }

  if (!installRes.ok) {
    return {
      ok: false,
      status: 502,
      error: `Failed to look up GitHub App installation (HTTP ${installRes.status}).`,
    };
  }

  const installData = (await installRes.json()) as { id?: number };
  if (typeof installData.id !== 'number') {
    return {
      ok: false,
      status: 502,
      error: 'GitHub App installation response did not include an installation id.',
    };
  }

  const tokenUrl = `${GITHUB_API_BASE}/app/installations/${installData.id}/access_tokens`;
  const tokenRes = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: {
      ...githubHeaders(appJwt),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      repositories: [options.repo],
      permissions: {
        pull_requests: 'write',
      },
    }),
  });

  if (!tokenRes.ok) {
    return {
      ok: false,
      status: tokenRes.status === 422 ? 403 : 502,
      error: `Failed to mint installation token (HTTP ${tokenRes.status}).`,
    };
  }

  const tokenData = (await tokenRes.json()) as {
    token?: string;
    expires_at?: string;
    permissions?: Record<string, string>;
  };
  if (typeof tokenData.token !== 'string' || !tokenData.token) {
    return {
      ok: false,
      status: 502,
      error: 'GitHub App access token response was missing a token.',
    };
  }

  return {
    ok: true,
    token: tokenData.token,
    expiresAt: tokenData.expires_at ?? '',
    permissions: tokenData.permissions ?? { pull_requests: 'write' },
  };
}
