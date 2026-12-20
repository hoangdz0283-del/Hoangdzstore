# HOANGDZ STORE — audit and production-readiness notes

## Scope and evidence boundaries

This note records verified source behavior and prior read-only production
observations. The current worktree was already dirty before this task; those
changes were preserved. No production POST, login, registration, order
creation, migration, D1 write, backup, restore, deploy, commit, or push was
performed for this update. Automated tests use the isolated local D1/R2
environment configured by `wrangler.test.jsonc`; those tests do write synthetic
rows to that local test database.

The current source branch is `main` at HEAD `c203c3f`. That identifies the Git
baseline only, not the contents of the production Worker artifact. Production
Pages has previously reported source commit `c203c3f`, but the inspected
production bundle differed from both that commit and the current worktree.
Production Worker version/source provenance is not confirmed.
Earlier read-only checks observed production `GET /api/demo/checkout-config`
and `GET /api/admin/analytics` returning 404, while these routes exist in the
current local Worker source. This is further evidence that local behavior must
not be presented as production behavior.

## Architecture

| Layer | Verified source/configuration | Production status |
|---|---|---|
| Frontend | Cloudflare Pages static assets; `js/config.js` points public hosts to `https://hoangdz-store-api.hoangdz0283.workers.dev`. A static catalog is a fallback; the app requests live product and account/order data from the Worker. | Pages responds at `https://hoangdzstore.pages.dev`; current deployment trigger and exact bundle are not fully verified. |
| API | TypeScript Cloudflare Worker in `workers/worker.ts`; root `wrangler.jsonc` names `hoangdz-store-api`. | Worker health and public read-only routes responded in earlier audits; exact deployed source version is unverified. |
| Database | Worker binding `DB` maps to D1 database `hoangdzstore-db`. | Migration ledger and schema were checked read-only in a prior audit. No SQL was run in this task. |
| Separate backend | `backend/` contains FastAPI/Python and MySQL components. | No evidence verifies that production Pages uses this backend. Treat as separate/legacy until established otherwise. |
| Pages Functions | `functions/_middleware.js` exists in the worktree. The static build script copies `index.html`, `assets`, `css`, `js`, and `data`. | Git integration is enabled, but the latest deployment trigger and whether the Function bundle was deployed or executed are **unverified**. `dist` omitting `functions/` is not proof that Pages Functions are absent. |

R-01, R-02, and R-10 are not defined by a risk register found in the repository.
Do not treat any prior provisional mapping as canonical.

## Worker API inventory

The following inventory describes the current local source. It is not a
statement that every route is deployed. Common platform responses include
`403` for an unapproved Origin, `429` for routes with rate limits, and `500`
for unexpected server failures. Authentication and Admin checks happen in the
Worker, not only in the UI.

All API paths found in the current `js/app.js` map to routes in the current
`workers/worker.ts`; no source-level missing endpoint was found. The production
404 observations noted above are deployment/source drift, not proof that the
local frontend calls an unimplemented Worker route.

| Method and path | Access | Main success | Important failure responses |
|---|---|---:|---|
| `GET /health` | Public | 200 | 403, 503 |
| `GET /api/demo/checkout-config` | Public | 200 | 403, 500 |
| `GET /api/products[/]` | Public | 200 | 403, 500 |
| `POST /api/auth/register` | Public | 201 | 400, 422, 429 |
| `POST /api/auth/login` | Public | 200 | 401, 422, 429 |
| `POST /api/auth/token` | Public form login | 200 | 401, 422, 429 |
| `POST /api/auth/reset-legacy-password` | Public one-time reset token | 200 | 400, 422, 429 |
| `GET /api/auth/me` | Signed-in customer | 200 | 401 |
| `POST /api/auth/logout` | Signed-in customer | 200 | 401, 409 |
| `PUT /api/auth/me` | Signed-in customer | 200 | 401, 422, 429 |
| `PATCH /api/auth/password` | Signed-in customer | 200 | 400, 401, 422, 429 |
| `GET /api/orders[/]` | Signed-in owner | 200 | 401, 429 |
| `POST /api/orders[/]` | Signed-in customer | 201 | 401, 402, 409, 422, 429 |
| `PATCH /api/orders/:id/cancel` | Signed-in owner; pending orders only | 200 | 400, 401, 404, 429 |
| `GET /api/orders/:id` | Signed-in owner only | 200 | 401, 404, 429 |
| `POST /api/orders/tracking/lookup` | Public; demo mode, exact order email and random tracking code; rate-limited; returns status-only fields | 200 | 404, 422, 429 |
| `GET /api/orders/tracking/:code` | Signed-in owner only; demo mode | 200 | 401, 404, 422, 429 |
| `GET /api/orders/admin/summary` | Admin | 200 | 401, 403, 429 |
| `GET /api/orders/admin/all` | Admin | 200 | 401, 403, 429 |
| `GET /api/orders/admin/:id` | Admin | 200 | 401, 403, 404, 429 |
| `PATCH /api/orders/admin/:id/status` | Admin | 200 | 400, 401, 403, 404, 422, 429 |
| `PATCH /api/orders/admin/:id/payment` | Admin | 200 | 400, 401, 403, 404, 422, 429 |
| `PATCH /api/orders/admin/:id/tracking` | Admin; demo mode | 200 | 400, 401, 403, 404, 409, 422, 429 |
| `GET /api/admin/products` | Admin | 200 | 401, 403, 429 |
| `POST /api/admin/products` | Admin | 201 | 401, 403, 409, 422, 429 |
| `PUT /api/admin/products/:id` | Admin | 200 | 401, 403, 404, 409, 422, 429 |
| `PATCH /api/admin/products/:id/stock` | Admin | 200 | 401, 403, 404, 422, 429 |
| `PATCH /api/admin/products/:id/visibility` | Admin | 200 | 401, 403, 404, 422, 429 |
| `GET /api/admin/customers` | Admin | 200 | 401, 403, 429 |
| `GET /api/admin/customers/:id` | Admin | 200 | 401, 403, 404, 429 |
| `PATCH /api/admin/customers/:id` | Admin | 200 | 401, 403, 404, 422, 429 |
| `GET /api/admin/analytics` | Admin | 200 | 401, 403, 422, 429, 503 |
| `POST /api/analytics/events` | Public with consent payload; intake rejected in Demo mode | 202 | 403, 409, 422, 429, 503 |
| `GET /api/chatbot/status` | Public | 200 | 403 |
| `POST /api/chatbot/chat` | Public; source-IP limited | 200 | 422, 429 |
| `POST /api/chatbot/order-lookup` | Signed-in owner | 200 | 401, 404, 422, 429 |

## Product API and R-03

`GET /api/products` returns an explicit projection rather than spreading a D1
row. The current public shape is:

`id`, `name`, `brand`, `category`, `description`, `price`, `sale_price`,
`image`, `badge`, `stock`, `specifications`, and `is_active`.

The fields are used by the catalog, details, filters, cart, checkout, or Admin
catalog view. `is_active` is retained for the existing UI contract even though
the public query already filters inactive rows. Prices, stock, specifications,
and descriptions are public business data and must not contain secrets or
customer data. The Admin writer accepts only HTTPS images from
`images.unsplash.com` or safe site-relative paths under `assets/images/`.
Unexpected legacy image URLs are returned as `null`, allowing the frontend's
local image fallback to render; no internal database columns are serialized.
For live Worker products, the frontend accepts same-origin images and the same
HTTPS Unsplash host. The static catalog still requires same-origin image files.
The current Worker filters specifications to a public key/type allowlist and
omits malformed JSON without failing the full product response.

Current code changes are local and un-deployed. Earlier production GET evidence
reported 34 products, with image URLs on `images.unsplash.com`; this was not
re-queried for this update.

## Footer and R-07

The prior production page visibly displayed `contact@hoangdzstore.example` and
`0123 456 789` as sample contact details. The local `index.html` now replaces
them with neutral “Thông tin liên hệ sẽ được cập nhật.” text. No real contact
details were invented. Production still requires a reviewed Pages release
before the old displayed text can change.

## Authentication, authorization, and application security

- Login issues an HS256 bearer token with a 24-hour expiry and a per-user
  session version. The browser stores the token in `localStorage`; logout,
  password change, and password reset increment the version to revoke existing
  bearer tokens. This depends on applying migration `0006` before deploying the
  corresponding Worker changes.
- Because authorization is sent in an `Authorization` header rather than an
  ambient cookie, classic cookie-based CSRF is reduced. `localStorage` tokens
  remain exposed to successful same-origin XSS. A migration to HttpOnly cookies
  is a separate architecture change and must not be made without a tested
  compatibility/rollback plan.
- Admin routes re-check the user's current D1 role server-side. Customer order
  lookups include `user_id` in the D1 query. Registration creates `customer`
  role. Hiding buttons in the frontend is not treated as authorization.
- SQL uses prepared statements for variable values; order transitions and
  status-history writes use D1 batch operations. Payment status is separate
  from delivery status.
- The frontend has a central HTML escaping helper and uses it for most
  user/product/order text rendered into templates. This source audit is not a
  formal exhaustive XSS proof.
- The Pages build now includes `_headers` with `nosniff`, strict-origin-
  when-cross-origin referrer policy, frame denial, and a restrictive Permissions
  Policy. A Content Security Policy is not set yet; the page depends on external
  Google Fonts, Font Awesome, the Worker API, and allowlisted product-image
  hosting, so CSP needs a tested origin inventory rather than an unverified
  blanket rule.
- CORS is exact-origin allowlisted in Worker configuration. CORS is not an
  authorization substitute.
- Password hashing uses PBKDF2-SHA256 with 100,000 iterations and retains
  legacy bcrypt verification. The one-time legacy reset flow stores a hashed,
  expiring token; the helper writes the raw token only to an ACL-restricted
  file outside the repository and does not print it.
- There is no public “forgot password” email-request endpoint in the current
  Worker. Password reset is a manual one-time token process.

## Rate limits

The current source uses D1-backed counters keyed by HMAC values derived from
the source IP and, where applicable, the email/user/anonymous ID. It sums the
current and preceding one-minute buckets to prevent a full limit reset at a
minute boundary; this is intentionally conservative, not a precise rolling
60-second window.
Limits added in this update are local-source changes only and have not been
deployed or verified against production traffic.

| Endpoint group | Worker source limit per minute | Status / note |
|---|---:|---|
| Login/token | 30 per IP; 8 per normalized email | Existing |
| Registration | 10 per IP; 4 per normalized email | Existing |
| Manual password reset | 10 per IP; 5 per normalized email | Added |
| Password change | 15 per IP; 8 per user | Added |
| Profile update | 30 per IP; 10 per user | Added |
| Order creation | 30 per IP; 10 per user | Added; idempotency remains separately enforced |
| Customer order cancellation | 30 per IP; 10 per user | Added |
| Customer order reads/tracking | 120 per IP; 60 per user | Added |
| Admin reads | 120 per IP; 60 per Admin | Added |
| Admin writes | 60 per IP; 30 per Admin | Added |
| Chatbot message | 20 per source IP | Existing |
| Chatbot order lookup | 30 per IP; 10 per user | Added |
| Analytics event intake | 120 per IP; 100 per anonymous ID | Existing; Demo mode rejects intake |

Responses include `Retry-After: 60` when limited. D1 counter failures return
503 rather than bypassing the limiter. Cleanup is throttled per Worker isolate
and retains the preceding bucket; migration `0005` adds an index for its
window scan. A password-reset request endpoint is absent, so it has no route
to rate-limit. These limits are not tuned from production telemetry.

## Basin middleware and consent

The Pages middleware now sends no event unless all conditions hold:

1. `BASIN_TRACKING_ENABLED` is exactly `"true"` (default is disabled).
2. HTTPS `BASIN_INGEST_URL`, non-empty `BASIN_GROUP_ID`, and
   `IP_HASH_SALT` of at least 32 UTF-8 bytes are configured.
3. The request has `hoangdz_analytics_consent=granted`.
4. Cloudflare supplied `CF-Connecting-IP`.
5. The request is a GET for HTML and not an `/api/` path.

The existing consent UI writes the cookie after an explicit accept/decline.
It is host-only, uses `Path=/`, `SameSite=Lax`, a 180-day lifetime, and
`Secure` on HTTPS; decline or no stored choice does not grant consent. The
middleware uses HMAC-SHA-256 and does not send raw IP. Ingest errors are
swallowed so they cannot fail the page response and are not logged; the
outbound request has a two-second timeout.
Frontend search analytics records the search event without sending the
free-text query; chatbot message/order contents are not included in its
interaction events.
Worker analytics counts search events without persisting or returning the
search text; `top_search_terms` remains an empty list for API compatibility.

No Pages environment variables were inspected or changed; tracking was not
enabled. Basin Catalog remains in sample-data mode, and no R2 or paid Basin
service was connected. The presence and execution of this Function on
production remain **unverified**.

## D1 schema, migrations, and backup

Read-only production checks previously verified:

| Migration | Production ledger | Notes |
|---|---|---|
| `0001_initial.sql` | Applied | Initial products/users/orders schema |
| `0002_demo_checkout_tracking.sql` | Pending | Adds demo-checkout/shipping/tracking columns |
| `0003_demo_tracking_four_steps.sql` | Pending | Adds four-step tracking fields and maps legacy demo state |
| `0004_order_status_history.sql` | Applied | Creates history table and index; table exists |
| `0005_auth_rate_limit_window_index.sql` | Not applied; not checked in this phase | Index for rate-limit cleanup |
| `0006_user_session_version.sql` | Not applied; not checked in this phase | Additive session revocation counter on users |

The order-history table contains order ID, old/new status, actor, recorded time,
description, and a unique event key. It supports legacy orders with no history;
the Worker does not invent old events or timestamps. Migrations `0002` and
`0003` are not required for order history. Do not run any migration until the
owner approves the exact migration and dependency/order plan. No production
migration was executed in this update.

Earlier read-only Cloudflare inspection returned a D1 Time Travel bookmark, but
the account plan and actual retention were not verified. No scheduled offsite
export, independently retained backup, or restore drill was verified. The
legacy MySQL database is not known to be synchronized with current D1 and is
not a verified backup. No backup/restore occurred in this update.

Recommended future design, not implemented: encrypted scheduled D1 exports to
storage independent of Git/Pages; an explicit retention schedule and least-
privilege access; integrity checks; and restore drills against a separately
provisioned staging database. Review Cloudflare plan, storage cost, key
management, and staging protections before approval.

## Tests and release limits

Checks recorded by the preceding audit (not rerun as part of that read-only
review):

| Command | Result |
|---|---|
| `node --check .\js\app.js` and middleware | Passed |
| `npm run typecheck` | Passed |
| `npm run test:api` | Passed: 52 tests across Worker API and Pages middleware |
| `npm run pages:build` | Passed: 34 static products and image paths verified; built to a new temporary directory, not the existing `dist/` |
| `git diff --check` | Passed for task files. Whole-worktree check reports trailing whitespace at `backend/app/chatbot.py:19`, part of a pre-existing user change; left untouched. |
| Browser responsive check | Passed at 375, 390, 768, and 1280 CSS px: no horizontal overflow, no broken images, neutral footer text visible. |

## Subsequent local hardening implementation

The local source now includes product specification projection, non-persistent
search analytics, bounded Basin ingest, session-version revocation,
fail-closed D1 rate limits, persisted checkout attempt keys, sequential
payment transitions, and two additive migrations. These changes have not been
deployed or applied to production. Current verification is recorded separately
below:

| Command | Current result |
|---|---|
| `node --check .\js\app.js` and `js/checkout-idempotency.js` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:api` | Passed: 57 tests across Worker API, Pages middleware, and checkout helper |
| `npm run pages:build` | Passed: 34 static products and image paths verified |
| Python syntax check for `scripts/issue_legacy_password_reset.py` | Passed with Pylance |

No production endpoint or database was accessed during this implementation.
No production migration, backup, restore, deploy, commit, or push was run.
The production facts above remain prior read-only observations, not fresh
verification.

The production system was not contacted during implementation or tests.
Historical production checks were limited to GET/OPTIONS; no production
POST/write, migration, backup, restore, or test run is represented here.
The browser preview used only the local static build. Its local Worker at
`127.0.0.1:8787` was not running, so the app logged expected connection-refused
warnings for local API GETs and rendered the static catalog fallback; checkout,
Admin, and authenticated order screens were not end-to-end browser-tested.

## Production readiness and approvals

Not ready to declare production-ready. Before a release, the owner must review:

1. The exact Worker deployment source/version and the Pages deployment trigger,
   bundle, and Functions behavior.
2. Whether pending migrations `0002` and `0003` are needed; do not apply them
   automatically.
3. A D1 backup/restore policy and a successful staging restore drill.
4. Cloudflare AI account access, plan, and billing implications before any
   inference or deployment that could invoke the configured `AI_MODEL`.
5. Real footer contact details, if the owner wants them displayed.
6. Explicit approval before enabling Basin tracking, changing production
   configuration, deploying Worker/Pages, or making production D1 changes.

Rollback for code-only releases: retain the exact prior Worker version and
successful Pages deployment, deploy Worker/Pages separately after approval,
and restore their respective prior versions if smoke checks fail. Never use a
destructive schema rollback for the additive history table; pause status
updates if rolling back to a Worker that does not write history.

## Prioritized milestones

1. Product API (R-03) and verified footer information (R-07).
2. Security, rate limits, and D1 backup/restore.
3. Orders, payment, and inventory.
4. Admin, audit log, and reporting.
5. Promotions and shipping.
6. Reviews, wishlist, and compare.
7. SEO and performance.

## 2026-11-26 local readiness follow-up

This addendum supersedes earlier local test counts for current-source
verification; production observations elsewhere in this document remain
historical only.

| Check | Result |
|---|---|
| `npm run test:api` | **PASS** — 67 tests across 3 test files, using the isolated Vitest/Miniflare D1 setup |
| `npm run typecheck` | **PASS** |
| `npm run pages:build` | **PASS** — 34 products and local image paths verified; build output used a temporary directory |
| `node --check .\js\app.js`, `js/checkout-idempotency.js`, `js/config.js` | **PASS** |
| `python -m unittest discover -s tests -p test_issue_legacy_password_reset.py` | **PASS** — 4 synthetic tests; clipboard subprocess was mocked |
| `python -m py_compile` on changed Python sources | **PASS** |
| `git diff --check` | **PASS** after removing only the confirmed trailing spaces on a blank line in `backend/app/chatbot.py:19` |

Cancellation coverage includes Admin cancellation from pending/confirmed/
preparing/shipping, rejection after delivery, customer ownership/pending
checks, concurrent duplicate cancellation, failed history insertion, and a
sequential retry after cancellation. No return/restock workflow after carrier
handoff was added.

`js/config.js` now maps only the exact documented production Pages hostname to
the production Worker. Localhost remains bound to the local Worker; unknown
Pages preview/DEV hosts receive no absolute API base. The Pages build asserts
that representative branch, DEV, and unknown hosts do not point at production.
This is a local source guard, not proof of any remote Pages project settings.

Local config review found `wrangler.dev.jsonc` to be local-only with a
synthetic D1 identity and `workers_dev: false`; no remote DEV Worker URL,
remote DEV D1 ID, Pages DEV project config, or deployment workflow exists in
the repository. The untracked `.dev.vars` file was not opened. No Cloudflare
account/configuration or secrets were queried. A separate remote DEV D1 and
matching Worker/Pages targets must be provisioned and verified before release.

No actual local Worker/browser E2E was run. The documented local startup path
requires applying migrations and seeding a local product. That step was not
performed because migration/data-write approval is still required. Browser
smoke coverage remains limited to the local static catalog, login/register
modal, and 375/390/1440px layout checks; checkout, Admin, order detail, and
tracking against a running Worker remain **UNVERIFIED**.

The password-reset helper now writes only the SHA-256 token hash to its private
SQL file and explicitly copies the raw one-time token to the Windows clipboard
via stdin; it no longer writes a raw token file or prints the token. Clipboard
history/sync must be disabled and clipboard cleared after approved use. No
reset SQL or token was generated for a real account, and no SQL was executed.

Migration plan only: for a new isolated database, review `0001` through `0006`
in numeric order. `0002` adds demo checkout/tracking columns; `0003` adds
four-step tracking columns and updates existing demo-order tracking values;
`0004` creates order history; `0005` indexes the `0001` rate-limit table; and
`0006` adds `users.session_version`. Current Worker code depends on schema
from `0002`–`0006`. No production or remote DEV migration ledger was queried,
and no migration was applied. Do not start the local Worker until approval is
given for an isolated D1 schema initialization and synthetic seed data.

No deployment was attempted. Production, production D1, Cloudflare secrets,
and the `main` commit were not changed. The worktree remains dirty with the
pre-existing changes preserved.
