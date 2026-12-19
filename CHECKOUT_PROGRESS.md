# Checkout USER · 05/12/2026

| Checkpoint | Bằng chứng và trạng thái |
|---|---|
| 1. API và giao diện | Edge mở đúng Worker từ localhost. Bốn lựa chọn xuất hiện, chọn thẻ mở iframe Stripe, chưa gửi POST tạo đơn. Đã tái hiện HTTP 500 ở bước prepare của đơn #44. Stripe trả 400 do phiên bản mặc định bỏ tham số tích hợp. Worker trước đó chuyển lỗi này thành 500. Chưa tái hiện được lỗi CORS. |
| 2. Passkey | Adapter cũ tìm User theo email và trả cùng một lý do khi thiếu User hoặc thiếu credential đúng RP. Storefront hiện dùng định danh D1 do Worker ký, đối chiếu với định danh trong đánh giá của đơn. Đăng ký yêu cầu phiên hợp lệ và mật khẩu hiện tại. Edge nhận options đăng ký thật cho localhost, user verification bắt buộc, timeout 90 giây. Chưa có kết quả Windows Hello của khách hàng. |
| 3. Stripe | Đã cố định phiên bản REST, tách thời điểm gắn Payment Element khỏi thời điểm tạo PaymentIntent. Edge nhập thẻ thử chính thức, đơn #46 có đúng một POST tạo đơn, prepare/confirm trả 200. D1 xác nhận paid, 2.490.000 VND và một intent. Đơn thử 3DS #47 dừng tại CHALLENGE. Chưa kiểm chứng 3DS hai chiều hoặc webhook CLI chuyển tiếp thành công. |
| 4. VNPAY | Lần thử trước đã mở QR chính thức qua bộ chọn của VNPAY trên đơn #41. Lần này #48 (QR) và #49 (ATM) đều yêu cầu Passkey trước khi chuyển hướng. Ba kênh qua test ràng buộc tham số và chữ ký. |
| 5. Giỏ hàng | Chuyển khoản chưa đối soát giữ sản phẩm và địa chỉ. Hủy Stripe kiểm tra trạng thái ở nhà cung cấp và chỉ hủy đơn sau khi xác nhận phiên ở trạng thái hủy. Test riêng kiểm tra từ chối khi đang xử lý và cho phép hủy phiên chưa thu tiền. Chưa thử hủy qua giao diện với một PaymentIntent Sandbox thật. |
| 6. Kiểm thử | Build 34 sản phẩm, TypeScript, cú pháp JS, UTF-8 đạt. 17 test Worker chọn lọc và 1 test hủy Stripe mới đạt. Hai test FastAPI Passkey hiện có đạt. |

**File đã sửa** — Storefront: `index.html`, `js/app.js`, `js/stripe-card.js`, `workers/worker.ts`, `workers/stripe-card.ts`, `tests/worker.test.ts`, `PAYMENT_SETUP.md`, `KNOWN_LIMITATIONS.md`. FraudGuard: `backend/fraudguard/main.py`, `integration_adapter.py`, `store_passkeys.py`. Bảng PostgreSQL bổ sung lưu khóa công khai WebAuthn của storefront.

**Cần thực hiện tiếp** — Khách hàng đăng ký Passkey từ trang tài khoản bằng Windows Hello, sau đó mở một đơn CHALLENGE của chính mình. Kiểm thử kết quả 3DS thành công và thất bại trong iframe Stripe Sandbox, kiểm tra giỏ và đối chiếu sự kiện thật của Stripe CLI với trạng thái đơn. Lần chạy này chưa có tiến trình listener được xác nhận.
