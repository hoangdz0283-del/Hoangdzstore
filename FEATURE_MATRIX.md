# FEATURE MATRIX

| Chức năng | Customer | Admin | Backend |
|---|---|---|---|
| Cửa hàng/catalog | Có; 34 sản phẩm API | — | D1/Worker |
| Giỏ hàng/checkout | Có; giá/tồn kho do Worker xác minh | — | D1/Worker |
| Đơn hàng của tôi | Có | — | D1 |
| Quản lý đơn hàng | Không | Có, riêng tại `/admin` | D1/Worker |
| GraphSAGE/Risk | Không hiển thị | Probability, score, model, lý do | FraudGuard adapter + checkpoint hiện có |
| ALLOW/CHALLENGE/REVIEW/DENY | Không thể tự chọn | REVIEW approve/reject + audit | Worker enforcement |
| Email OTP | Chỉ khi CHALLENGE | — | FraudGuard + Mailpit; browser E2E đã xác minh |
| Passkey | Chỉ khi CHALLENGE | — | Backend/test đã xác minh; browser credential chưa có |
| Thanh toán local | COD/chuyển khoản; VNPAY Sandbox chỉ hiện khi cấu hình hợp lệ; không có form thẻ | Trạng thái, IPN events, nguyên nhân lỗi đã chuẩn hóa | Hosted URL có chữ ký; IPN kiểm tra chữ ký/merchant/số tiền; idempotent; local merchant chưa cấu hình |
| 3DS mô phỏng thẻ | Có cửa sổ xác thực demo khi FraudGuard yêu cầu; không nhập/chọn thẻ thử nghiệm trên giao diện | Kết quả xác thực success/failure/cancel được ghi vào Risk Engine | Mã cố định chỉ kiểm tra phía Worker; giới hạn thử, thời hạn và replay protection |
| Adaptive authentication retry | Chỉ hiển thị OTP/Passkey khi được yêu cầu | Lịch sử xác thực và quyết định mới | Payment failure được tính vào Risk Engine; retry có thể ALLOW/CHALLENGE/REVIEW/DENY |
| PostgreSQL/Neo4j | — | Trạng thái nội bộ | Local readiness đã xác minh |
| Graph visualization/model metrics | Không | Chưa hoàn thiện | Cần triển khai các view nghiên cứu trong Admin |
| Admin product/customer CRUD | Không | Có UI cơ bản; chưa E2E đầy đủ | Worker/D1 |
| VNPAY reconciliation | — | Chưa có QueryDR/đối soát tự động | Chờ xác minh chính xác signing contract trong tài liệu chính thức |
