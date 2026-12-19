# Kiểm tra khóa kênh VNPAY Sandbox trên DEV

Chỉ chạy sau khi chủ dự án duyệt và triển khai đúng bản Worker DEV. Không dùng thẻ thật, tiền thật, hoặc thay đổi tham số URL đã ký. Không ghi lại URL đầy đủ, chữ ký, khóa, mã QR hoặc thông tin thẻ.

## Kiểm tra IPN trước

1. Đăng nhập [Merchant Sandbox](https://sandbox.vnpayment.vn/merchantv2/Users/Login.htm) bằng tài khoản của merchant thử nghiệm. Đối chiếu đúng website và terminal DEV. Nếu dùng chung terminal với môi trường khác, dừng trước khi đổi cấu hình.
2. Tìm trường IPN URL trong cấu hình kết nối website/terminal nếu tài khoản có quyền xem. Giá trị cần khớp chính xác là `https://hoangdz-store-api-dev.hoangdz0283.workers.dev/api/payments/vnpay/ipn`. Nếu không thấy trường này, nhờ hỗ trợ tích hợp VNPAY xác nhận URL IPN đã đăng ký cho terminal Sandbox. Không gửi khóa bí mật.
3. Không thay Return URL bằng IPN URL. Return đưa trình duyệt về Pages DEV. Cấu hình trong Worker không chứng minh VNPAY đã đăng ký URL gọi ngược. Đối chiếu nhật ký IPN của merchant với sự kiện đã xác minh tại Worker nếu giao dịch thử phát sinh IPN. Không suy ra thanh toán thành công từ Return.

## Thử từng kênh

1. Giữ FastAPI và tunnel hoạt động. Mở [cửa hàng DEV](https://hoangdzstore-dev.pages.dev), đăng nhập tài khoản thử nghiệm, mở DevTools → Network và bật Preserve log.
2. Thêm sản phẩm, vào Checkout, điền địa chỉ, chọn VNPAY và kênh QR. Chỉ nhấn tiếp tục một lần. Nếu REVIEW, chờ xét duyệt theo quy trình và tiếp tục đúng đơn. Nếu DENY, dừng. Không ép quyết định.
3. Trong yêu cầu điều hướng tới sandbox.vnpayment.vn, kiểm tra mục Query String Parameters. Sau khi triển khai bản hoàn tác, lựa chọn QR phải **không có** vnp_BankCode. Không tự chỉnh URL đã ký.
4. Ghi nhận các lựa chọn cổng hiển thị, đặc biệt có QR hay không. Đây là trang chọn phương thức, không bảo đảm khóa QR. Nếu cổng báo lỗi, ghi mã lỗi và dừng.
5. Thoát bằng nút huỷ của cổng nếu có. Dùng giỏ thử khác cho ATM để không tiếp tục nhầm đơn QR. Lặp lại bước 2–4 với ATM. Mã phải là VNBANK. Ghi rõ có thể chuyển sang thẻ quốc tế hoặc QR hay không. VNBANK bao gồm cả thẻ ATM và tài khoản ngân hàng nội địa theo [tài liệu VNPAY](https://sandbox.vnpayment.vn/apis/docs/thanh-toan-pay/pay.html).
6. Nếu chưa quan sát đủ hoặc có thể đổi kênh, giữ nguyên xét duyệt. Không kết luận đã khóa chỉ dựa trên URL hoặc kiểm thử chữ ký.

| Kênh | Thời điểm / đơn DEV | Mã gửi | Trang đầu / có thể đổi sang | IPN / Return đã xác minh | Kết luận |
|---|---|---|---|---|---|
| QR trực tiếp | DEV trước hoàn tác | VNPAYQR | Người thử ghi nhận lỗi 76 | Chưa có bằng chứng IPN | Bị từ chối |
| QR qua trang chọn phương thức | — | Không gửi | — | — | Chờ triển khai và thử lại |
| ATM | — | — | — | — | Chưa thử |
