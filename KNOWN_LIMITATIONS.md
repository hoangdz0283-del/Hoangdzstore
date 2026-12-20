# KNOWN LIMITATIONS

- VNPAY Sandbox code path và các luồng IPN có test fixture, nhưng chưa có merchant `TmnCode`/`HashSecret` hoặc public HTTPS IPN trong local; vì vậy option mặc định ẩn và không có live gateway/3DS E2E. Không có thanh toán production nào được bật.
- QueryDR/transaction reconciliation chưa được triển khai vì signing/response contract chính thức chưa được xác minh. Khi IPN đến trễ, hệ thống giữ trạng thái pending/review thay vì suy đoán hoặc tin browser return.
- VNPAY refund endpoint chưa được tích hợp. Nếu Admin từ chối một giao dịch đã bị VNPAY ghi nợ, cần xử lý hoàn tiền thủ công trong merchant portal và lưu xác nhận theo quy trình cửa hàng.
- Stripe Sandbox đã thu tiền thử thành công trên Edge ở đơn #46. Kết quả 3DS và chuyển tiếp webhook thực tế còn chờ kiểm chứng. COD/chuyển khoản vẫn có sẵn; không thu thập thẻ hay OTP ngân hàng.
- OTP đã chạy end-to-end qua Mailpit. Passkey backend và Worker có test; chưa có credential Passkey của trình duyệt/thiết bị để xác minh ceremony end-to-end.
- ALLOW, CHALLENGE và REVIEW được tạo từ checkout thật với GraphSAGE. REVIEW approve/reject được xác minh trên Admin UI, bao gồm audit log. Luồng DENY được kiểm tra trong Worker/API tests và bằng từ chối Admin một REVIEW; chưa tái tạo được quyết định DENY tự động từ một checkout rủi ro tổng hợp tự nhiên trong lượt chạy local.
- Test merchant trong `wrangler.test.jsonc` chỉ là fixture cục bộ và không thể thực hiện giao dịch thật.
- Trang Admin đã có orders, products, customers, fraud review và audit; graph visualization và các báo cáo đánh giá mô hình (ROC-AUC/PR-AUC/confusion matrix/ablation) chưa được triển khai/xác minh đầy đủ.
- Chưa kiểm thử CRUD sản phẩm/khách hàng hoàn chỉnh trên Admin. Đã lưu lại sản phẩm #1 với dữ liệu không đổi (HTTP 200); create/toggle và cập nhật khách hàng chưa được kiểm tra end-to-end.
- Graph visualization và model evaluation chưa được tích hợp vào Admin tại `/admin`. Không tạo số liệu nghiên cứu thay thế; các API/báo cáo gốc của FraudGuard vẫn là nguồn nghiên cứu.
- Local QA đã tạo đơn/tài khoản tổng hợp để kiểm tra đồ thị và review; các đơn #10–#23 đã hủy, nhưng tài khoản và lịch sử graph synthetic vẫn còn trong database local. Không dùng các giao dịch đó làm số liệu nghiên cứu hoặc huấn luyện.
- `start-local.ps1` yêu cầu workspace FraudGuard tại `D:\Lockeyhdz\fraudguard-ai` và các dependency local của dự án đó đã được cài đặt.
- 3DS mô phỏng: browser đã xác nhận giao diện và Worker status, nhưng chưa chạy được submit/cancel thực tế do tab QA chưa đăng nhập và giỏ hàng trống. Các kết quả success/failure/cancel và risk signal được kiểm tra bằng Worker test. Production cần bật `RESEARCH_CARD_3DS=true` riêng cho môi trường demo và thêm chính xác HTTPS storefront origin vào `CORS_ORIGINS`; cấu hình production hiện mặc định tắt và chỉ cho phép `https://hoangdzstore.pages.dev`.
