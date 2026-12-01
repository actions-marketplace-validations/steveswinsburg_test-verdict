# Test Verdict Public GitHub App Token Broker (Cloudflare Worker)

This directory contains a zero-dependency Cloudflare Worker that exchanges a signed GitHub Actions OIDC JWT (`core.getIDToken`) for a single-repository GitHub App installation access token scoped strictly to `pull_requests: write`.

Having this source code public is safe by design:

- **No secrets live in this repository.** `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` live exclusively in Cloudflare Worker encrypted secrets (`wrangler secret put`).
- **Authentication is cryptographic, not a shared secret.** Every request to `POST /v1/token` must present a GitHub Actions OIDC JWT signed by GitHub (`https://token.actions.githubusercontent.com/.well-known/jwks`), matching the Worker's `EXPECTED_AUDIENCE` (its origin) and restricted to pull request events (`pull_request`, `pull_request_target`, `merge_group`).
- **Least-privilege tokens with immediate revocation.** The Worker asks GitHub for a token restricted to the single calling repository and `pull_requests: write`. The Test Verdict Action masks the token via `core.setSecret`, posts the sticky PR comment, and immediately revokes the token (`DELETE /installation/token`) in a `finally` block.

## 1. Create the Public GitHub App

1. Open GitHub **Settings -> Developer settings -> GitHub Apps -> New GitHub App**.
2. Fill in the app details:
   - **GitHub App name**: `Test Verdict` (or `test-verdict-ci`).
   - **Homepage URL**: `https://steveswinsburg.github.io/test-verdict/`.
   - **Webhook**: Uncheck **Active** (no webhook endpoint is needed).
3. Under **Permissions -> Repository permissions**, grant only:
   - **Pull requests**: `Read and write`
4. Under **Where can this GitHub App be installed?**, choose **Any account** (public app) or **Only on this account** (private/org self-hosted broker).
5. Create the app, note the **App ID**, and click **Generate a private key** to download the `.pem` file (both PKCS#1 `RSA PRIVATE KEY` and PKCS#8 `PRIVATE KEY` PEMs are supported natively).

## 2. Configure Secrets and Deploy to Cloudflare Workers

```bash
cd worker
npm install
npx wrangler login

# Set encrypted secrets in Cloudflare (never committed to git)
npx wrangler secret put GITHUB_APP_ID
npx wrangler secret put GITHUB_APP_PRIVATE_KEY < ~/Downloads/your-app.private-key.pem

# Deploy the Worker
npx wrangler deploy
```

Note the deployed `https://...workers.dev` URL (or custom domain). If you put a custom domain or route in front of the Worker, set `EXPECTED_AUDIENCE` in [wrangler.toml](wrangler.toml) to that public origin (`https://...`) so OIDC audience checks match what workflows request.

Optional access controls in [wrangler.toml](wrangler.toml):

- `ALLOWED_OWNERS`: Comma-separated GitHub orgs/users allowed to exchange tokens (leave unset for a public app).
- `ALLOWED_REPOS`: Comma-separated `owner/repo` list for strict allowlisting.

## 3. Recommended Cloudflare Edge Hardening

In the Cloudflare Dashboard for your Worker / custom domain, consider adding a WAF Rate Limiting rule on `/v1/token` (for example, 60 requests per minute per IP) to prevent unauthenticated flood traffic from hitting GitHub's JWKS or API endpoints.

## 4. Enable in Workflows (or Set as Default)

Workflows can pass the Worker URL directly:

```yaml
permissions:
  contents: read
  id-token: write

steps:
  - uses: actions/checkout@v4
    with:
      persist-credentials: false
  - run: npm test -- --coverage
  - uses: steveswinsburg/test-verdict@v0
    with:
      files: coverage/lcov.info
      app-url: https://test-verdict-app.your-subdomain.workers.dev
```

Once your production Worker URL is live, you can optionally set it as the default value for `app-url` in [../action.yml](../action.yml) and rebuild `dist/` (`npm run build`).
