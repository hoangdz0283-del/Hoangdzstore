# Cloudflare Worker + D1 cutover

Production uses the request path **Cloudflare Pages → TypeScript Worker API →
D1 (`hoangdzstore-db`)**. `backend/` contains a separate or legacy FastAPI/MySQL
system; current production use of that backend has not been verified. The
Worker's configured URL is
`https://hoangdz-store-api.hoangdz0283.workers.dev`, and the Pages site is
`https://hoangdzstore.pages.dev`. Local source/configuration must not be treated
as proof that the same Worker version or Pages Functions are deployed.

## What is implemented

- Worker routes compatible with the current login, profile, checkout, order,
  Admin product/customer/order, and chatbot UI APIs.
- Server-side role checks, exact-origin CORS, prepared D1 statements, auth
  throttling, JWT HS256, one-time checkout keys, and conditional stock updates.
- D1 schema for products, users, orders, order items, reset tokens, and auth
  rate-limit state.
- A read-only MySQL export that emits SQLite/D1 SQL outside the project folder.
- A one-time reset-token tool for the existing account if legacy bcrypt
  verification exceeds the Cloudflare Free CPU budget.
- The product catalog still loads from `data/products.json`; after configuring a
  Worker URL, live product prices and inventory are refreshed from D1 while local
  product-ID image paths remain authoritative.
- An opt-in chatbot fallback that searches active D1 products and answers the
  configured FAQ. Authenticated order lookup is restricted to the order owner.
- A backend-only AI adapter using the Workers AI binding. No API key or AI call
  is exposed to the browser.
- Synthetic Demo analytics stored in an in-memory R2-shaped adapter. It creates
  150 generated users and 500 JSONL events across 90 days; it never binds to or
  writes to an R2 bucket.
- Admin-only synthetic analytics reporting for 24 hours, 7 days, and 90 days.
  Demo orders and products are generated labels/events and are not read from D1.

The production Worker config uses `ANALYTICS_MODE=demo` and has no R2 binding.
No R2 bucket or customer analytics data is needed. The dashboard labels the
report **SYNTHETIC DEMO DATA**. The production Admin check still reads the
signed-in account role from D1.

## Local checks

From `D:\Hoangdz-STORE` in PowerShell:

```powershell
npm install
npm run typecheck
npm run test:api
npm run pages:build
```

## Local DEMO checkout and virtual tracking

The card checkout, shipping quote, and tracking controls are enabled only when
`DEMO_CHECKOUT_MODE=true`. That flag is present in `wrangler.dev.jsonc` and
`wrangler.test.jsonc`, and is intentionally absent from production
`wrangler.jsonc`. The feature uses the existing `/api/orders/` checkout flow
with local D1; it does not use a payment provider, call a carrier, or write to
R2. Existing non-demo orders keep their current schema and API behavior.

Migrations `0002` and `0003` add only demo/shipping/tracking fields. Existing
orders are preserved; legacy demo tracking is mapped to the four supported
states, while legacy milestones without recorded timestamps remain explicitly
undated. Run migrations against the local D1 only:

```powershell
npx wrangler d1 migrations apply hoangdzstore-local --local --config wrangler.dev.jsonc
npx wrangler d1 execute hoangdzstore-local --local --config wrangler.dev.jsonc --command "INSERT INTO products (name, category, price, image, badge, brand, description, stock, specifications, is_active) SELECT 'Synthetic Demo Checkout Item', 'demo', 120000, 'assets/images/placeholders/unavailable.svg', 'DEMO', 'Synthetic', 'Local-only synthetic product for checkout verification.', 10, '{}', 1 WHERE NOT EXISTS (SELECT 1 FROM products WHERE name = 'Synthetic Demo Checkout Item' AND brand = 'Synthetic')"
npm run dev:api:demo
```

Before starting the Worker, copy `.dev.vars.example` to `.dev.vars` and replace
`SECRET_KEY` with a random value of at least 32 characters. The product seed
above is synthetic and targets local D1 only; it is safe to omit if a suitable
local test product already exists.

For the complete local FraudGuard AI stack, use the repository-root launcher:

```powershell
.\start-local.ps1
```

Local checkout offers COD and manual bank transfer. VNPAY Sandbox appears only
when the Worker has valid merchant credentials and a public HTTPS IPN URL. The
customer is redirected to VNPAY's hosted payment page; this store does not
collect card details or bank OTPs. Only a signed IPN can confirm a VNPAY
transaction. The local example configuration keeps VNPAY disabled. See
[PAYMENT_SETUP.md](./PAYMENT_SETUP.md) for setup and current limitations. The
Worker calculates final prices and shipping fees.

The launcher builds Pages at port 5501, starts Worker/D1 at 8787 and the
FraudGuard stack (PostgreSQL, Neo4j, GraphSAGE API, Mailpit), then verifies
database/model/integration readiness and UTF-8 responses for both `/` and
`/admin`.

Tracking lookup requires the signed-in order owner. Admin order-status updates
use `PATCH /api/orders/admin/:id/status`, enforce sequential transitions, and
write the order change and its audit event in one D1 batch. The older tracking
route delegates to the same transition logic. Customer order details and
tracking lookup return history only after verifying ownership; Admin details
include the actor, event description, and recorded time. Existing orders are
not backfilled: an order without history reports that earlier status changes
were not recorded, while its actual `created_at` remains the placement time.
Payment status remains independent. VNPAY orders can only be marked paid by a
verified IPN; Admin cannot override the gateway result.

Migration `0004_order_status_history.sql` creates the status-event table and
index without modifying existing orders. Read-only production verification
confirmed that `0001` and `0004` are recorded in `d1_migrations` and that
`order_status_history` exists. Migrations `0002` and `0003` are still pending;
they add demo checkout/tracking columns and must not be applied just to enable
order history. No migration or production write was performed in the current
audit. The Worker source tolerates the absence of the optional `0002`/`0003`
columns, but production Worker version compatibility has not been verified.
After separate approval, deploy only reviewed Worker/Pages assets. Build Pages
into a clean staging directory outside the repository and, only after approval,
deploy that directory with
`npx wrangler pages deploy <staging-directory> --project-name=hoangdzstore --branch=main`.
The workspace includes `functions/_middleware.js`; its production packaging
and execution are unverified. Do not deploy from the repository root or assume
the Pages build script includes Functions. Do not apply migrations, deploy, or
connect local demo flows to production as part of verification.

For manual local API work, copy `.dev.vars.example` to `.dev.vars`, replace
`SECRET_KEY` with a random value of at least 32 characters, then run:

```powershell
npm run d1:local:migrate
npm run dev:api
```

`wrangler.jsonc` points to the existing remote D1 database `hoangdzstore-db`
with binding `DB`. The initial schema migration is already applied remotely.
The `d1:local:migrate` script targets only Wrangler's local D1 database.
`npm run test:api` uses `wrangler.test.jsonc`, an isolated local D1/R2
configuration that does not initialize the production AI binding.

## Isolated DEV targets

The DEV Worker and Pages configurations are
`wrangler.remote-dev.draft.jsonc` and `wrangler.pages-dev.jsonc`. The Worker
draft pins account `090a4b255a234c5553fc945c6ad236ff`; the Pages deploy helper
uses the same account through `CLOUDFLARE_ACCOUNT_ID` in a temporary directory.
The Worker draft intentionally keeps an invalid D1 ID until the DEV database
exists and its ID is verified. The Worker preflight rejects the placeholder,
the production D1 ID, extra resource bindings, non-demo variables, or any
account other than the pinned account.

After confirming billing and the $0/month gate, use only
`npm run d1:migrate:dev`, `npm run deploy:api:dev`, and
`npm run pages:deploy:dev` for remote DEV actions. These commands target the
named DEV D1, Worker config, and Pages project respectively. They do not verify
billing; do not run them until account billing/overage and resource quotas are
verified. `npm run deploy:api` uses the production `wrangler.jsonc` and is not
a DEV deployment command. No remote resource, migration, or deployment is
authorized by this documentation.

Create the Pages project separately as `hoangdzstore-dev`, and set a unique
DEV-only `SECRET_KEY` with Wrangler using `wrangler.remote-dev.draft.jsonc`
before enabling authentication. Never reuse the production secret. The Pages
CLI rejects a custom config path, so `pages:deploy:dev` invokes
`scripts/deploy_pages_dev.mjs`, which copies only the Pages config into an
isolated temporary working directory; it does not load `wrangler.jsonc`.

## B4-B6 configuration

The synthetic analytics Demo requires no R2 bucket and no Workers AI model.
Deployment still requires owner approval; enabling AI remains optional and
requires confirming account access and quota first.

### Synthetic Demo analytics

For the dashboard demo, run `npm run dev:api:demo`. It explicitly runs
Wrangler with `--local` and `wrangler.dev.jsonc`, uses a local D1 database, and
sets `ANALYTICS_MODE=demo`. Production `wrangler.jsonc` uses the same mode and
does not declare an R2 binding. Demo Storage simulates R2-style `put`, `get`,
`list`, cursors, JSONL objects, and injected errors entirely in memory. Each
report is synthesized from 150 generated anonymous users and 500 events across
90 days. Its event types include page views, product views, searches, cart
additions, checkout starts, orders, and chatbot interactions.

The Demo endpoint has separate 24h, 7d, and 90d windows. The Admin API still
requires a valid Admin user in D1; synthetic identities, events, product names,
and orders are never inserted into D1 or mixed with real order data. The
dashboard explicitly shows **SYNTHETIC DEMO DATA**. Visitor event intake is
rejected while Demo mode is active. No R2 bucket is configured, required, or
contacted.

For a local frontend, build with `npm run pages:build` and serve `dist/` at
`http://localhost:5500`:

```powershell
npm run pages:build
python -m http.server 5500 --directory dist
```

`js/config.js` selects the local Worker only for `localhost` and
`127.0.0.1`; public hostnames continue to select the production Worker URL. The
local API needs a private `.dev.vars` signing key and a prepared local D1 schema
with an authorized Admin. This work did not run migrations or create an Admin.
`wrangler.dev.jsonc` and `.dev.vars.example` allow exactly
`http://localhost:5500` and `http://127.0.0.1:5500`; the production
`wrangler.jsonc` keeps only `https://hoangdzstore.pages.dev`.

The Demo Storage adapter keeps JSONL objects under R2-shaped date/hour keys in
memory only. Generated records contain no email, phone, passwords, tokens,
payment data, customer IDs, or real order details. `npm run test:api` uses an
isolated test environment; any local storage fixtures are not connected to a
Cloudflare R2 bucket.

### Workers AI chatbot

The `AI` binding is declared in `wrangler.jsonc`. The Worker is the only
component that can invoke Workers AI; the browser never calls an AI endpoint
directly. There is no OpenAI-compatible provider, API key, or external AI
service in this implementation.

`AI_PROVIDER=workers-ai` and
`AI_MODEL=@cf/aisingapore/gemma-sea-lion-v4-27b-it` are present in the current
`wrangler.jsonc` source. This does not prove that the production Worker uses
those values or that the account can access the model. Account plan, quota, and
possible cost are unverified; no inference was run in this audit. Verify
account access and billing before any deployment or inference. The Worker
source retains FAQ/D1 fallback handling when AI is unavailable.

Before enabling inference, check the Workers AI model catalog and current
usage/billing in the Cloudflare dashboard, then confirm the account plan and
whether invoking the configured model could incur charges. The current source
already includes the model name; do not deploy or invoke it until the owner
approves the account/billing risk. Keep `AI_PROVIDER=workers-ai` and the
existing `AI` binding. No API key or secret is required.

Product name, current price, stock, description, and structured specifications
are searched and rendered from D1. For recommendations, AI receives a bounded
list of D1 candidates and may return only candidate product IDs; the Worker
validates those IDs and renders all product facts from D1. Price/specification
questions, policies, and order lookups stay on deterministic D1/FAQ or
authenticated owner-scoped paths. Unspecified warranty, shipping, and return
terms are explicitly reported as not configured.

A chatbot request is limited to 1,200 characters, sends a single user turn
without history, caps output at 180 tokens (80 for product selection), and
aborts after 8 seconds. AI timeout, quota, model, invalid-output, and provider
errors fall back to FAQ/D1. The browser does not call Workers AI. The input
remains available when AI is unconfigured. Tests mock the Workers AI binding;
they do not call a real model.

### Admin analytics

`GET /api/admin/analytics?range=24h|7d|90d` requires an Admin bearer token; the
Worker returns 403 to a customer. Time bounds are rolling durations and display
groups use `Asia/Ho_Chi_Minh`. The endpoint lists at most 500 R2 objects per
request, returns only anonymized event summaries and a continuation cursor, and
reads order timestamps/counts from D1 with a 1,000-row cap for the chart series.
The response includes `data_mode`; the dashboard labels Demo, local R2 test, or
production R2/D1 data instead of presenting generated events as customer
activity. Demo order counts come only from synthetic `order_created` events and
never query production D1 orders.
The dashboard's **Tải thêm dữ liệu** button continues R2 pagination. It displays
visits, active users, product views, searches, cart additions, D1 orders, and
chatbot interactions in the chart. Empty ranges render zeroes instead of sample
data, and the dashboard warns if the D1 chart series reaches its 1,000-row cap.
The anonymous event intake endpoint is separate; only the Admin report API is
restricted to Admin users.

The `users.role` column defaults to `customer`, registration explicitly writes
`customer`, and every Admin route verifies the signed-in user's current database
role on the backend. No Admin account is created automatically. If the owner
later approves initial Admin provisioning, they must privately identify one
specific account and authorize a single conditional role update for that ID;
verify exactly one row changed, then have that user sign in again. Never
promote accounts in bulk or expose account identifiers in public logs. No role
change was made during this work.

## Existing remote D1

The remote D1 database is named `hoangdzstore-db` and uses Worker binding `DB`.
Read-only production checks confirmed `0001_initial.sql` and
`0004_order_status_history.sql` in `d1_migrations`; `0002` and `0003` remain
pending. Do not create another database, rerun `0001`, or apply pending
migrations without explicit approval and a schema/dependency review. This D1 is
separate from the legacy MySQL database named `hoangdz_store`; MySQL is not a
verified synchronized backup of D1.

## Export and import the existing MySQL data

The exporter reads only the MySQL source database `hoangdz_store` using the
connection settings already in `backend/.env`; it starts a MySQL read-only
transaction and sends no data-changing SQL. Its destination is the separate
Cloudflare D1 database `hoangdzstore-db`. It exports the four existing tables
with IDs, password hashes, timestamps, JSON specifications, order states, and
foreign keys. Output contains customer data and password hashes, so it refuses
paths inside the repository.

```powershell
$privateDir = Join-Path $env:USERPROFILE "hoangdz-store-private"
$exportFile = Join-Path $privateDir "hoangdz_store_mysql_export.sql"
& .\backend\.venv\Scripts\python.exe .\scripts\export_mysql_to_d1.py --output $exportFile
```

Review only the printed record counts. Do not open the SQL in a shared editor,
commit it, copy it into `dist/`, or upload it to GitHub. Before importing, use
read-only count queries to confirm the four application tables in the already
migrated D1 are empty; stop if any contain rows. Import exactly once:

```powershell
wrangler d1 execute hoangdzstore-db --remote --file $exportFile
```

Verify counts without printing customer rows or hashes:

```powershell
wrangler d1 execute hoangdzstore-db --remote --command "SELECT 'products' AS table_name, COUNT(*) AS row_count FROM products UNION ALL SELECT 'users', COUNT(*) FROM users UNION ALL SELECT 'orders', COUNT(*) FROM orders UNION ALL SELECT 'order_items', COUNT(*) FROM order_items"
wrangler d1 execute hoangdzstore-db --remote --command "SELECT id, status, payment_status FROM orders WHERE id = 2"
```

Earlier audit notes recorded 34 products, 1 user, 2 orders, and 2 order items;
these are historical counts, not a current production check. Keep the original
MySQL database as a separate legacy source, not as a verified offline backup of
D1. Do not rerun an import into a non-empty D1 database: inserts intentionally
fail on duplicate IDs rather than overwrite data.

The only existing MySQL account is ID 1 with role `customer`; the source has no
Admin account. No role is changed by the importer. After confirming that this
account belongs to the store owner, the owner must explicitly grant Admin in D1
before using the dashboard:

```powershell
wrangler d1 execute hoangdzstore-db --remote --command "UPDATE users SET role='admin' WHERE id=1 AND role='customer'"
```

This is a D1-only account-role change; it does not modify MySQL. Do not run it
until the account owner has been verified.

The export file is sensitive and should be retained only as long as needed for a
verified migration. Delete only the exact private export file when finished.

## Secrets, Worker URL, and Pages

For a new environment only, create a random JWT signing key and set it as a Worker
secret. Production secret presence and the currently deployed Worker version are
not verified by this document; do not rotate a production key without planning
for active-token invalidation. Never paste the value into source files, Pages
variables, or Git:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
wrangler secret put SECRET_KEY
```

When prompted, paste the generated value. `CORS_ORIGINS` in `wrangler.jsonc`
contains the exact configured Pages origin and no wildcard. Production Pages and
Worker source/version provenance remains unverified. Do not send synthetic test
requests to production; the isolated local API suite covers legacy bcrypt
verification. Existing customer credentials were not used.
Do not lower the bcrypt work factor or reset a customer's password as part of
routine testing.

If existing bcrypt verification is rejected for CPU use, do not reduce its work
factor. Generate an owner-controlled, one-time reset token and SQL file outside
the repository; `user-id` is the existing account ID:

```powershell
$resetSql = Join-Path $privateDir "legacy-reset.sql"
$approvedUserId = Read-Host "Approved account ID"
& .\backend\.venv\Scripts\python.exe .\scripts\issue_legacy_password_reset.py --user-id $approvedUserId --output $resetSql --copy-token-to-clipboard
# Run the next command only after explicit production-write approval and database verification.
wrangler d1 execute hoangdzstore-db --remote --file $resetSql
```

The helper writes only the SHA-256 token hash to the private SQL file, then
passes the one-time token to `clip.exe` through stdin. It never writes or prints
the raw token. On Windows, disable clipboard history and cloud sync before
running it; paste only into the approved HTTPS reset request and clear the
clipboard immediately afterward. Do not copy the token into a terminal command,
log, or file.

After the SQL has been applied to the explicitly approved target, submit the
token and new password through an interactive PowerShell prompt so neither is
typed into shell history:

```powershell
$accountEmail = Read-Host "Account email"
$token = $null
$securePassword = $null
$passwordPointer = [IntPtr]::Zero
try {
  $token = (Get-Clipboard -Raw).Trim()
  $securePassword = Read-Host "New password" -AsSecureString
  $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
  $newPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
  $body = @{
    email = $accountEmail
    token = $token
    new_password = $newPassword
  } | ConvertTo-Json -Compress
  $null = Invoke-RestMethod -Method Post -Uri "https://WORKER_URL/api/auth/reset-legacy-password" -ContentType "application/json" -Body $body
  Write-Output "Password reset request completed."
}
finally {
  if ($passwordPointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
  }
  if ($securePassword) {
    $securePassword.Dispose()
  }
  Set-Clipboard -Value ""
  Remove-Variable token, securePassword, newPassword, body, accountEmail -ErrorAction SilentlyContinue
}
```

The password reset endpoint revokes existing bearer tokens by incrementing
`users.session_version`. Apply and verify the corresponding migration before
deploying code that requires it; the standard Wrangler migration command may
also apply earlier pending migrations.

The token is scoped to the selected ID, expires after 24 hours, is stored hashed,
and is consumed once. Do not place account values in GitHub issues or public logs.

The configured production Worker hostname is
`https://hoangdz-store-api.hoangdz0283.workers.dev`; deployment status/source
provenance is not verified. To deploy a future Worker update after validation
and explicit approval, run:

```powershell
npm run deploy:api
```

`js/config.js` is configured with that exact Worker URL:

```js
window.HOANGDZ_API_BASE_URL = "https://hoangdz-store-api.hoangdz0283.workers.dev";
```

Then run:

```powershell
npm run typecheck
npm run test:api
npm run pages:build
```

To build and redeploy Pages after validation:

```powershell
npm run pages:build
npx wrangler pages deploy dist --project-name=hoangdzstore
```

Cloudflare reports Git integration enabled for the Pages project, but the
trigger for the latest deployment and whether a deployment used Wrangler CLI
are not exposed by the inspected metadata. The exact current deployment method
is therefore unverified. A Pages build uses root `.`, command
`node scripts/build_pages.mjs`, and output `dist`; do not push or deploy without
separate approval. The static product JSON is public and contains catalog fields,
not account or order data.

The root `wrangler.jsonc` is specifically the Worker API configuration: it has
`main`, D1, and Workers AI bindings, but no R2 binding. Do not add
`pages_build_output_dir` to it:
Wrangler does not allow the Worker `main` field and the Pages output field in the
same config. A warning about the missing Pages field when using
`wrangler pages deploy` means Wrangler found and ignored the Worker config; it
does not invalidate the Git-integration settings or the verified `dist` build.
No Pages-specific Wrangler config is currently used.

### Order-history release and rollback plan

The current local order-history source is not proof of the deployed Worker/UI.
Production D1 has the `order_status_history` table and migration `0004` is
recorded as applied; do not run it again. Before any release, verify the Worker
artifact and Pages deployment source, then deploy only reviewed files to
project `hoangdzstore` on branch `main`. Do not include unrelated checkout
changes or Pages Functions unless separately reviewed and approved.

If the Worker release fails, restore the previous Worker version from Cloudflare
version history; if the Pages release fails, restore the previous successful
Pages deployment. Keep the additive history table and its data in place—do not
run a destructive down migration. Pause Admin status changes during a Worker
rollback because the previous Worker version will not write the new history.

## Backup and restore status

The previous read-only audit found Cloudflare D1 Time Travel available and
returned a current bookmark. The account plan and actual retention window were
not verified; Cloudflare documentation describes plan-dependent retention.
No scheduled/offsite D1 export, retention policy, or successful restore drill
was verified. MySQL is not known to be synchronized with current D1 data and
must not be treated as its backup. Do not create a production backup or restore
as part of this source-only work. The proposed plan is encrypted scheduled
exports to storage independent of Git/Pages, documented retention and access
controls, integrity checks, and periodic restore tests on a separate staging
database, all subject to owner approval and cost review.

## Security and free-tier caveats

- MySQL stays unchanged. There is no automatic sync; Cloudflare D1
  `hoangdzstore-db` is the live API data store after the verified cutover.
- Cloudflare Workers Free currently allows 100,000 requests/day and 10 ms CPU
  per invocation. D1 Free currently allows 5 million rows read/day, 100,000
  rows written/day, 500 MB per database, 5 GB storage per account, and 50 D1
  API queries per Worker invocation. D1 batches count as one API query. Quota
  exhaustion can reject requests; this project does not enable a paid plan.
- PBKDF2-SHA-256 uses the Cloudflare Workers maximum of 100,000 iterations for
  new/reset passwords. The runtime rejects higher iteration counts. Imported
  bcrypt hashes remain supported through bcryptjs and are not rewritten.
- D1 serializes writes per database; checkout reserves stock with a single
  conditional update and creates the order/items in a transactional batch. This
  is not a substitute for running the included concurrent checkout tests.
- JWTs expire after 24 hours. Browser logout removes the stored bearer token;
  there is no server-side revocation list.
- This implementation does not supply an email service, AI API, real-time stock
  push, or payment processor. COD and manual bank transfer are the only payment
  methods.
