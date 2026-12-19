# Kế hoạch tích hợp

- Giữ storefront Cloudflare Pages + Worker/D1 làm nền tảng thương mại.
- Thay nhận diện thành FraudGuard AI.
- Tách `/admin.html` khỏi giao diện mua sắm.
- Tích hợp adapter giao dịch với dịch vụ FraudGuard AI hiện có.
- Tận dụng checkpoint GraphSAGE đang active; không huấn luyện lại.
- Dùng đánh giá rủi ro phía backend và một quyết định ALLOW/CHALLENGE/REVIEW/DENY.
- Thêm bảng D1 lưu kết quả kiểm tra rủi ro theo từng đơn.
- Giữ thanh toán Sandbox/VNPAY chỉ ở môi trường demo và không thu thập PAN/CVV.
