# AfuCloud

A developer-first cloud platform for storing, processing, managing, and delivering digital assets. Phase 1 focuses on the Images platform, with a full SaaS dashboard, REST API, and Cloudflare R2 object storage.

## Mandatory Afu ecosystem infrastructure rules

Follow the master rules in `attached_assets/Pasted-AFU-ECOSYSTEM-MASTER-DEVELOPMENT-INFRASTRUCTURE-RULES-Y_1791097373465.txt` for backend, Cloudflare, database, storage, API routing, and deployment work. This workspace owns AfuCloud resources only. Before changing shared infrastructure, identify owners, consumers, compatibility requirements, production impact, and rollback; coordinate with affected product owners and do not deploy or decommission an uncertain resource.

For Cloudflare API access, use the `CLOUDFLARE_API_TOKEN` Replit Secret directly; do not use the Replit Cloudflare connector.

## Run & Operate

- `pnpm install --frozen-lockfile` — restore the exact workspace dependencies before validation
- `pnpm run typecheck` — validate DB declarations, frontend, API server, Worker, and scripts
- `pnpm run build` — run the full typecheck and build pipeline
- `pnpm --filter @workspace/afucloud run build` — build the frontend bundle
- `pnpm --filter @workspace/api-server run typecheck` — validate API server changes after `lib/db` changes
- `pnpm --filter @workspace/cf-worker run typecheck` — validate the production Worker
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec

### Local API verification pipeline

The managed `artifacts/api-server: API Server` workflow runs the API build once and
then starts the generated bundle. Restart that workflow after changing API code,
`lib/db` schemas, database environment variables, or dependencies; otherwise the
running process can serve an older bundle than the source tree.

For local login and protected routes, add the Supabase database password as the
Replit Secret `SUPABASE_DB_PASSWORD`. The host, user, port, and database name are
already configured for the API workflow. Do not put this password in source
files or frontend variables.

Development access tokens remain valid across API workflow restarts when the
existing `SESSION_SECRET` is available. The browser refreshes its saved session
on entry to protected pages; refresh sessions roll forward for 30 days. The
sidebar's **Sign out** action revokes that browser session.

Before testing login or protected routes:

1. Confirm the workflow log contains `Server listening` and no startup error.
2. Run `pnpm run typecheck`.
3. Run `pnpm run build`.
4. Smoke-test the local API without real credentials:

```bash
curl -sS -o /tmp/login-400.json -w 'status=%{http_code}\n' \
  -X POST http://127.0.0.1:8080/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  --data '{"email":"","password":""}'
# Expected: status=400

curl -sS -o /tmp/login-401.json -w 'status=%{http_code}\n' \
  -X POST http://127.0.0.1:8080/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  --data '{"email":"smoke-test.invalid@example.invalid","password":"not-a-real-password"}'
# Expected: status=401
```

Never put a real password in shell history, logs, tests, or documentation. The
API returns JSON for unexpected failures, and the login route returns a controlled
503 when the shared authentication database is unavailable.

### Local upload behavior

When Cloudflare R2 credentials are not present in the API workflow, upload URL
generation intentionally returns the local endpoint
`/api/v1/storage/dev-upload/:key`. The API accepts the binary PUT, stores it
under the ignored `.dev-storage/` directory, and serves it back through
`/api/v1/storage/:key`. This fallback is for local preview only; production
uses signed R2 URLs.

After changing storage routes, verify the local binary round trip before testing
the UI: PUT a small fixture to the generated `dev-upload` URL, GET the matching
storage URL, and compare the bytes. A 404 at the PUT stage means the API
workflow is stale or the development handler is missing.

## Runtime Boundary

- Replit is source storage and editing only; no Replit server is part of the AfuCloud runtime.
- The production frontend sends API requests directly to `https://api.afuchat.com`.
- `workers/api-gateway/` is the source for the existing `afu-api` fallback Worker, which dispatches AfuCloud paths to `afucloud-api` through a Cloudflare service binding.
- `artifacts/cf-worker/` is the product API and the only component allowed to access Supabase and R2 for application behavior.
- Do not put AfuCloud secrets, database URLs, or storage credentials in frontend variables.
- Production secrets are stored only in the Cloudflare Worker secret store.

## Infrastructure

- **Database**: Supabase PostgreSQL (project: `rhnsjqqtdzlkvqazfcbg` / afuchat, region: eu-north-1), with shared identities in Supabase's `auth.users`; shared profiles live in `accounts.profiles`, while AfuCloud-owned data lives in the `afucloud` schema. The afuchat project is shared with other Afu products, so AfuCloud must never read or write the `public` schema and must keep its own signup trigger (`afucloud_create_profile`) alongside the project's existing one
- **Object storage**: Cloudflare R2 bucket `afucloud-images`
- **Public URL contract**: images use `https://cdn.afuchat.com/cloud/images/<key>`; video, audio and other library files use their own `https://cdn.afuchat.com/cloud/media/<key>` namespace, so an audio or document link never looks like an image URL; object-storage files use `https://cdn.afuchat.com/cloud/object/<public-key>`. `/cloud/images/*` and `/cloud/media/*` read the same bucket keys (the media-library key), `/cloud/object/*` and the legacy `/cloud/storage/*` alias read `containers/<key>`; never generate, preview, or copy API endpoints as public file URLs.
- **Public CDN**: new AfuCloud assets use `https://cdn.afuchat.com/cloud/*`; the existing `cdn.afuchat.com` root remains attached to its current R2 bucket, and `img.afuchat.com` remains available for previously issued AfuCloud image URLs
- **Image compression**: every image is re-encoded on `confirm-upload`, before its row is confirmed, so a dashboard upload and a raw API upload get identical treatment. Pixel dimensions are never changed: a JPEG is encoded three ways (lossy WebP, JPEG at quality 72, JPEG at quality 60) and the smallest wins, and a PNG, WebP or BMP goes to lossless WebP (which keeps transparency). Only the smaller copy is kept — a file smaller than every re-encode is stored as it arrived. The codec is `@cf-wasm/photon` (WebAssembly) in `lib/hosting-core/src/compress.ts`, run by both the Worker and the Express API; it is bounded to 12 MB and 30 MP per image so one upload cannot exhaust a Worker isolate.
- **Video, audio and oversized-image transcoding**: a Worker cannot run ffmpeg, so a confirmed video or recording — and an image too large for the Worker's own codec (>12 MB, which `compress.ts` stores untouched) — is handed to the runner installed on AfuCloud's own server (`artifacts/build-runner/src/transcode.mjs`, `POST /transcode`). The runner downloads the upload with a short-lived signed URL, re-encodes it — H.264 MP4 at CRF 26 for video with the audio track as AAC 128 kbps, AAC 128 kbps for audio, lossy WebP at quality 75 for an image — at the resolution it arrived with, and writes the result to a separate `-compressed` key with a signed upload URL. It then calls `POST /v1/internal/transcode-callback` (authenticated with the shared runner token) with the measured sizes; the API switches the row over, records `original_size` and `compression` (`mp4`/`m4a`), and only then deletes the upload. A file that does not get smaller is reported as skipped and stays exactly as sent, and an unreachable runner never blocks an upload. Policy lives in `lib/hosting-core/src/transcode.ts`; the runner image installs ffmpeg via `deploy/vps-bootstrap.sh`, so the VPS must be re-bootstrapped for a new runner to serve `/transcode`.
- **Frontend**: Next.js with OpenNext, deployed as a Cloudflare Worker separately from the API
- **Backend**: product API Worker (Hono) in `artifacts/cf-worker/`, behind the shared API gateway in `workers/api-gateway/`
- **API gateway deployment**: `workers/api-gateway/wrangler.toml` must target the live `afu-api` Worker and only its `api.afuchat.com/*` catch-all route; leave the API root and product-specific route owners unchanged. Run `pnpm run test:gateway-routing` before changing dashboard session routing.
- **CDN edge**: `workers/afucloud-cdn/` exclusively serves `cdn.afuchat.com/cloud/*` from `afucloud-images`; do not assign that route to the product API Worker or gateway. The `test:cdn-path-contract` check enforces the route owner and URL formats.

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Hono on Cloudflare Workers
- DB: Supabase PostgreSQL and Auth through the Worker
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec in `lib/api-spec/openapi.yaml`)
- Frontend auth: JWT stored in `localStorage` as `afucloud_token`
- Shared auth: Supabase's `auth.users` is the only identity and credential source for AfuChat, AfuMail, AfuAI, AfuCloud, and AfuAds. Shared profile data lives in `accounts.profiles` keyed by `user_id`; AfuCloud domain tables live under `afucloud.*` and reference `auth.users(id)` directly
- Passwords and identity are managed by Supabase Auth; the Worker never creates a product-specific credential store
- Confirmation emails must link to `https://cloud.afuchat.com/auth/confirm` with Supabase's token hash in the URL fragment; the browser posts that hash to the AfuCloud API Worker for server-side verification. Never use Supabase's `ConfirmationURL` in user-facing email or expose Supabase auth URLs in frontend code.
- The Node API maps Supabase Auth explicitly with `pgSchema("auth")`; do not use an unqualified `users` table for login queries
- Storage: Cloudflare R2 (S3-compatible) with pre-signed PUT URLs

## Where Things Live

- `artifacts/afucloud/` — React frontend (SaaS dashboard)
- `artifacts/cf-worker/` — Cloudflare Worker edge API (production)
- `workers/api-gateway/` — shared public API routing Worker
- `workers/afucloud-cdn/` — AfuCloud-only CDN Worker for `/cloud/*`
- `lib/db/` — Drizzle ORM schema + migrations (source of truth for DB schema)
- `lib/api-spec/` — OpenAPI 3.1 spec (source of truth for API contract)
- `lib/api-zod/` — Zod schemas generated from OpenAPI spec (for API validation)
- `lib/api-client-react/` — React Query hooks generated from OpenAPI spec (for frontend)

## Cloudflare Worker — Deployment

The product API Worker in `artifacts/cf-worker/` uses Hono + Supabase REST + aws4fetch. Public API routing is owned by `workers/api-gateway/`.

### Canonical production deployment

The public host is routed through the shared gateway. AfuCloud remains isolated behind its own product Worker:

- **API gateway:** existing shared Worker `afu-api`, configured in `workers/api-gateway/wrangler.toml`
- **Product API:** `afucloud-api`, configured in `artifacts/cf-worker/wrangler.toml`, called through the gateway's `AFUCLOUD_API` service binding
- **Product paths:** `/afucloud/*` and legacy `/v1/*` both reach `afucloud-api`; `/` and `/healthz` are forwarded for compatibility. More-specific routes for other Afu products remain assigned to their existing Workers.
- **AI gateway:** the Copilot, Deploy Doctor and project starter call Engagera through the `ENGAGERA_AI` service binding (`engagera-api-v2`). A global `fetch` to `api.afuchat.com/v1/ai/*` from inside a Worker on the same zone never reaches Engagera — it answers `522` — so keep the binding in place when changing the AI client.
- **CDN Worker:** `afucloud-cdn`, configured in `workers/afucloud-cdn/wrangler.toml`, handles only `cdn.afuchat.com/cloud/*`
- **CDN compatibility:** keep the existing `cdn.afuchat.com` R2 custom-domain association and all root paths unchanged; keep `img.afuchat.com` active for old image URLs
- **Path guard**: `pnpm run build`, `pnpm run deploy`, and `pnpm run deploy:cdn` run `test:cdn-path-contract`; do not bypass this check when changing public asset URLs or CDN route ownership
- **Database/Auth:** Supabase project `rhnsjqqtdzlkvqazfcbg` (afuchat)

Do not route another Afu product to `afucloud-api`, reassign another product's bucket or root CDN paths, or remove `/v1/*` compatibility. The public API gateway is shared infrastructure; keep its product dispatch explicit and preserve existing callers.

### Production secrets setup (Cloudflare only)

Run from `artifacts/cf-worker/` using a Cloudflare deployment token:

```bash
cd artifacts/cf-worker
npx wrangler secret put JWT_SECRET
npx wrangler secret put SUPABASE_SERVICE_KEY   # service_role key from Supabase dashboard
npx wrangler secret put CLOUDFLARE_R2_SECRET_ACCESS_KEY
```

### Domain registration and Whop checkout

Paid domain registration runs entirely through the production Worker. Before enabling it:

- Configure a Cloudflare billing profile, default payment method, default registrant contact, and accept the domain registration agreement in the Cloudflare dashboard.
- Set `CLOUDFLARE_REGISTRAR_API_TOKEN` as a Worker secret using an account-scoped token with **Registrar Write** permission.
- Set `WHOP_API_KEY` as a Worker secret using a server API key from the existing Whop account.
- The Whop key must allow creating plans and checkout configurations, reading payments, and issuing refunds.
- Set `WHOP_COMPANY_ID` and `WHOP_PRODUCT_ID` as non-secret Worker variables for that same Whop account.
- Optionally set `DOMAIN_REGISTRATION_MARKUP_PERCENT`; it defaults to `20`.

The Replit Whop connector is broker-managed and does not OAuth into an existing Whop account. It cannot be called from the production Cloudflare Worker, so do not use its credentials for this flow. The Worker creates a one-time hosted Whop checkout, verifies payment server-side, rechecks domain availability, and only then submits registration to Cloudflare.

### AfuCloud plans and AfuCloud Hosting (two products)

AfuCloud sells two separate card products in the same Whop account:

- **AfuCloud cloud plans** — `WHOP_PRODUCT_ID` with the monthly `WHOP_PRO_PLAN_ID` ($12) and
  `WHOP_BUSINESS_PLAN_ID` ($39). A cloud plan covers API projects, storage, custom domains and
  AfuChat premium.
- **AfuCloud Hosting** — its own product `WHOP_HOSTING_PRODUCT_ID` with monthly
  `WHOP_HOSTING_STARTER_PLAN_ID` ($3), `WHOP_HOSTING_BUSINESS_PLAN_ID` ($8) and
  `WHOP_HOSTING_AGENCY_PLAN_ID` ($20). The plan catalog in
  `lib/hosting-core/src/hosting-plans.ts` mirrors the Cloud Hosting docs and is exactly what the
  Worker enforces: active sites, custom domains and builds per month.

The hosting identifiers are non-secret Worker variables in `artifacts/cf-worker/wrangler.toml`, and
the code falls back to those same public identifiers when a variable is unset, so a deploy needs only
`WHOP_API_KEY` and `WHOP_COMPANY_ID`.

### Deploy:

```bash
# From artifacts/cf-worker/, deploy the gateway and AfuCloud CDN Worker with:
pnpm exec wrangler deploy --config ../../workers/api-gateway/wrangler.toml
pnpm exec wrangler deploy --config ../../workers/afucloud-cdn/wrangler.toml

# Deploy the product API Worker separately:
pnpm --filter @workspace/cf-worker run deploy
```

Deploy the CDN Worker before changing API responses to its `/cloud/*` URLs. Keep `/v1/*` and `/afucloud/*` covered by the gateway during API route ownership changes.

### Environment variables in `wrangler.toml` (non-secret):

- `SUPABASE_URL` — `https://rhnsjqqtdzlkvqazfcbg.supabase.co`
- `CLOUDFLARE_ACCOUNT_ID` — `42e79186125e8ff83e51f15816e074de`
- `CLOUDFLARE_R2_ACCESS_KEY_ID` — R2 access key ID
- `R2_BUCKET_NAME` — `afucloud-images`
- `R2_PUBLIC_URL` — (optional) public CDN URL

## Architecture Decisions

- API-first design: all behavior defined in `lib/api-spec/openapi.yaml`, code generated from it
- App sessions use AfuCloud access/refresh tokens, but credentials and identity remain in Supabase Auth's `auth.users`; no product schema may add a password or product-specific user table
- The Worker uses Supabase REST and explicitly schema-qualified tables: `accounts.profiles` for shared profile data and `afucloud.*` for AfuCloud domain data
- Production secrets exist only in the Cloudflare Worker secret store; Replit has no production secret dependency
- Supabase Auth owns password verification and password changes; the Worker is the only API layer

## Design

- Cream/warm background (`#FAF8F5`) with flat UI (no shadows)
- Primary: teal (`hsl(173, 70%, 35%)`)
- Fonts: DM Sans (body), Satoshi (display), JetBrains Mono (code)

## User Preferences

- Cream + flat UI aesthetic with advanced UX and layouts
- Production infrastructure secrets are stored in Cloudflare's secret store
- Build as a full SaaS platform (developer-first cloud storage)
