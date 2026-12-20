## Local FraudGuard AI stack

The local integration uses Cloudflare Pages/Worker/D1 for HoangDZStore and the
existing FraudGuard FastAPI service with PostgreSQL, Neo4j, GraphSAGE, and
Mailpit. Start and verify the complete stack from the repository root:

```powershell
.\start-local.ps1
```

For Windows logon startup, the scheduled task runs the guarded mode:

```powershell
.\start-local.ps1 -AutoStart
```

It skips D1 migrations and regression tests, preserves existing local credentials
and VNPAY IPN settings, and reuses services already passing their readiness
checks. When the verified FraudGuard Quick Tunnel hostname changes, it updates
only the Production Worker's `FRAUDGUARD_API_URL` secret. If automatic startup
fails, double-click `start-local-autostart.cmd`; status and errors are recorded
under `D:\Lockeyhdz\fraudguard-ai\.tools\logs`.
This guarded mode uses a separate FraudGuard tunnel and leaves the VNPAY relay
and configured VNPAY IPN URL untouched.

The script applies only local D1 migrations, builds `dist`, starts missing
local services, and checks database, graph, model, integration-key, product
count, and UTF-8 storefront/Admin readiness. Its isolated D1 safety checks use
the direct Wrangler CLI with per-command and overall deadlines, and startup
commands are logged under the FraudGuard `.tools/logs` directory. The isolated
D1 regression runs in parallel with local startup, while the launcher waits
for it to pass before reporting readiness. When
`cloudflared` is installed, startup also runs a loopback-only relay and a free
Quick Tunnel restricted to the VNPAY IPN route; the generated hostname is
printed at startup and may change after a reboot. It never prints local secrets.
Customer storefront and Admin are served at `http://127.0.0.1:5501` and
`http://127.0.0.1:5501/admin`; Worker API is at `http://127.0.0.1:8787`,
FraudGuard API at `http://127.0.0.1:8000`, and Mailpit at
`http://127.0.0.1:8025`. Local integration keys are held only in ignored
environment files.

Local checkout offers COD and manual bank transfer. VNPAY Sandbox is offered
only after a merchant account, credentials, and a public HTTPS IPN are
configured. Payment is hosted by VNPAY; the store never collects card details
or bank OTPs. A signed IPN is required before a transaction can be confirmed.
See [PAYMENT_SETUP.md](./PAYMENT_SETUP.md) for local Sandbox setup and the
unverified limitations.

## Production architecture

The verified production request path is **Cloudflare Pages → Cloudflare Worker →
D1**. Pages serves the static UI and a public catalog fallback; the browser
requests live products, authentication, and order APIs from the Worker, which
uses D1 (`hoangdzstore-db`). The Python FastAPI/MySQL code under `backend/` is a
separate or legacy system; no evidence currently verifies that production Pages
uses it.

The static catalog is exported from the legacy MySQL `products` table as a
fallback. The export only reads MySQL and writes `data/products.json`; it does
not change the schema or database records. It contains public product fields,
and maps legacy remote image URLs to local, product-ID-based image paths. Users
and orders are never copied to the Pages site.

Run these commands in PowerShell whenever product details or stock change:

```powershell
Set-Location D:\Hoangdz-STORE\backend
.\.venv\Scripts\python.exe -m app.export_products
.\.venv\Scripts\python.exe -m app.export_products --check
Set-Location ..
node scripts\build_pages.mjs
```

The export includes product ID, name, brand, category, description, price,
sale price, local image path, badge, stock, specifications, and active status.
`--check` validates the JSON and verifies every referenced image exists locally.
The Pages build copies only `_headers`, `index.html`, `css/`, `js/`, `assets/`,
and `data/` to `dist/`; it rejects missing image paths and environment files,
and does not include `backend/.env`.

For the focused local Worker API workflow without starting the complete stack:

```powershell
npm run dev:api:demo
```

The complete stack should use `.\start-local.ps1` rather than a separate
Python static server so Pages, Admin, Worker, and CORS all use the same
configured origin.

On `localhost` or `127.0.0.1`, `js/config.js` points the browser to the local
Worker at `http://127.0.0.1:8787`; on public Pages it uses the production Worker
URL. Local CORS allows only `http://localhost:5500`, `http://127.0.0.1:5500`,
`http://localhost:5501`, and `http://127.0.0.1:5501`; production CORS allows only the Pages origin. The local
Worker uses a private `.dev.vars` signing key and an initialized local D1
schema. `start-local.ps1` creates a local integration key if needed, keeps it
matched with the FraudGuard backend, applies local migrations, and checks
GraphSAGE/Neo4j/PostgreSQL before reporting readiness. Never reuse these local
credentials in production.

The exact DEV Pages hostname uses only the DEV Worker and disables visitor-event
uploads while `ANALYTICS_MODE=demo` serves synthetic analytics. Unknown preview
hosts fail closed and do not send analytics events.

The Pages build configuration is root directory `.`, build command
`node scripts/build_pages.mjs`, and output directory `dist`. The project has
Git integration enabled, but the latest deployment trigger is unverified. For
a direct upload, upload the contents of a reviewed build directory only. After
deployment, verify that
`/data/products.json` returns 34 product records and that `assets/images/` files
load. Re-export and redeploy after catalog updates; the published JSON is public,
including its prices, stock, and specifications.

Product browsing starts from the public static catalog as a fallback and
refreshes live catalog data from the Worker when available. A separate
Cloudflare Worker + D1 backend handles login, checkout, order management, and
Admin. The frontend source is configured to use
`https://hoangdz-store-api.hoangdz0283.workers.dev`. The remote D1 database
`hoangdzstore-db` has migrations `0001` and `0004` verified as applied;
`0002` and `0003` remain pending. The original MySQL database `hoangdz_store`
is a separate legacy source, not a verified D1 backup. The Pages site must be
rebuilt and deployed separately before frontend changes in this worktree become
public. See
[`CLOUDFLARE_WORKER.md`](./CLOUDFLARE_WORKER.md) for the safe cutover steps.

## Frontend test status

Status reflects only the evidence recorded here. Automated Worker API tests use
an isolated local D1 database; they do not prove the frontend UI or production
write flows.

| Chức năng | Trạng thái | Kiểu kiểm thử | Bằng chứng / giới hạn |
|---|---|---|---|
| Trang chủ | Đạt | Thủ công, production | `https://hoangdzstore.pages.dev/` tải HTTP 200 và hiển thị đúng tiêu đề. |
| Hiển thị 34 sản phẩm | Đạt | Build tự động + production browser | Pages build xác nhận 34 sản phẩm; production hiển thị 12 ban đầu, “Xem thêm” lên 34; Worker GET trả 34. |
| Tìm kiếm và lọc sản phẩm | Đạt | Thủ công, production + local preview | Production tìm “iPhone 16 Pro Max” trả 1 kết quả; bộ lọc Apple từng trả 8 kết quả trên local preview. |
| Chi tiết sản phẩm | Đạt | Thủ công, local preview | Modal chi tiết mở và hiển thị tên cùng thông số sản phẩm. |
| Giỏ hàng | Đạt | Thủ công, production | Thêm sản phẩm vào giỏ; checkout thành công và giỏ được xóa sau khi Worker xác nhận đơn. |
| Đăng ký | Đạt | Tự động API + production UI | Dữ liệu synthetic `@example.invalid` đăng ký HTTP 201; tài khoản thử đã được xóa. |
| Đăng nhập | Đạt | Tự động API + production UI | Đăng nhập HTTP 200, lấy profile HTTP 200 bằng tài khoản synthetic; không dùng tài khoản khách hàng thật. |
| Đăng xuất | Đạt | Thủ công, production UI | Đăng xuất thành công và token bị xóa khỏi localStorage. |
| Đặt hàng | Đạt | API tests + production UI | Đơn COD thử HTTP 201, được hủy ngay; stock sản phẩm trở lại giá trị ban đầu và đơn thử đã được xóa. |
| Lịch sử đơn hàng | Source hiện tại có lịch sử trạng thái | API tests + synthetic browser | Migration `0004` đã được xác minh trong `d1_migrations` và bảng tồn tại trên production; Worker/Pages source hiện tại chưa được xác minh là đã deploy. Đơn cũ không có sự kiện lịch sử sẽ không được backfill. |
| Trang quản trị | Chưa hoạt động production | API tests + read-only production check | Worker production hiện trả 404 cho `/api/admin/analytics`; source test cục bộ xác nhận 401 khi chưa đăng nhập và 403 với customer. Không tạo Admin hoặc đổi role. |
| Kết nối Cloudflare Worker API | Đạt | Tự động + thủ công, chỉ đọc | Pages production tải `js/config.js` trước `js/app.js`; browser ghi nhận GET `/api/products` tới Worker đúng URL, không lỗi. Worker health HTTP 200, preflight HTTP 204, phản hồi lỗi auth giữ đúng CORS; sản phẩm API trả 34 mục. |
| B4 chatbot FAQ/sản phẩm/đơn hàng | Đạt cục bộ; production chưa bật | Worker API tests + public status GET | Source có FAQ/D1 và tra cứu đơn theo chủ sở hữu; Worker production hiện trả `available:false`. |
| B4 kết nối AI | Chưa xác minh production | Source review, chưa inference | `AI_MODEL` được cấu hình trong `wrangler.jsonc`; quyền truy cập, plan và quota tài khoản chưa xác minh. Không chạy inference. |
| B5 sự kiện R2 + đồng ý analytics | Đạt cục bộ | Worker API tests + Pages build | Synthetic JSONL 90 ngày, R2 mock put/get/list/lỗi và R2 local đã qua test. Production R2/API chưa xác minh; không ghi production. |
| B6 phân tích Admin | Đạt cục bộ; production API chưa có | Worker API tests + Pages build + public GET | Source kiểm tra Admin, các khoảng thời gian GMT+7 và dữ liệu rỗng; dashboard có 7 chuỗi biểu đồ và nhãn Demo/Production. Worker production hiện trả 404 cho analytics. |

Worker và Pages đã được deploy trong các phiên trước; các thay đổi local chưa
được deploy và source/version Worker production hiện tại chưa được xác minh.
Các kết quả production trong bảng trên là bằng chứng lịch sử, không phải kiểm
tra mới. Lần chạy local mới nhất ngày 2026-11-26 có 67/67 API tests qua 3 file
test bằng D1/R2 cô lập; helper reset có 4 test synthetic sau hardening. Browser
E2E qua Worker/D1 local chưa chạy vì việc khởi tạo schema và seed dữ liệu cần
phê duyệt riêng. Không dùng kết quả local này để kết luận production đã đạt.

Counts D1 thay đổi trong lúc kiểm thử production của phiên trước so với
baseline; các marker của tài khoản và đơn thử đều bằng 0 sau cleanup. Không xóa
các hàng không có marker thử nghiệm, vì có thể là hoạt động production đồng
thời. Thay đổi B4-B6 hiện tại không ghi D1/MySQL production và không deploy.

## B4-B6 local implementation status

The current source adds a fallback chatbot backed by FAQ configuration and live
D1 product search, including structured product specifications. Customer order
lookup checks ownership in the Worker. Product recommendations can use Workers
AI to select only product IDs already returned from D1; the Worker renders all
names, prices, stock, and specifications from D1. Without a selected Workers AI model, the UI explicitly says
“Chưa kết nối AI, đang dùng tìm kiếm và FAQ”; it does not claim to use AI.
The backend uses only the Workers AI binding `AI`; `AI_MODEL` is set in the
local `wrangler.jsonc`, but production configuration and account access are
unverified. No inference has been made. Wrangler's read-only catalog list found
`@cf/aisingapore/gemma-sea-lion-v4-27b-it`; the free allocation and model
pricing are documented, but account entitlement and plan-specific billing are
not verified. The owner must verify plan and quota before setting a model.
Setup is documented in
[`CLOUDFLARE_WORKER.md`](./CLOUDFLARE_WORKER.md). Product, price, inventory,
policy, and order facts stay on deterministic FAQ/D1/authenticated paths
instead of being generated by AI.

Analytics B5/B6 now use synthetic Demo data only. The Worker builds an
in-memory R2-shaped Demo Storage containing 150 generated users and 500 JSONL
events across 90 days, including page/product views, searches, cart additions,
checkout starts, orders, and chatbot interactions. Production
`wrangler.jsonc` sets `ANALYTICS_MODE=demo` and has no R2 binding; Demo reports
do not read or write analytics events, products, or orders in D1. The dashboard
shows **SYNTHETIC DEMO DATA** and its Admin API still checks the account role in
D1. Demo event intake is rejected. Tests use isolated local storage bindings
and in-memory adapters only; no real R2 bucket is required or contacted.

The latest local suite covers 51 Worker API and Pages middleware tests, including chatbot fallback
when Workers AI is unavailable, synthetic Demo Storage put/get/list and error
cases, range boundaries, and Admin-only demo routing.
It does not certify account-specific AI model access or a valid Admin account/UI workflow. For the dashboard demo use
`npm run dev:api:demo`, which uses `wrangler.dev.jsonc` and `--local`.

## Thu thập lượt truy cập

Middleware Basin hiện fail-closed và mặc định không gửi dữ liệu. Chỉ cấu hình
các biến sau sau khi chủ dự án duyệt việc bật tracking:

- `BASIN_TRACKING_ENABLED=true` (chỉ giá trị chính xác này bật tracking).
- `BASIN_INGEST_URL`: URL ingest do nhóm cung cấp.
- `BASIN_GROUP_ID`: mã nhóm Basin do chủ dự án xác nhận.
- `IP_HASH_SALT`: salt bí mật ngẫu nhiên dài ít nhất 32 byte; không lưu trong repo.

Middleware chỉ gửi GET trang HTML khi khách đã đồng ý qua banner hiện có
(cookie `hoangdz_analytics_consent=granted`), Cloudflare cung cấp IP, URL ingest
là HTTPS và cấu hình đầy đủ. IP chỉ được HMAC-SHA-256; IP thô không được gửi.
Thiếu bất kỳ điều kiện nào thì bỏ qua tracking. Tracking chưa được bật trong
Cloudflare ở lượt này; trạng thái deploy/thực thi Pages Functions vẫn chưa xác
minh. Basin Catalog giữ chế độ dữ liệu mẫu, không kết nối R2.

Kết quả audit, route inventory, migration/backup status, giới hạn kiểm thử và
các bước production cần duyệt được ghi tại
[`docs/AUDIT_NOTES.md`](./docs/AUDIT_NOTES.md).

Chạy dashboard Basin cục bộ:

```bash
cd basinCatalog
python -m venv .venv
pip install -r requirements.txt
cp .env.example .env
# Điền cấu hình cần thiết vào .env
streamlit run app.py
```

Không commit file `.env`; file này có thể chứa thông tin truy cập R2.