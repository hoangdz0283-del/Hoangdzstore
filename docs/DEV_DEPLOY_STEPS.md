# FraudGuard AI • Triển khai DEV từ PowerShell

Chỉ dành cho người vận hành ở giai đoạn 2. Chạy từng khối, dừng ngay khi có lỗi. Không dùng cấu hình production. Giữ cửa sổ C xuyên suốt để các biến đường dẫn còn hiệu lực. Các lệnh bên dưới có thao tác remote và ghi dữ liệu DEV.

## Cấu hình DEV trên máy mới

Git bỏ qua `wrangler.remote-dev.draft.jsonc` và ảnh trong `artifacts/`. Tại thư mục gốc, tạo file DEV một lần trước khi chạy kiểm tra DEV. Lệnh dừng nếu file đã có. Mẫu dùng URL giữ chỗ để preflight chặn triển khai cho đến khi bạn điền URL HTTPS của FraudGuard DEV.

~~~powershell
node --input-type=module -e "import fs from 'node:fs'; import {DEV_BACKUP_TARGET as t} from './scripts/dev_remote_safety.mjs'; const template=fs.readFileSync('docs/wrangler.remote-dev.example.jsonc','utf8'); fs.writeFileSync('wrangler.remote-dev.draft.jsonc',template.replace('DEV_ACCOUNT_ID',t.accountId).replace('DEV_DATABASE_ID',t.databaseId),{flag:'wx'});"
~~~

## 1. FastAPI và Tunnel

**Cửa sổ A.** Dùng môi trường sandbox đã cài ở máy này. Xác nhận backend/.env và các DB portable đều của DEV. FastAPI có thể khởi tạo dữ liệu lúc khởi động. Lưu một khóa DEV ngẫu nhiên tối thiểu 32 ký tự ASCII trong trình quản lý mật khẩu. Dùng cùng giá trị cho FRAUDGUARD_INTEGRATION_KEY phía FastAPI và FRAUDGUARD_API_KEY phía Worker. Không ghi khóa vào lệnh, Git hoặc chat.

~~~powershell
$ErrorActionPreference = 'Stop'
Set-Location D:\Lockeyhdz\fraudguard-ai
if (!(Test-Path .\backend\.env)) { throw 'Chưa cấu hình backend DEV' }
if (!(Get-NetTCPConnection -State Listen -LocalPort 8000 -ErrorAction SilentlyContinue)) {
    $key = Read-Host 'FRAUDGUARD_INTEGRATION_KEY DEV' -AsSecureString
    if ($key.Length -lt 32) { throw 'Cần ít nhất 32 ký tự' }
    try {
        $env:FRAUDGUARD_INTEGRATION_KEY = [Net.NetworkCredential]::new('', $key).Password
        .\start-local.ps1 -PortableDatabases
    } finally {
        Remove-Item Env:FRAUDGUARD_INTEGRATION_KEY -ErrorAction SilentlyContinue
        $key.Dispose()
    }
}
$health = Invoke-RestMethod http://127.0.0.1:8000/api/health -TimeoutSec 15
if ($health.status -ne 'ok' -or $health.graph -ne 'connected' -or $health.model.status -ne 'ready' -or $health.model.model -ne 'GraphSAGE') { throw 'Chưa sẵn sàng. Kiểm tra Neo4j và checkpoint GraphSAGE.' }
~~~

Script của dự án khởi động cả các dịch vụ local liên quan. Nếu cổng 8000 đã mở, xác minh đó là đúng FastAPI DEV và dùng đúng khóa đã cấu hình. Không chạy chồng server. Nếu chưa có DB portable, hoàn tất cài đặt theo README của FraudGuard trước.

Để tránh công khai Admin, tài khoản, docs và health, chạy tiếp proxy giới hạn đường dẫn sau trong cửa sổ A. Proxy chỉ chuyển POST đánh giá sang FastAPI cục bộ, không chuyển tiếp redirect. Khóa do FastAPI đối chiếu. Dùng cho thử nghiệm có giám sát, dừng bằng Ctrl+C.

~~~powershell
$py = @('.\backend\.venv\Scripts\python.exe','.\.tools\python\python.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1
if (!$py) { throw 'Thiếu Python của FraudGuard' }
@'
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http.client import HTTPConnection
class Dev(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self): self.send_error(404)
    def do_POST(self):
        if self.path != '/api/integration/evaluate': return self.send_error(404)
        key = self.headers.get('X-Integration-Key')
        if not key: return self.send_error(403)
        length = self.headers.get('Content-Length', '')
        if not length.isdigit() or not 0 < int(length) <= 262144: return self.send_error(413)
        upstream = HTTPConnection('127.0.0.1', 8000, timeout=15)
        try:
            upstream.request('POST', self.path, self.rfile.read(int(length)),
                             {'Content-Type':'application/json','X-Integration-Key':key})
            r = upstream.getresponse()
            body = r.read() if r.status == 200 else b'{}'
            self.send_response(r.status)
            self.send_header('Content-Type','application/json')
            self.send_header('Content-Length',str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        finally:
            upstream.close()
ThreadingHTTPServer(('127.0.0.1', 8011), Dev).serve_forever()
'@ | & $py -
~~~

**Cửa sổ B.** Cài cloudflared nếu thiếu rồi mở lại PowerShell. Giữ tiến trình Quick Tunnel chạy trong suốt buổi thử nghiệm.

~~~powershell
if (!(Get-Command cloudflared -ErrorAction SilentlyContinue)) {
    winget install --id Cloudflare.cloudflared --exact
}
~~~

**[Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)** không cần tài khoản hay domain riêng để mở tunnel. Dễ thử, URL trycloudflare.com tạm thời, có thể đổi khi khởi động lại. Khi đổi URL phải cập nhật và triển khai lại Worker DEV. Không dùng URL của người khác vì Worker gửi khóa tích hợp đến đó.

~~~powershell
cloudflared tunnel --url http://127.0.0.1:8011
~~~

Ghi lại origin HTTPS do chính tiến trình này cấp. Dịch vụ chỉ hoạt động khi máy, proxy, FastAPI và tunnel còn chạy. URL có thể thay đổi mỗi lần khởi động. Khi đổi URL, làm theo mục 6. Tài khoản và domain riêng không bắt buộc để tạo Quick Tunnel.

## 2. Cửa sổ C • preflight, Billing và secret

Kiểm tra Billing Free tier, hạn mức và dịch vụ tính phí trong Dashboard. Tài khoản Cloudflare vẫn cần cho Worker, D1 và Pages kể cả khi chọn Quick Tunnel. Chỉ nhập origin HTTPS do bạn kiểm soát. Các kiểm tra DNS phản ánh thời điểm chạy preflight, không chứng minh quyền sở hữu hostname.

~~~powershell
$ErrorActionPreference = 'Stop'
Set-Location D:\Hoangdz-STORE
if ((git branch --show-current) -ne 'feature/checkout-address') { throw 'Sai nhánh' }
$cfg = (Resolve-Path .\wrangler.remote-dev.draft.jsonc).Path
$wr = (Resolve-Path .\node_modules\.bin\wrangler.cmd).Path
$utf8 = [Text.UTF8Encoding]::new($false)
$original = [IO.File]::ReadAllText($cfg)
$placeholder = 'https://replace-with-your-dev-tunnel.invalid'
$risk = (Read-Host 'Origin HTTPS tunnel DEV').Trim().TrimEnd('/')
if ($risk -notmatch '^https://[a-z0-9-]+[.]trycloudflare[.]com$' -or !$original.Contains($placeholder)) { throw 'Kiểm tra URL và placeholder trong config DEV' }
$normal = $original.Replace($placeholder,$risk)
[IO.File]::WriteAllText($cfg,$normal,$utf8)
function Assert-DevExit { if ($LASTEXITCODE -ne 0) { throw "Dừng vì lệnh trả mã $LASTEXITCODE" } }
try {
    node scripts/check_remote_dev_config.mjs
    Assert-DevExit
    $code = curl.exe -sS --max-time 15 -o NUL -w '%{http_code}' -X POST "$risk/api/integration/evaluate" -H 'Content-Type: application/json' --data '{}'
    Assert-DevExit
    if ($code -ne '403') { throw 'Proxy chưa trả 403 cho yêu cầu thiếu khóa. Kiểm tra tunnel.' }
} catch {
    if ([IO.File]::ReadAllText($cfg) -ceq $normal) { [IO.File]::WriteAllText($cfg,$original,$utf8) }
    throw
}
& $wr login
Assert-DevExit
& $wr whoami
Assert-DevExit
~~~

Đối chiếu tài khoản với cấu hình, Worker hoangdz-store-api-dev, D1 hoangdzstore-db-dev và Pages hoangdzstore-dev. Kiểm tra Worker DEV đang tồn tại, không còn binding chuyển IPN sang production, không còn binding D1 lạ. Nếu bản remote cũ còn liên kết production, dừng và xử lý cô lập trước khi thay đổi secret hoặc thử IPN. Chỉ bạn chạy dòng xác nhận tiếp theo khi đã kiểm chứng Billing. Không dùng setx.

~~~powershell
$env:HOANGDZ_CONFIRM_ZERO_COST = '1'
~~~

[Wrangler secret put](https://developers.cloudflare.com/workers/configuration/secrets/) có thể phát hành phiên bản Worker ngay. **Chỉ định nghĩa hàm lúc này. Gọi sau khi đã backup, kiểm tra ledger và xác nhận Worker DEV hiện hữu an toàn.** Không khởi tạo Worker mới bằng secret put. Nếu đã có secret, đối chiếu trong kho bảo mật, bỏ qua tên đã đúng. Không xoay SECRET_KEY của hệ thống đang hoạt động vì ảnh hưởng phiên và định danh. Không in giá trị.

| Thứ tự | Binding | Khi cần |
|---|---|---|
| 1 | SECRET_KEY | Bắt buộc ngay để Worker hoạt động. Giữ nguyên nếu đã có, tối thiểu 32 ký tự. |
| 2 | FRAUDGUARD_API_KEY | Bắt buộc trước khi đặt đơn, kể cả COD. Trùng FRAUDGUARD_INTEGRATION_KEY của FastAPI DEV. |
| 3 | STRIPE_SECRET_KEY | Để sau, chỉ cho Stripe TEST. |
| 4 | STRIPE_WEBHOOK_SECRET | Để sau, webhook TEST tại /api/payments/card/webhook của Worker DEV. |
| 5 | STRIPE_PUBLISHABLE_KEY | Để sau, cùng tài khoản TEST với bước 3. |
| 6 | VNPAY_HASH_SECRET | Để sau, chỉ merchant Sandbox. |
| 7 | VNPAY_TMN_CODE | Để sau, mã merchant Sandbox 8 ký tự. |

Hai giá trị công khai STRIPE_PUBLISHABLE_KEY và VNPAY_TMN_CODE dùng binding secret để giữ nguyên danh sách vars. Khi chưa cấu hình thanh toán, nghiệm thu COD trước. Không nhập giá trị giả. Chỉ kích hoạt kiểm thử cổng khi đã kiểm tra webhook, IPN và Return URL đều trỏ DEV.

~~~powershell
function Set-DevSecrets {
    param([ValidateSet('Core','Stripe','VNPAY')][string]$Group = 'Core')
    if ($env:HOANGDZ_CONFIRM_ZERO_COST -ne '1') { throw 'Chưa xác nhận Billing' }
    if ([IO.File]::ReadAllText($cfg) -cne $normal) { throw 'Config DEV đã đổi' }
    node scripts/check_remote_dev_config.mjs
    Assert-DevExit
    & $wr secret list --config $cfg
    Assert-DevExit
    $bindings = @{
        Core = @('SECRET_KEY','FRAUDGUARD_API_KEY')
        Stripe = @('STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET','STRIPE_PUBLISHABLE_KEY')
        VNPAY = @('VNPAY_HASH_SECRET','VNPAY_TMN_CODE')
    }
    foreach ($name in $bindings[$Group]) {
        $answer = Read-Host "$name - NEW để nhập, KEEP nếu đã đúng"
        if ($answer -eq 'KEEP') { continue }
        if ($answer -ne 'NEW') { throw 'Dừng đặt secret' }
        & $wr secret put $name --config $cfg
        Assert-DevExit
    }
}
~~~

## 3. Giai đoạn 2 • backup, mã hóa và ledger

Dùng cùng cửa sổ C. Lưu bản sao ở vị trí riêng được bảo vệ ngoài repo. SQL gốc vẫn là bản rõ. Cất mật khẩu riêng, giữ archive và manifest cạnh nhau đúng đường dẫn. Không sửa manifest.

~~~powershell
$db = 'hoangdzstore-db-dev'
function Save-DevArchive {
    param([switch]$Frozen)
    $dir = Join-Path $env:LOCALAPPDATA 'HoangdzStore\backups'
    $sql = Join-Path $dir ("dev-" + [guid]::NewGuid().ToString('N') + ".sql")
    if ($Frozen) {
        npm.cmd run d1:backup:dev -- --frozen --output "$sql"
    } else {
        npm.cmd run d1:backup:dev -- --output "$sql"
    }
    Assert-DevExit
    npm.cmd run d1:backup:dev:encrypt -- "$sql"
    Assert-DevExit
    $env:HOANGDZ_DEV_D1_BACKUP_ARCHIVE = "$sql.aes256"
    $env:HOANGDZ_ENCRYPTED_D1_BACKUP = "$sql.aes256"
}
function Show-DevLedger {
    & $wr d1 execute $db --remote --config $cfg --command 'SELECT id, name, applied_at FROM d1_migrations ORDER BY id;'
    Assert-DevExit
}
Save-DevArchive
Show-DevLedger
~~~

Đối chiếu SELECT với workers/migrations. Nếu thiếu bảng ledger, có khoảng trống, thiếu 0001–0006, hoặc thiếu ngoài phần cuối liên tiếp 0007–0019, dừng. Không tự import SQL hoặc áp dụng migration trực tiếp. Kiểm tra riêng ảnh hưởng 0018 đến các challenge cũ. Khi đã xác nhận điều kiện mục 2, đặt secret cần thiết trong cửa sổ bảo trì.

~~~powershell
Set-DevSecrets -Group Core
# Tùy chọn sau khi có khóa TEST và Sandbox. Bỏ dấu # khi sẵn sàng.
# Set-DevSecrets -Group Stripe
# Set-DevSecrets -Group VNPAY
~~~

## 4. Chỉ khi còn migration

Nếu đã đến 0019 và không còn pending, bỏ qua toàn bộ mục 4. Nếu cần migration, ngừng nhận lưu lượng thử nghiệm, chờ giao dịch và webhook đang chạy kết thúc. Freeze chỉ khóa các thao tác Checkout được Worker nhận diện. Nó không khóa mọi ghi D1. Không đăng ký tài khoản hoặc ghi dữ liệu trong thời gian này.

Chế độ --freeze triển khai mã Worker hiện tại cùng cấu hình khóa. Bảo đảm không có traffic phụ thuộc schema mới trước khi chạy. Nếu deploy hoặc probe thất bại, kiểm tra trạng thái thực tế trước khi tiếp tục. Không tự động mở khóa khi có lỗi.

~~~powershell
$frozen = $normal.Replace('"CHECKOUT_WRITE_FREEZE": "false"','"CHECKOUT_WRITE_FREEZE": "true"')
if ($normal -eq $frozen -or [IO.File]::ReadAllText($cfg) -cne $normal) { throw 'Config DEV đã đổi' }
[IO.File]::WriteAllText($cfg,$frozen,$utf8)
node scripts/check_remote_dev_config.mjs frozen
Assert-DevExit
npm.cmd run deploy:api:dev -- --freeze
Assert-DevExit
Save-DevArchive -Frozen
Show-DevLedger
~~~

Sau khi duyệt lại ledger, chạy khối này. Script so sánh bản export hiện tại với hash SQL đã mã hóa và kiểm tra trạng thái Worker trước khi apply. Nếu hash lệch, tìm nguồn ghi rồi tạo archive mới khi vẫn khóa. Không bỏ qua kiểm tra.

~~~powershell
try {
    $env:HOANGDZ_APPLY_DEV_MIGRATIONS = '1'
    npm.cmd run d1:migrate:dev
    Assert-DevExit
} finally {
    Remove-Item Env:HOANGDZ_APPLY_DEV_MIGRATIONS -ErrorAction SilentlyContinue
}
Show-DevLedger
& $wr d1 execute $db --remote --config $cfg --command 'PRAGMA table_info(orders);'
Assert-DevExit
& $wr d1 execute $db --remote --config $cfg --command 'PRAGMA table_info(vnpay_payment_events);'
Assert-DevExit
~~~

Xác nhận ledger đủ đến 0019. Kiểm tra đơn cũ, shipping_details, billing_address và ba cột nullable vnp_card_type, vnp_bank_code, callback_source trong vnpay_payment_events. Chỉ sau đó mở khóa. Nếu cần phục hồi, giữ trạng thái bảo trì và đối soát bản backup trước, không restore đè dữ liệu mới.

~~~powershell
if ([IO.File]::ReadAllText($cfg) -cne $frozen) { throw 'Config DEV đã đổi' }
[IO.File]::WriteAllText($cfg,$normal,$utf8)
npm.cmd run deploy:api:dev -- --thaw
Assert-DevExit
~~~

## 5. Worker, Pages và smoke test

Lệnh --thaw đã deploy Worker với cấu hình thường và kiểm chứng mở khóa. Nếu vừa thaw thành công, bỏ qua khối deploy Worker sau để tránh tạo thêm phiên bản giống hệt. Nếu không có migration, chạy khối sau.

~~~powershell
node scripts/check_remote_dev_config.mjs
Assert-DevExit
npm.cmd run deploy:api:dev
Assert-DevExit
~~~

Dùng đúng project Pages DEV. Script upload dist lên nhánh main của project DEV, không push Git. Kiểm tra trước khi upload.

~~~powershell
$api = 'https://hoangdz-store-api-dev.hoangdz0283.workers.dev'
$site = 'https://hoangdzstore-dev.pages.dev'
$headers = @{ Origin = $site }
$card = Invoke-RestMethod "$api/api/payments/card/status" -Headers $headers
$vn = Invoke-RestMethod "$api/api/payments/vnpay/status" -Headers $headers
if (!$card.research -or $vn.environment -ne 'sandbox') { throw 'Kiểm tra chế độ DEV' }
if (!$card.publishable_key) { Write-Warning 'Stripe TEST chưa sẵn sàng. Chỉ thử COD.' }
if (!$vn.enabled) { Write-Warning 'VNPAY Sandbox chưa sẵn sàng. Bỏ qua VNPAY.' }
$null = Invoke-RestMethod "$api/api/products" -Headers $headers
npm.cmd run pages:build
Assert-DevExit
npm.cmd run pages:deploy:dev
Assert-DevExit
$null = Invoke-WebRequest $site -UseBasicParsing
Start-Process "$site/#checkout"
~~~

- Trong Network, kiểm tra API chỉ đến Worker DEV, không lỗi CORS. Đăng ký bằng dữ liệu thử nghiệm.
- Tìm ha noi và hoan kiem, đổi tỉnh, tải lại nháp, chọn COD, kiểm tra tên và mã địa chỉ. Xem đơn cũ trong Admin DEV.
- Xác nhận POST đánh giá thành công tại FastAPI và có đánh giá GraphSAGE thật trên đơn. Health và phản hồi 403 riêng lẻ chưa đủ chứng minh điều này.
- Chỉ khi đã cấu hình từng cổng tương ứng, kiểm tra Stripe TEST, hủy/sai/đúng 3DS, không tạo đơn trùng. Tiền thật vẫn unpaid khi mô phỏng. Kiểm tra VNPAY Sandbox và IPN đúng DEV.
- Nếu có lỗi, dừng thử nghiệm, giữ backup, đối chiếu phiên bản Worker và Pages DEV trước đó. Không dùng phiên bản có liên kết IPN sang production để rollback.
## 6. Cập nhật FRAUDGUARD_API_URL khi Quick Tunnel thay đổi

Tạm ngừng Checkout DEV. Nếu có thể, giữ tunnel cũ cho đến khi Worker chuyển sang URL mới. Chỉ dùng địa chỉ mới do chính bạn mở. Không đổi URL trong lúc đóng băng hoặc migration. Nếu cửa sổ C đã đóng, mở lại và làm từ mục 2 với placeholder đã khôi phục. Nếu cấu hình vẫn chứa URL cũ, kiểm tra diff và chỉ thay giá trị FRAUDGUARD_API_URL về placeholder trước khi làm lại mục 2.

Trong cùng cửa sổ C, sau khi đã hoàn tất migration, dùng khối sau **trước khi dọn phiên**. Xác nhận lại Billing, đúng tài khoản và không có thay đổi nào khác cần deploy. Khối này triển khai lại Worker DEV sau backup mới. Không cần deploy lại Pages vì URL thuộc Worker.

~~~powershell
if ($env:HOANGDZ_CONFIRM_ZERO_COST -ne '1') { throw 'Chưa xác nhận Billing' }
if ([IO.File]::ReadAllText($cfg) -cne $normal -or $normal -notmatch '"CHECKOUT_WRITE_FREEZE"\s*:\s*"false"') { throw 'Kiểm tra cấu hình và freeze' }
$newRisk = (Read-Host 'Origin HTTPS Quick Tunnel mới').Trim().TrimEnd('/')
if ($newRisk -notmatch '^https://[a-z0-9-]+[.]trycloudflare[.]com$') { throw 'Sai origin' }
$next = $original.Replace($placeholder,$newRisk)
[IO.File]::WriteAllText($cfg,$next,$utf8)
try {
    node scripts/check_remote_dev_config.mjs
    Assert-DevExit
    $status = curl.exe -sS -o NUL -w '%{http_code}' -X POST "$newRisk/api/integration/evaluate" -H 'Content-Type: application/json' --data '{}'
    if ($status -ne '403') { throw 'Kiểm tra tunnel và proxy mới' }
} catch {
    [IO.File]::WriteAllText($cfg,$normal,$utf8)
    throw
}
$normal = $next
$risk = $newRisk
Save-DevArchive
Show-DevLedger
~~~

Xác nhận ledger đã hoàn tất và Worker DEV thực tế đang mở ghi, sau đó chạy riêng khối này. Kiểm tra lại COD và đánh giá GraphSAGE trước khi mở lại lưu lượng.

~~~powershell
npm.cmd run deploy:api:dev
Assert-DevExit
~~~

## 7. Dọn phiên

- Sau khi xong, xóa các biến phê duyệt trong phiên hoặc đóng cửa sổ C. Chỉ khôi phục placeholder nếu config chưa bị thay đổi ngoài hướng dẫn. Giữ tunnel hoạt động trong thời gian nghiệm thu. Khi ngừng Quick Tunnel, đừng tiếp tục gửi dữ liệu đến URL đã hết quyền kiểm soát.

~~~powershell
Remove-Item Env:HOANGDZ_CONFIRM_ZERO_COST,Env:HOANGDZ_APPLY_DEV_MIGRATIONS,Env:HOANGDZ_DEV_D1_BACKUP_ARCHIVE,Env:HOANGDZ_ENCRYPTED_D1_BACKUP -ErrorAction SilentlyContinue
if ([IO.File]::ReadAllText($cfg) -ceq $normal) { [IO.File]::WriteAllText($cfg,$original,$utf8) }
~~~
