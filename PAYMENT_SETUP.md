# VNPAY Sandbox setup

The storefront does not collect card numbers, CVV, expiry dates, or bank OTPs.
When enabled, it redirects the customer to VNPAY's hosted Sandbox page. The
Worker only treats a signature-verified IPN as payment authority; VNPAY's
browser return URL is used to reload order status and is not proof of payment.
Sandbox transactions are not real-money transactions.

## 1. Register a Sandbox merchant

1. Register at [VNPAY Sandbox merchant registration](https://sandbox.vnpayment.vn/devreg/).
2. Complete the merchant registration and wait for VNPAY to issue the Sandbox
   terminal code (`TmnCode`) and signing secret (`HashSecret`).
3. Use Sandbox merchant credentials only. Do not use production credentials
   for this local workspace, and do not send credentials in chat, source code,
   screenshots, or test reports.

For the registration form, use the existing public storefront:

- Website/brand: `HoangDZStore`
- Website address: `https://hoangdzstore.pages.dev/`
- Registration email: an email address you control and can access
- IPN URL: create the Quick Tunnel below first, then enter its generated
  hostname followed by `/api/payments/vnpay/ipn`. Do not submit a placeholder
  hostname.

## 2. Configure the local Worker

Copy `.dev.vars.example` to `.dev.vars` if it does not exist. Keep `.dev.vars`
out of source control; it is ignored by Git. Edit it locally and set:

```dotenv
VNPAY_ENABLED=true
VNPAY_TMN_CODE=<Sandbox TmnCode issued to your merchant>
VNPAY_HASH_SECRET=<Sandbox HashSecret issued to your merchant>
VNPAY_RETURN_URL=http://127.0.0.1:5501/
VNPAY_IPN_URL=https://<your-public-HTTPS-host>/api/payments/vnpay/ipn
```

The return URL can be changed to the public HTTPS storefront URL when required
by the merchant portal. The IPN URL must be publicly reachable over HTTPS and
must end exactly with `/api/payments/vnpay/ipn`; VNPAY cannot deliver an IPN to
`localhost`.

Do not point a public tunnel directly at Worker port `8787`: that would also
make its other routes reachable through the tunnel hostname. For local testing,
start the endpoint-only relay in a separate terminal:

```powershell
node scripts/vnpay_ipn_proxy.mjs
```

The relay binds only to `127.0.0.1:8788`, forwards only `GET
/api/payments/vnpay/ipn` to the local Worker, and rejects other paths/methods.
Point the free Cloudflare Quick Tunnel at this relay, not at `8787`:

```powershell
cloudflared tunnel --url http://127.0.0.1:8788
```

Copy the `https://<generated-name>.trycloudflare.com` hostname printed by
`cloudflared` and append `/api/payments/vnpay/ipn` for `VNPAY_IPN_URL`. Quick
Tunnel hostnames are temporary and change when the tunnel is recreated; keep
the tunnel process running during merchant registration and all Sandbox tests.
If it stops or its hostname changes, update both the merchant IPN setting and
`.dev.vars`. Do not expose D1, the FraudGuard API, PostgreSQL, Neo4j, or
Mailpit through a tunnel.

These settings are read by the local Worker from the root `.dev.vars` file.
Do not put either merchant credential in `wrangler.dev.jsonc`, browser
configuration, `js/`, Pages files, or a report. A deployed Worker requires a
separately approved non-production Worker configuration and encrypted Worker
secrets; this repository's production Worker remains disabled for VNPAY by
default. Do not deploy the local settings to production.

## 3. Configure the VNPAY merchant portal

In the Sandbox merchant portal, configure the return URL and IPN endpoint
using the same URLs as `.dev.vars`:

- Return URL: the browser destination in `VNPAY_RETURN_URL`.
- IPN URL: the public HTTPS endpoint in `VNPAY_IPN_URL`.

The return URL sends the browser back with an order reference. The Worker
ignores return parameters as payment evidence. VNPAY must call the IPN endpoint
with its signed transaction result. The Worker checks the signature, merchant
code, transaction reference, amount, and response fields before changing
payment state. Repeated callbacks are idempotent. A successful but late or
suspicious result is recorded for Admin review rather than automatically
fulfilling the order.

## 4. Start and verify

From the repository root:

```powershell
.\start-local.ps1
```

The launcher starts the loopback IPN relay and attempts a Cloudflare Quick
Tunnel when `cloudflared` is installed. On success it prints the current IPN
URL and writes that URL to the ignored local `.dev.vars`; update the IPN URL
in the VNPAY Sandbox portal whenever a restart produces a new hostname. If
Cloudflare temporarily refuses Quick Tunnel provisioning, the local storefront
and backend still start, but no public IPN URL is available until the tunnel
starts successfully.

The launcher starts only missing local services on the configured ports and
checks the storefront/Admin (`http://127.0.0.1:5501`), Worker
(`http://127.0.0.1:8787`), FraudGuard API (`http://127.0.0.1:8000`), databases,
GraphSAGE readiness, Mailpit, product API, and UTF-8 responses. It reports
VNPAY as configured or disabled without printing credentials.

Check the public status response:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/api/payments/vnpay/status
```

The `enabled` field must be `true` before the VNPAY option appears in Checkout.
The response contains no merchant secrets. Complete Sandbox transactions
using VNPAY-issued test instructions only; never enter a real payment card.

## 5. Troubleshooting

- **`enabled: false`**: check that all four variables are present, that
  `VNPAY_ENABLED=true`, and that the IPN URL is HTTPS with the exact path.
  Restart the local Worker after changing `.dev.vars`.
- **Payment option stays hidden**: refresh the storefront after the status
  endpoint reports `enabled: true`; check the browser console and Worker logs
  for request errors.
- **VNPAY cannot call IPN**: check public tunnel reachability and its HTTPS
  certificate, then ensure the path is exactly
  `/api/payments/vnpay/ipn`. The local Worker must remain running.
- **Invalid signature or amount**: confirm the Sandbox merchant code/secret and
  compare the VNPAY transaction reference and amount in the merchant portal.
  Do not manually mark the order paid in Admin.
- **Browser returned but the order is pending**: the browser return is not
  payment confirmation. Check whether VNPAY delivered the IPN. QueryDR polling
  and automated reconciliation are not implemented yet.
- **Authentication failed or cancelled**: the order and cart are retained.
  The customer can retry or choose another method. An authentication failure
  is not treated as fraud by itself; a subsequent attempt is re-evaluated by
  the backend Risk Engine.
- **Admin rejects a captured payment after review**: this workspace has no
  VNPAY refund API integration. Process the refund in the VNPAY merchant portal
  and follow the store's manual refund/audit procedure.

## Hosted payment methods checked on 2026-12-05

With the configured Sandbox merchant, Edge reached the hosted international-card selector
for `INTCARD` and the domestic bank/card selector for `VNBANK`. Sandbox returned
“Ngân hàng thanh toán không được hỗ trợ” for the signed `VNPAYQR` request.
When the same merchant omits `vnp_BankCode`, its hosted selector offers QR and
both card channels. Selecting the app/wallet QR option opens the official QR image
at `/paymentv2/VnPayQR/Transaction/Index.html`. For QR orders the Worker keeps
`VNPAYQR` as the assessed method and omits the bank code from the signed request.
QR verification stopped before scanning or confirming payment. Card-network acceptance, issuer
authentication and settlement still require a cardholder test. Recheck the hosted
channels if the merchant settings change.

## Current integration limits

- This implementation supports VNPAY hosted payment creation and signed IPN
  processing. Local Sandbox configuration and the public IPN relay were verified
  on 2026-12-05. A cardholder Sandbox payment and issuer 3DS remain unverified.
- QueryDR/automated reconciliation is not implemented. Do not infer success
  from a return URL or a generic failure response.
- Refund requests are not sent automatically; a captured payment rejected by
  Admin requires a manual merchant-portal refund.
- The Stripe Elements card form requires Sandbox credentials. A real Stripe test-account confirmation and issuer challenge are still pending.
- `wrangler.test.jsonc` contains test-only fixture values for offline Worker
  tests. They are not merchant credentials and cannot contact VNPAY.

Official references:

- [VNPAY payment API guide](https://sandbox.vnpayment.vn/apis/docs/thanh-toan-pay/pay.html)
- [VNPAY Sandbox registration](https://sandbox.vnpayment.vn/devreg/)

## Cấu hình Credit / Debit Card độc lập bằng Stripe Sandbox

### Kiểm thử xác thực theo đánh giá FraudGuard

Với đơn thẻ được ALLOW trực tiếp, Stripe dùng chính sách 3DS tự động. Với đơn thẻ đã xác minh Passkey hoặc được duyệt thủ công, Worker gửi `payment_method_options[card][request_three_d_secure]=challenge` khi xác nhận PaymentIntent. Stripe.js tiếp tục qua `handleNextAction` khi nhà cung cấp trả `requires_action`. Ngân hàng quyết định cách xác thực thực tế. [Tài liệu Stripe](https://docs.stripe.com/payments/3d-secure/authentication-flow)

Để chạy bài mô phỏng, áp dụng migration 0013 và 0014, cấu hình Worker với `RESEARCH_CARD_3DS=true` và origin storefront chính xác trong `CORS_ORIGINS`. Dùng HTTPS khi triển khai, hoặc HTTP loopback khi phát triển. Checkout yêu cầu nhập thẻ qua Stripe Elements trong Stripe test mode; Stripe chỉ nhận thông tin thẻ để tạo PaymentMethod, còn Worker không nhận PAN/CVC và không tạo PaymentIntent. Chế độ được gắn khi tạo đơn thẻ mới. Khi FraudGuard yêu cầu xác thực, khách nhập mã trong cửa sổ mô phỏng; ALLOW có thể hoàn tất ngay mà không cần bước xác thực. Phiên xác thực dùng một lần, hết hạn sau năm phút, giới hạn năm phiên mỗi đơn trong 15 phút. Mã được kiểm tra phía Worker, không trả về API hay nhúng vào giao diện.

Kết quả mô phỏng được lưu riêng và không ghi nhận tiền đã thu. Để bật trên một Worker deploy HTTPS, đặt biến Worker `RESEARCH_CARD_3DS=true` trong môi trường cần kiểm thử và thêm origin storefront, gồm scheme/host/port nếu có, vào `CORS_ORIGINS`. Production mặc định trong `wrangler.jsonc` hiện không bật biến này; không deploy để thay đổi cấu hình. Chỉ bật ở môi trường nghiên cứu/demo đã xác nhận dùng D1 phù hợp. Mỗi đơn thẻ mới sẽ được gắn chế độ lúc tạo; đơn Stripe hiện hữu không chuyển sang mô phỏng. Để quay về Stripe Sandbox cho đơn mới, đặt `RESEARCH_CARD_3DS=false` và nạp lại cấu hình Worker.

1. Đăng nhập hoặc tạo tài khoản tại [Stripe Dashboard](https://dashboard.stripe.com/register). Chọn Sandbox và bật phương thức Cards trong Payment methods nếu tài khoản hỗ trợ. Dùng cùng một Sandbox cho Dashboard và CLI.
2. Trong mục Developers / API keys của Sandbox, lấy publishable key bắt đầu bằng `pk_test_` và secret key bắt đầu bằng `sk_test_`. Nhập chúng vào `STRIPE_PUBLISHABLE_KEY` và `STRIPE_SECRET_KEY` trong tệp local `.dev.vars` của Worker. Checkout dùng publishable key để hiển thị các Stripe Elements cho số thẻ, ngày hết hạn và CVC ngay khi chọn thẻ. Worker kiểm tra quyết định rủi ro trước khi tạo và xác nhận PaymentIntent trong luồng Stripe thật. [Tài liệu API keys](https://docs.stripe.com/keys)
3. Cài Stripe CLI, chạy `stripe login`, rồi mở một terminal chạy lệnh bên dưới. Giữ terminal này mở khi thử thanh toán. Chép signing secret bắt đầu bằng `whsec_` do chính lệnh listen in ra vào `STRIPE_WEBHOOK_SECRET` trong cùng tệp. [Kiểm tra webhook local](https://docs.stripe.com/webhooks/test)

   ```powershell
   stripe listen --events payment_intent.succeeded,payment_intent.payment_failed --forward-to http://127.0.0.1:8787/api/payments/card/webhook
   ```

4. Khi triển khai cập nhật trên một bản local khác, chạy `npm.cmd run d1:local:migrate`. Nạp lại cấu hình của tiến trình Worker hiện tại. Nếu phải khởi động lại, dừng riêng Worker và chạy `npm.cmd run dev:api` sau khi cổng 8787 đã trống. Trang `http://127.0.0.1:8787/api/payments/card/status` trả `enabled: true` khi đủ ba biến có tiền tố Sandbox. Kiểm tra này chỉ xác nhận cấu hình cục bộ.
5. Mở `http://localhost:5501/#checkout`, chọn Credit / Debit Card, nhập tên chủ thẻ và thông tin test vào các Stripe Elements rồi nhấn tiếp tục. Dùng kịch bản thẻ thử thành công, yêu cầu 3DS và thất bại trong [hướng dẫn Stripe Testing](https://docs.stripe.com/testing). Chỉ đối chiếu trạng thái đã thanh toán sau xác nhận máy chủ. Đối với lỗi xác thực đã xác minh, kiểm tra giỏ hàng, địa chỉ, biểu mẫu thẻ mới và quyết định rủi ro cho lần thử chủ động tiếp theo.
