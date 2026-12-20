# TEST REPORT

## Automated checks

- Focused simulated 3DS regression: `npm run test:api -- --run tests/worker.test.ts -t "isolates the research code"` PASS (1 passed, 87 skipped). Verifies code-free API responses, successful/failed/cancelled outcomes, one-time attempts, no Stripe intent/paid state, stored outcomes, and failure/cancel signal in the subsequent risk feature.
- 05/12/2026: focused Worker suite PASS, 88 tests, including demo 3DS success/failure/cancel and adaptive failed-authentication history.
- TypeScript, storefront JavaScript syntax, Pages build and UTF-8 checks PASS after removing the research card dropdown.

- `npm run test:api`: PASS, 89 tests across 4 files.
- `npm run typecheck`: PASS.
- `npm run pages:build`: PASS; 34 catalog products and local image paths verified.
- `npm run test:utf8`: PASS; 24 source/build files, HTML UTF-8 declarations, Vietnamese labels, Admin separation, and payment controls checked.
- `npm run test:d1:local-safety`: PASS; synthetic backup/restore verified, migrations 0007 and 0010 were additive, legacy order/items and commerce counts remained unchanged, and repeat application was idempotent.
- FraudGuard backend `pytest tests\test_integration_adapter.py tests\test_passkeys.py -q`: PASS, 5 tests (one pre-existing Starlette deprecation warning).
- PowerShell launcher parser and `git diff --check`: PASS.

## Payment regressions

- Offline Worker fixtures verify VNPAY hosted URL origin/path, HMAC-SHA512 signature and idempotent request reuse.
- Signed-IPN tests cover invalid signature, missing VNPAY transaction number, incorrect amount, valid success, duplicate callback, authentication failure, and late success routed to review.
- VNPAY success is only reflected after a signed IPN; Admin cannot mark a VNPAY order paid manually. Late/suspicious success enters the existing Admin review queue and is test-approved before the order gate reopens. Admin details expose sanitized payment events without signature/card/OTP values.
- Retry after an authentication failure re-runs backend risk assessment. Tests verify failed-payment features and enforcement of CHALLENGE, REVIEW, and DENY.
- These are Worker tests using test-only fixture values; no test makes a real VNPAY request or reports a live payment as successful.

## Local service readiness

- Storefront: `http://127.0.0.1:5501/` — HTTP 200, `text/html; charset=utf-8`.
- Admin: `http://127.0.0.1:5501/admin` — HTTP 200, separate Admin shell.
- Worker: `http://127.0.0.1:8787`; health is HTTP 200 and `/api/products` returns 34 active products as UTF-8 JSON.
- VNPAY status: `http://127.0.0.1:8787/api/payments/vnpay/status` — HTTP 200, `enabled: false`; no local merchant credentials/public HTTPS IPN are configured.
- FraudGuard API: `http://127.0.0.1:8000/api/health` — PostgreSQL `ok`, Neo4j `connected`, GraphSAGE `ready`.
- Mailpit: `http://127.0.0.1:8025/readyz` — HTTP 200.
- Active checkpoint unchanged: `20261204T053748Z-5a1eb4a4`. The API reports model source `synthetic`; the checkpoint was not retrained and no research metrics were generated.
- Local D1 migration 0010 was applied after a local export backup. No remote migration or deployment was performed.
- At verification time there was one listener per service: Pages 5501, Worker 8787, FraudGuard API 8000, Mailpit 8025, PostgreSQL 55432, and Neo4j 17687. Existing instances were not stopped or duplicated.

## Browser checks

- Playwright DOM on `http://127.0.0.1:5501/`: `UTF-8`, no detected mojibake, no card fields, no simulation choice, no Admin links, VNPAY option present but hidden while gateway status is disabled.
- 05/12/2026 3DS follow-up: Playwright against `http://localhost:5501` confirmed the visible copy identifies a no-charge simulation, the fixed code is absent from rendered text and loaded card script, the obsolete test-card selector is absent, and the modal contains only a code field plus confirm/cancel controls. Worker status returned `research: true`; its status response did not contain the code.
- The checkout page redirected to the cart because this browser session was unauthenticated and the cart was empty. Therefore the modal submit/cancel flow, form clearing, retained shipping/cart, receipt redirect, and next live risk evaluation were not verified in the browser; backend behavior remains covered by the focused Worker test below.
- 31 product cards were present in the combined storefront DOM while the Worker API returned 34 products. The catalog is paginated/lazy-loaded; prior browser verification loaded 12, then 24, then all 34 with “Xem thêm sản phẩm”.
- Earlier local browser verification remains valid for product search/detail, cart add/remove, Customer order history, OTP through Mailpit, and Admin review actions. Passkey backend tests pass, but browser credential enrollment was not available.
- No screenshot artifact was captured. Open the storefront and Admin URLs above to inspect the screens.

## Not fully verified / limitations

- No real VNPAY Sandbox payment or bank authentication/3DS E2E was possible without merchant credentials and a public HTTPS IPN endpoint. Complete manual configuration in `PAYMENT_SETUP.md`.
- QueryDR/automated payment reconciliation is not implemented; until then the signed IPN is the payment confirmation authority.
- Stripe is not integrated.
- Passkey WebAuthn browser ceremony still needs a registered authenticator/credential.
- Full Admin product/customer CRUD and research graph/model-metrics views remain incomplete or unverified.
- Local model health and test fixtures do not establish production readiness or research performance.
