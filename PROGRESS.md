# PROGRESS

## Trạng thái tích hợp local
- Giữ HoangDZStore làm storefront; FraudGuard AI là thương hiệu hiển thị. Admin ở route riêng `/admin`, không có nút quản trị trong Customer.
- Request path local: Pages `5501` → Worker `8787`/D1 → FraudGuard API `8000` → PostgreSQL + Neo4j + checkpoint GraphSAGE; Mailpit `8025` nhận email OTP.
- Local integration key nằm trong file môi trường bị ignore. `start-local.ps1` tạo key ngẫu nhiên nếu thiếu, đồng bộ hai đầu, không in secret, và fail nếu giá trị hiện có bị lệch.
- Checkout dùng inference GraphSAGE thật từ checkpoint `20261204T053748Z-5a1eb4a4`; không huấn luyện lại. Risk Engine và Worker thực thi kết quả, không tin quyết định từ Frontend.
- Checkout giữ COD/chuyển khoản; VNPAY Sandbox dùng trang thanh toán host chính thức khi merchant/IPN HTTPS được cấu hình. Customer không có form thẻ, không thu thập PAN/CVV/OTP ngân hàng và không có nút ép kết quả.
- Worker tạo mã giao dịch duy nhất và URL HMAC-SHA512, xác minh chữ ký/merchant/số tiền/mã giao dịch từ IPN, ghi event fingerprint để chống callback lặp, và đưa kết quả thành công đến muộn/đáng ngờ vào REVIEW. Admin không thể tự đánh dấu VNPAY đã thanh toán.
- Sau một payment failure, lần thử tiếp theo đánh giá lại rủi ro phía Worker; CHALLENGE/REVIEW/DENY được chặn trước khi tạo payment attempt mới. Lịch sử failure được đưa vào feature `failed_payments`.
- VNPAY credentials chưa có trong môi trường local; cấu hình mặc định vẫn disabled. Test suite dùng fixture merchant giả lập để kiểm tra signing/IPN mà không kết nối hoặc báo thành công với cổng thật.
- Email OTP đã gửi và xác minh qua Mailpit. Admin approve/reject giao dịch REVIEW hoạt động và ghi audit. Passkey có test backend/Worker, nhưng ceremony browser chưa có credential thật để kiểm chứng.

## Kiểm chứng vận hành
- GraphSAGE evaluation trả model version hiện có và inference status `complete`; PostgreSQL/Neo4j/integration health đều `ready`.
- Checkout live tạo được ALLOW, CHALLENGE và REVIEW bằng dữ liệu QA tổng hợp; review approve chuyển thành ALLOW, reject chuyển thành DENY/hủy đơn.
- Challenge chưa OTP bị chặn HTTP 409; challenge đã OTP được phép tiến trạng thái HTTP 200.
- Worker tests xác minh URL VNPAY Sandbox có chữ ký, idempotency, callback sai chữ ký/sai số tiền/thiếu mã giao dịch, callback trùng, late success vào REVIEW, authentication failure, và adaptive ALLOW/CHALLENGE/REVIEW/DENY khi retry.
- Chưa xác minh giao dịch Sandbox thực tế hoặc ngân hàng/3DS vì thiếu merchant credential và IPN HTTPS công khai. QueryDR chưa triển khai; trạng thái chờ phải dựa IPN đã ký.
- Local D1 migration `0010_vnpay_payment_state.sql` đã áp dụng sau khi tạo bản export an toàn; ledger hiện không còn migration chờ. Không áp dụng migration từ xa hoặc deploy.
- Regression mới nhất: Worker/API 89 test, typecheck, build Pages (34 sản phẩm), UTF-8 test (24 file), D1 migration-safety suite và FraudGuard integration/Passkey tests đều PASS.
- Admin `/admin` tải danh sách 34 sản phẩm; thao tác lưu lại sản phẩm #1 với dữ liệu hiện có trả HTTP 200. Đây chưa phải kiểm thử đầy đủ create/toggle/customer CRUD.
- API trả 34 sản phẩm. Catalog ban đầu hiển thị 12 item và “Xem thêm” nạp lần lượt 24 rồi 34; 31 card DOM ban đầu gồm các kệ trang chủ và catalog đầu tiên, không phải mất 3 sản phẩm.
- `start-local.ps1` kiểm tra local D1 migrations, build, cổng dịch vụ, PostgreSQL, Neo4j, GraphSAGE, integration key, Pages/Admin HTTP và UTF-8.
- 05/12/2026: luồng thẻ demo đã loại dropdown thẻ thử nghiệm khỏi Checkout; 3DS mô phỏng chỉ hiện cửa sổ nhập mã, thành công/ký xác thực thất bại/hủy quay lại Checkout và giữ giỏ/địa chỉ. Mã demo chỉ được kiểm tra trong Worker, không có trong HTML/JavaScript hoặc phản hồi API.
- Dọn preview: giữ Pages `5501` và Worker `8787`; `5502` và `5503` đã đóng. Listener `5500` PID `272` thuộc cây tiến trình không xác định nên không bị dừng.

## Cần lưu ý
- DENY tự động từ checkout live rủi ro tổng hợp chưa được tái tạo; Worker/API tests bao phủ nhánh và cổng payment retry.
- Passkey browser ceremony và thanh toán VNPAY Sandbox cần credential thật; Stripe chưa được tích hợp.
- Graph visualization/model evaluation chưa có trong Admin tích hợp; CRUD Admin mới kiểm tra thao tác sửa không đổi dữ liệu, chưa kiểm tra đầy đủ create/toggle/customer.
- Đơn #10–#23 đã hủy; tài khoản/lịch sử graph synthetic dùng để thử vẫn còn trong D1/Neo4j local và không phải số liệu nghiên cứu.
- Kết quả local không chứng minh code đã deploy hoặc cấu hình production đã đạt.

## Cloudflare DEV demo release — 2026-12-07

### Phiên bản đang chạy
- Pages project `hoangdzstore-dev`; deployment mới nhất trên nhánh `main`: `c36bc618-cbd2-4449-abd5-b7e489b43e4d` (`https://c36bc618.hoangdzstore-dev.pages.dev`).
- URL chính: `https://hoangdzstore-dev.pages.dev/`. Admin: `https://hoangdzstore-dev.pages.dev/admin`. `/admin.html` chuyển hướng HTTP 308 sang `/admin`.
- Worker `hoangdz-store-api-dev`: version `a38c2864-4fc2-49f0-b1d1-926e44cd33e2`; endpoint `https://hoangdz-store-api-dev.hoangdz0283.workers.dev`.
- Worker binding là D1 `hoangdzstore-db-dev` (`e448644f-23cf-4a2e-bd4a-38e73b1a5598`). D1 metadata báo 18 bảng; remote migration list báo không còn migration chờ. Read-only `COUNT(*)` tại thời điểm ghi nhận cho thấy 5 đơn hàng. Không có dữ liệu nào được ghi hoặc sửa trong lần nghiệm thu này; số 5 khác con số 4 đã nêu trước đó.
- DEV CORS chỉ cho phép origin Pages chính và deployment hash hiện hành; `CHECKOUT_WRITE_FREEZE=false`, `RESEARCH_CARD_3DS=true`. Stripe status từ origin Pages báo enabled/research và `pk_test`; VNPAY báo Sandbox với `VNPAYQR`, `VNBANK`, `INTCARD`.

### Bằng chứng nghiệm thu và giới hạn
- Pages root, `/admin`, `js/config.js` và Worker `/health` trả thành công; Pages deployment list xác nhận `c36bc618...` là deployment mới nhất. Không redeploy trong lần chốt này.
- Worker health trả HTTP 200; browser status xác nhận chế độ research 3DS và Stripe test key prefix. VNPAY status báo Sandbox.
- `fraudguard-ai/health-check.ps1 -RequireModel -RequirePortableDatabases` đạt: PostgreSQL, Neo4j connected; API `ok`; model `ready`, health metadata `source=synthetic`.
- FraudGuard Quick Tunnel và proxy port `8790` đang hoạt động. POST không xác thực tới route integration qua Tunnel trả 401; `/docs` trả 404. Không gửi evaluation mới. cloudflared log có lỗi lặp lại DNS resolver timeout sau khi tunnel kết nối; kiểm tra HTTP bên ngoài vẫn nhận phản hồi từ proxy.
- Chưa xác minh trong lần chốt này: Worker gửi evaluation mới qua Tunnel; đăng ký/đăng nhập thành công với tài khoản hợp lệ; các nhánh checkout/3DS trên browser, trang xác nhận/lịch sử; Stripe webhook delivery và giao dịch VNPAY Sandbox thật. Không có giao dịch thanh toán hoặc đơn mới được tạo.
- Không kiểm tra lại Billing; không tạo Cloudflare resource, không chạy migration, không deploy lại.

### Rollback record
- Pages hiện tại: `c36bc618-cbd2-4449-abd5-b7e489b43e4d`; deployment trước đó: `0314a60a-2e85-43c7-9508-c0f869288827`. Rollback Pages thực hiện trong Cloudflare Dashboard → Pages → `hoangdzstore-dev` → Deployments; bản trước đó chưa có hostname resolver DEV hiện tại.
- Worker hiện tại: `a38c2864-4fc2-49f0-b1d1-926e44cd33e2`; version liền trước trong danh sách: `007098f5-0895-426e-997b-a1aebc68cdcf`. Chỉ rollback khi cần; version cũ có thể không cho phép CORS từ deployment Pages hiện tại.
- Worker rollback CLI đã xác nhận: `node node_modules\wrangler\bin\wrangler.js rollback <VERSION_ID> --name=hoangdz-store-api-dev --config=wrangler.remote-dev.draft.jsonc`. Chưa thực hiện rollback.

### Khởi động sau khi tắt máy
1. Khởi động backend và các database portable:
   ```powershell
   Set-Location D:\Lockeyhdz\fraudguard-ai
   .\start-local.ps1 -PortableDatabases
   .\health-check.ps1 -RequireModel -RequirePortableDatabases
   ```
2. Trong terminal thứ hai, từ `D:\Hoangdz-STORE`, khởi động proxy local-only đã lưu. Nó chỉ bind `127.0.0.1:8790`, chỉ nhận `POST /api/integration/evaluate`, yêu cầu `X-Integration-Key`, và chuyển tiếp tới FastAPI port `8000`:
   ```powershell
   Set-Location D:\Hoangdz-STORE
   node .\scripts\fraudguard_tunnel_proxy.mjs
   ```
3. Trong terminal thứ ba, khởi động Tunnel tới proxy — không trỏ trực tiếp tới FastAPI:
   ```powershell
   & 'C:\Users\DELL\AppData\Local\Programs\Cloudflare\cloudflared\cloudflared.exe' tunnel --url http://127.0.0.1:8790 --no-autoupdate
   ```
4. Đây là Quick Tunnel; hostname mới được in trong output sau mỗi lần khởi động. Cập nhật secret URL trên Worker DEV bằng lệnh tương tác (không đưa giá trị vào chat hoặc file):
   ```powershell
   Set-Location D:\Hoangdz-STORE
   node node_modules\wrangler\bin\wrangler.js secret put FRAUDGUARD_API_URL --name=hoangdz-store-api-dev --config=wrangler.remote-dev.draft.jsonc
   ```
   Giữ nguyên `FRAUDGUARD_API_KEY`; không cập nhật secret này trừ khi có sự cố luân chuyển khóa.
- `scripts/fraudguard_tunnel_proxy.mjs` được kiểm tra độc lập trên port `18791`: route ngoài allowlist trả 404, thiếu key 401, key sai với payload hợp lệ 403. Kiểm tra xác nhận key sai bị từ chối trước khi ghi evaluation; launcher không lưu hoặc in secret.
- Quick Tunnel không đảm bảo uptime; sau khi hostname đổi phải cập nhật `FRAUDGUARD_API_URL`. Không dùng tunnel cho VNPAY và không dừng Tunnel VNPAY hiện có.
