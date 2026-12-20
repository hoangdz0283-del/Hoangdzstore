# HOANGDZ STORE — local hardening readiness

## Executive status

**Not approved for production deployment.** The current worktree has local
hardening changes and two new additive migrations, but production Worker/Pages
provenance and migration state were not rechecked during this implementation.
No production endpoint, D1 query, migration, backup, restore, deploy, commit, or
push was performed.

The current aggregate worktree contains changes that predate this task. They
were preserved. This document distinguishes local test evidence from prior
read-only production observations; neither should be mistaken for fresh
production verification.

## Readiness findings

| Area | Status | Local evidence | Production limitation / risk |
|---|---|---|---|
| Public products | **FIXED AND TESTED** | Worker uses an explicit product projection, validates image hosts/paths, filters specification keys and types, and omits malformed specification JSON without failing the full catalog. Build validates the static catalog schema. | Not deployed. Legacy D1 product descriptions and other public fields still require content review. |
| Search analytics | **FIXED AND TESTED** | Search events are counted without writing/returning the query; legacy R2 metadata is not exposed by the report. API tests verify this. | Existing production R2 objects were not inspected or changed. |
| D1 rate limits | **FIXED AND TESTED LOCALLY** | HMAC-keyed current/previous minute buckets, throttled cleanup, explicit 503 on counter failure, boundary and D1-failure tests. Migration `0005` adds the cleanup index. | Production schema/traffic not rechecked. Prior evidence says `0001` is applied; `0005` is not applied. |
| Checkout idempotency | **FIXED AND TESTED LOCALLY; RESIDUAL LIMIT** | Worker requires `Idempotency-Key`, replays a committed order for the same key/payload, and serializes concurrent retries; browser stores only a user-scoped attempt UUID in `localStorage`, so it survives refreshes and tabs. | Clearing/unavailable browser storage can still produce a new key and a duplicate intent. A reused key with a different payload is rejected. This is not a universal deduplication guarantee; not deployed. |
| Cancellation and inventory | **FIXED AND TESTED LOCALLY** | Customers can cancel only their own pending orders. Admin cancellation remains sequential; inventory is restored atomically for pending, confirmed, or preparing orders, but not after shipping handoff. Delivered orders cannot be cancelled. | Admin may still cancel a shipping order; without an approved returns/reconciliation workflow its deducted inventory remains unavailable. Confirm that business policy before release. |
| Session revocation | **CODE READY; MIGRATION BLOCKED** | Logout, password change, and password reset increment a per-user session version; tests verify old bearer tokens stop working. Migration `0006` adds the version column. | Revocation requires `0006` before deploying this Worker. Prior production observations reported `0002` and `0003` pending; the D1 ledger was not rechecked. |
| Payment transitions | **FIXED AND TESTED LOCALLY** | Payment state is independent of delivery state, uses sequential unpaid → paid → refunded transitions and compare-and-set updates. Demo card orders cannot be marked paid/refunded as real funds. The existing manual `bank_transfer` option remains supported and unpaid until Admin reconciliation; no bank or payment gateway is called. | There is no separate payment-status audit-history table; only current payment state is retained. |
| Order status history | **EXISTING LOCAL IMPLEMENTATION TESTED** | Worker uses `order_status_history`, sequential transitions, server-side Admin/owner checks, and transactional status/history writes. Legacy orders are not assigned fabricated history. | Migration `0004` was reported applied in an earlier read-only audit, not verified in this phase. |
| Basin Pages middleware | **FIXED LOCALLY; PRODUCTION UNVERIFIED** | Tracking remains off when the enable flag is missing or false and requires consent; salt is required; IP is HMACed; outbound ingest has a two-second timeout and failures do not affect the page. The missing-flag case is tested. | Production Function packaging/execution and variables remain unverified. No Pages variables were inspected or changed. |
| Pages build | **PASS LOCALLY** | Build validates script order, public catalog schema, local image files, environment-file exclusion, and exact static source/output inventory. The static build intentionally does not copy `functions/`; local Wrangler Pages preview was also started with a sibling Functions directory and returned the site successfully. | This does not prove that the production Function was deployed or executed. No isolated remote Pages DEV project/URL was verified; the local DEV host mapping does not prove that its remote endpoint exists or is deployed. |
| AI chatbot | **PARTIALLY HARDENED; ACCOUNT REVIEW REQUIRED** | General chat sends a fixed greeting prompt; recommendation requests send only allowlisted preference terms plus bounded public product candidates. AI output remains constrained to candidate IDs and falls back on errors. Tests use mocked AI. | Worker AI binding/model configuration exists in source, but production access, plan, billing, and actual data handling were not verified. |
| D1 backup/restore | **NOT VERIFIED / RELEASE BLOCKER** | No backup or restore was created or run. Prior audit did not verify an automated independent backup or successful restore drill. | A tested staging restore and approved retention/access policy are needed before production schema changes. |
| Authentication storage | **RESIDUAL RISK** | Server-side session revocation is added behind migration `0006`. | JWTs remain in browser `localStorage`, so same-origin XSS could steal them. HttpOnly-cookie/CSRF migration is not included. |

## Migration and production state

The following is historical, prior read-only evidence only; it was not queried
again in this task:

| Migration | Previously reported state | Current action |
|---|---|---|
| `0001_initial.sql` | Applied | None |
| `0002_demo_checkout_tracking.sql` | Pending | Not run |
| `0003_demo_tracking_four_steps.sql` | Pending | Not run |
| `0004_order_status_history.sql` | Applied | Not rerun |
| `0005_auth_rate_limit_window_index.sql` | New local migration | Created only |
| `0006_user_session_version.sql` | New local migration | Created only |

Do not run `wrangler d1 migrations apply` until the production migration ledger
is rechecked read-only and migrations `0002`/`0003` are explicitly reviewed.
The standard migration runner applies pending migrations in order, so applying
`0005`/`0006` may also apply those earlier files. The new migrations are
additive, but that does not make the earlier pending migrations implicitly
approved.

## Changed in this hardening pass

These are the files directly touched in this pass; several were already
modified or untracked in the worktree before this task:

- `workers/worker.ts`
- `workers/security.ts`
- `workers/analytics.ts`
- `js/app.js`
- `js/checkout-idempotency.js` (new)
- `index.html`
- `functions/_middleware.js`
- `scripts/build_pages.mjs`
- `scripts/issue_legacy_password_reset.py`
- `tests/worker.test.ts`
- `tests/pages-middleware.test.ts`
- `tests/checkout-idempotency.test.ts` (new)
- `workers/migrations/0005_auth_rate_limit_window_index.sql` (new)
- `workers/migrations/0006_user_session_version.sql` (new)
- `CLOUDFLARE_WORKER.md`
- `docs/AUDIT_NOTES.md`
- `docs/FINAL_PRODUCTION_READINESS.md` (new)

No changes were made in this pass to `backend/app/chatbot.py`, `README.md`,
`css/style.css`, Wrangler environment configuration, or the pre-existing demo
migrations. Existing changes in those files remain untouched.

## Verification

The following checks use local synthetic data and the isolated Vitest/Miniflare
configuration; they are not production tests:

| Check | Result |
|---|---|
| `node --check .\js\app.js` | Passed |
| `node --check .\js\checkout-idempotency.js` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:api` | Passed: **57 tests across 3 test files** |
| `npm run pages:build` | Passed: 34 static products and image paths verified |
| Pylance syntax check for `scripts/issue_legacy_password_reset.py` | Passed |
| Synthetic password-reset helper check | Passed: token was absent from stdout and SQL; temporary output files were removed |
| `git diff --check` | Reports the pre-existing trailing whitespace at `backend/app/chatbot.py:19`; that file was not changed in this pass. |

Responsive browser checks were recorded in an earlier audit at 375, 390, 768,
and 1280 CSS px. They were not rerun for this hardening pass; no layout or CSS
changes were made.

## Release gates and safe rollout plan

1. Recheck the production Worker/Pages source, deployment trigger, and D1
   migration ledger using read-only methods. Confirm whether production is still
   missing migrations `0002` and `0003`.
2. Establish an independent D1 backup/restore process and complete a staging
   restore drill. Do not treat Cloudflare Time Travel or the legacy MySQL
   database as a verified standalone backup without checking plan, retention,
   and synchronization.
3. Apply the full reviewed migration sequence to staging and run the complete
   tests against that schema. Do not apply any migration to production without
   explicit approval.
4. Once approved, apply only the reviewed production migration sequence before
   deploying the Worker, because the Worker depends on `session_version`.
5. Deploy the Worker and Pages separately using the verified Cloudflare
   deployment path. Confirm Pages Function packaging separately; do not infer
   it from the static `dist` output.
6. Perform read-only smoke checks first, then use an approved synthetic staging
   account for authenticated workflows. Never create or alter production
   customer orders for validation.
7. If a release fails, restore the previous Worker version and previous Pages
   deployment independently. Keep additive migrations in place; do not roll
   schema back destructively.

No deployment command is included as approved for this worktree: production
source provenance and Pages deployment method remain unverified. No release
candidate was staged, and no files were committed or pushed.

## Latest local follow-up

The latest follow-up preserved all pre-existing worktree changes and made only
the focused additions below:

- Admin cancellation restores inventory only before carrier handoff. A
  shipping-order cancellation remains allowed for Admin but leaves
  `stock_deducted` set; delivered orders are terminal. Customer cancellation is
  limited to the customer's own pending order.
- Checkout attempt identifiers are stored in `localStorage`, scoped to the
  signed-in user, and contain no card or recipient data. Same-key retries
  replay the original order; a different payload under that key is rejected.
  Clearing browser storage can still permit a new key, so duplicate-intent
  prevention is not absolute.
- The prior manual bank-transfer UI path is restored. The order remains unpaid
  until manual Admin reconciliation; the UI has no bank account details and
  does not invoke a bank or payment provider.
- Password-reset helper writes only the SQL hash and transfers the raw one-time
  token through Windows clipboard stdin; the raw token is not printed or saved
  to disk. Tests cover token omission from output/SQL, ACL failure cleanup, and
  clipboard failure cleanup.
- The delivered/current tracking marker now keeps a visible white check mark.

Final local verification for this follow-up:

| Check | Result |
|---|---|
| `npm run test:api` | Passed: **67 tests across 3 test files** |
| `npm run typecheck` | Passed |
| `npm run pages:build` | Passed: 34 static products and local image paths verified in a temporary directory |
| `node --check .\js\app.js` | Passed |
| `node --check .\js\checkout-idempotency.js` | Passed |
| `python -m unittest discover -s tests -p test_issue_legacy_password_reset.py` | Passed: 4 synthetic tests |
| Pylance syntax checks for the helper and its test | Passed |
| `git diff --check` | Passed after removing the confirmed whitespace-only change at `backend/app/chatbot.py:19` |
| Browser customer/Admin/mobile flows | **PARTIAL / UNVERIFIED**: local static preview loaded 31 products and login/register UI; measured 375/390/1440px widths without horizontal overflow. Authenticated Worker checkout, Admin, order, and tracking flows remain unverified. |
| Local Pages Functions preview | Static site returned HTTP 200 with a sibling `functions/` directory; production Functions packaging/execution remains unverified |

### DEV deployment gate

No DEV deployment was attempted. `wrangler.dev.jsonc` is a local-only
configuration (`workers_dev` disabled, synthetic local D1 identity, localhost
CORS origins); it is not a remote DEV deployment configuration. The separate
`wrangler.remote-dev.draft.jsonc` names the intended DEV Worker and D1 and
restricts CORS/demo variables, but its D1 ID remains an invalid placeholder.
`js/config.js` maps only the exact DEV Pages hostname to the intended DEV
Worker URL; this is source configuration, not evidence that either resource
exists. The root `wrangler.jsonc` is production-oriented and was not used.
The existing local session-version code depends on migration `0006`;
migrations `0002`, `0003`, `0005`, and `0006` have not been verified on a DEV
database. Provision and verify separate DEV Worker, D1, and Pages targets,
then approve the exact migration sequence before considering a DEV deployment.

No production endpoint or database was accessed in this follow-up. No
migration, backup, restore, Cloudflare config/secret change, deploy, commit, or
push was performed.

## 2026-11-26 follow-up: DEV and E2E gates

- **PASS, source-level guard:** `js/config.js` now selects the production Worker
  only for the exact production Pages hostname. The exact
  `hoangdzstore-dev.pages.dev` hostname maps to
  `https://hoangdz-store-api-dev.hoangdz0283.workers.dev`; local hosts still
  target `127.0.0.1:8787`, and branch/unknown hosts fail closed. The Pages build
  asserts all three routing cases.
- **BLOCKER, remote environment and billing:** no DEV resource was provisioned.
  The draft D1 ID is deliberately invalid until the cost gate passes; the
  account's Free plan, invoices, spend limits, and full usage quotas could not
  be independently verified. Workers script count also remains unverified.
  The owner-provided Free-tier statement is not sufficient evidence to certify
  a $0/month remote operation.
- **PARTIAL, browser smoke:** local Pages returned HTTP 200 and local Worker
  `/health` returned HTTP 200. At 375, 390, 768, 1280, and 1440 px, the
  document/body widths did not exceed the viewport; no console errors were
  captured and the browser used only the local API base. The empty local
  catalog produced a warning and static-catalog fallback. Authenticated
  checkout, Admin, order, and tracking flows were not rerun in this gate.
- **Migration plan, not executed:** for a fresh isolated database, review and
  apply `0001` through `0006` in numeric order. `0002` adds demo checkout and
  legacy tracking columns; `0003` adds four-step tracking fields and updates
  existing demo-order tracking values; `0004` creates status history; `0005`
  indexes the `0001` rate-limit table; `0006` adds `users.session_version`.
  The Worker source depends on the fields/tables introduced by `0002`–`0006`.
  For any existing database, inspect its migration ledger first and apply only
  approved pending files. No schema state was queried or changed in this task.
- **PASS, cancellation coverage:** API tests now include repeated Admin
  cancellation after the first successful cancellation, in addition to the
  existing pre-handoff status matrix, delivered-order rejection, and concurrent
  cancellation race. No return/restock workflow after carrier handoff was
  introduced.
- **PASS, helper tests:** the reset helper now copies the token via stdin to
  `clip.exe` only when explicitly requested, writes only the hash to the SQL
  file, and removes that SQL file if ACL protection or clipboard transfer
  fails. Clipboard history/sync must be disabled and the clipboard cleared
  after approved use; no token or SQL was generated for a real account.
- **PASS, whitespace:** the `backend/app/chatbot.py:19` diff was verified to
  contain only added spaces on a blank line; only those spaces were removed.
  No surrounding code was changed.

The current remote DEV database and Pages/Worker deployment targets remain
unverified. Do not deploy until the owner approves an isolated DEV database
provisioning plan and the required migration sequence, then local browser E2E
and all release tests pass.
