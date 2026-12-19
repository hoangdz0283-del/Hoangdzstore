# DEV commerce upgrades

## VNPAY Sandbox

The Worker uses VNPAY's hosted Sandbox checkout URL; the store never collects or forwards card number, CVV, expiry data, or bank OTP. The Worker creates a signed payment URL with HMAC-SHA512, and only a signature-verified IPN can change a VNPAY order to `paid`. The browser return URL is informational and does not update payment state.

VNPAY must issue the merchant's `vnp_TmnCode` and `vnp_HashSecret`. No sample or production credentials are included in this repository. Until both are supplied to the DEV Worker as encrypted secrets and `VNPAY_ENABLED` is explicitly set to `true`, `/api/payments/vnpay/status` reports the feature disabled and the checkout option cannot be selected.

The IPN endpoint to register with the VNPAY Sandbox merchant account is:

```text
https://hoangdz-store-api-dev.hoangdz0283.workers.dev/api/payments/vnpay/ipn
```

The additive `0007_vnpay_sandbox_transactions.sql` migration adds the provider marker and transaction ledger. `0010_vnpay_payment_state.sql` adds normalized payment states and an event ledger containing only response codes, transaction statuses, timestamps, and hashed callback fingerprints. It stores no raw callback payload or card data. Local startup applies local migrations; do not run remote migrations or deployments without the documented safety approvals. An order remains unpaid until a verified IPN updates it, and Admin cannot manually mark a VNPAY order paid.

Official VNPAY documentation:

- [PAY integration guide](https://sandbox.vnpayment.vn/apis/docs/thanh-toan-pay/pay.html)
- [Sandbox registration](https://sandbox.vnpayment.vn/devreg/)

Payment setup, callback requirements, and known unverified features are listed
in [PAYMENT_SETUP.md](../PAYMENT_SETUP.md).

## Product details and shopping advisor

`product.html?id=...` reads the existing `data/products.json` catalog and uses a matching Worker record only to refresh stock. Unknown IDs show a not-found state. Product-card, cart, checkout-summary, order-detail, and chatbot links use the same product ID route.

The advisor searches active D1 products. Budget and usage filters are applied before optional Workers AI ranking; the server includes only catalog product IDs and authoritative D1 prices. The browser cross-checks each recommendation against the canonical static catalog and hides any mismatch. When information is missing, it asks a follow-up question rather than inventing product attributes.

## DEV remote-operation safeguards

The DEV D1 backup command exports only `hoangdzstore-db-dev` using the pinned DEV account and database IDs. The SQL export contains database data in plaintext: it is stored outside the repository and must be kept private. The command restores it into a temporary local D1 database and confirms the products, users, orders, and order_items tables before writing the adjacent `.verified.json` manifest. The manifest records target IDs and backup hash, not database contents.

Before any remote backup, migration, or deployment, authenticate Cloudflare Billing and confirm the account remains on Free with no overage or paid services. Then set `HOANGDZ_CONFIRM_ZERO_COST=1`. Do not set this variable if Billing cannot be verified. Migration additionally requires `HOANGDZ_APPLY_DEV_MIGRATIONS=1`; deployments require `HOANGDZ_DEV_D1_BACKUP` to point to a matching backup with a valid local-restore manifest. The backup command prints its path; use that path for the deployment variable.

Commands (not run automatically):

```text
npm run d1:backup:dev
npm run d1:migrate:dev
npm run deploy:api:dev
npm run pages:deploy:dev
```

`d1:migrate:dev` creates and locally restore-verifies a new backup, displays the remote migration ledger, and only applies 0007 when it is the sole pending migration. It skips an already-applied 0007 and refuses unknown ledger output or any other pending migration. These safeguards do not verify Cloudflare billing; remote operations remain blocked until an operator verifies billing and explicitly confirms. The separate production Worker deploy check also requires `HOANGDZ_ALLOW_PRODUCTION_DEPLOY=YES`; this is not needed for DEV commands.
