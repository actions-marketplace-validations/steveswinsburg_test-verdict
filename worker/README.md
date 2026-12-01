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

Note the deployed URL (`https://test-verdict-app.steve-swinsburg.workers.dev` in the default config). If you attach a custom domain or route in front of the Worker, update `EXPECTED_AUDIENCE` in [wrangler.toml](wrangler.toml) to that public origin (`https://...`) so OIDC audience checks match what workflows request.

Optional access controls in [wrangler.toml](wrangler.toml):

- `ALLOWED_OWNERS`: Comma-separated GitHub orgs/users allowed to exchange tokens (leave unset for a public app).
- `ALLOWED_REPOS`: Comma-separated `owner/repo` list for strict allowlisting.

## 3. Built-in Rate Limiting

[wrangler.toml](wrangler.toml) binds Cloudflare's native Workers Rate Limiting API (`[[ratelimits]]`, `TOKEN_RATE_LIMITER`) with a limit of `60` requests per `60` seconds. [src/index.ts](src/index.ts) enforces it on `POST /v1/token` both per client IP (`ip:<CF-Connecting-IP>`, before OIDC verification) and per repository (`repo:<owner/repo>`, after OIDC verification), returning HTTP `429` with `Retry-After: 60`. This works directly on `workers.dev` with no paid WAF zone required.

## 4. Enable in Workflows

Because `https://test-verdict-app.steve-swinsburg.workers.dev` is configured as the default `app-url` in [../action.yml](../action.yml), workflows that install the GitHub App only need `id-token: write` (or can override `app-url` for a self-hosted broker, or set `use-app: false` to opt out):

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
```
