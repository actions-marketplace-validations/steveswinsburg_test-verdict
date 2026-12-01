import { describe, expect, it, vi } from 'vitest';
import { parseUseAppMode, resolveAppToken, revokeInstallationToken } from '../../src/github/app-token.js';

describe('GitHub App OIDC token client', () => {
  it('validates use-app modes', () => {
    expect(parseUseAppMode('')).toBe('auto');
    expect(parseUseAppMode('auto')).toBe('auto');
    expect(parseUseAppMode('TRUE')).toBe('true');
    expect(parseUseAppMode(' false ')).toBe('false');
    expect(() => parseUseAppMode('maybe')).toThrow(/use-app/);
  });

  it('exchanges an OIDC token with the Worker origin as audience', async () => {
    const getIdToken = vi.fn().mockResolvedValue('oidc.jwt.token');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ token: 'ghs_app_token_123' }), { status: 200 }),
    );

    const res = await resolveAppToken({
      appUrl: 'https://test-verdict-app.workers.dev/',
      useApp: 'auto',
      getIdToken,
      fetchImpl: fetchMock as typeof fetch,
    });

    expect(res).toEqual({ token: 'ghs_app_token_123' });
    expect(getIdToken).toHaveBeenCalledWith('https://test-verdict-app.workers.dev');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://test-verdict-app.workers.dev/v1/token',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer oidc.jwt.token',
        }),
      }),
    );
  });

  it('rejects non-HTTPS app-url and respects use-app=false', async () => {
    const getIdToken = vi.fn();

    const disabled = await resolveAppToken({
      appUrl: 'https://test-verdict-app.workers.dev',
      useApp: 'false',
      getIdToken,
    });
    expect(disabled).toEqual({});
    expect(getIdToken).not.toHaveBeenCalled();

    const insecure = await resolveAppToken({
      appUrl: 'http://test-verdict-app.workers.dev',
      useApp: 'auto',
      getIdToken,
    });
    expect(insecure.token).toBeUndefined();
    expect(insecure.warning).toContain('non-HTTPS');
    expect(getIdToken).not.toHaveBeenCalled();
  });

  it('distinguishes auto vs true severity on missing OIDC and 404 uninstalled responses', async () => {
    const failingOidc = vi.fn().mockRejectedValue(new Error('Unable to get ACTIONS_ID_TOKEN_REQUEST_URL'));

    const autoMissingOidc = await resolveAppToken({
      appUrl: 'https://broker.example.com',
      useApp: 'auto',
      getIdToken: failingOidc,
    });
    expect(autoMissingOidc.warning).toBeUndefined();
    expect(autoMissingOidc.info).toContain('falling back to github-token');

    const strictMissingOidc = await resolveAppToken({
      appUrl: 'https://broker.example.com',
      useApp: 'true',
      getIdToken: failingOidc,
    });
    expect(strictMissingOidc.warning).toContain('id-token: write');

    const fetch404 = vi.fn(async () => new Response(JSON.stringify({ error: 'App not installed' }), { status: 404 }));
    const auto404 = await resolveAppToken({
      appUrl: 'https://broker.example.com',
      useApp: 'auto',
      getIdToken: vi.fn().mockResolvedValue('oidc.jwt'),
      fetchImpl: fetch404 as typeof fetch,
    });
    expect(auto404.warning).toBeUndefined();
    expect(auto404.info).toContain('404');

    const strict404 = await resolveAppToken({
      appUrl: 'https://broker.example.com',
      useApp: 'true',
      getIdToken: vi.fn().mockResolvedValue('oidc.jwt'),
      fetchImpl: fetch404 as typeof fetch,
    });
    expect(strict404.warning).toContain('App not installed');
  });

  it('revokes installation token and ignores cleanup errors', async () => {
    const fetchOk = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    await revokeInstallationToken('ghs_temp', fetchOk as typeof fetch);
    expect(fetchOk).toHaveBeenCalledWith(
      'https://api.github.com/installation/token',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer ghs_temp',
        }),
      }),
    );

    const fetchErr = vi.fn().mockRejectedValue(new Error('network error'));
    await expect(revokeInstallationToken('ghs_temp', fetchErr as typeof fetch)).resolves.toBeUndefined();
  });
});
