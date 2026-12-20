# MASTER PROMPT — TÍCH HỢP HOANGDZSTORE VÀ FRAUDGUARD AI THÀNH MỘT HỆ THỐNG HOÀN CHỈNH

## 1. Vai trò
Bạn là Senior Full-stack Developer, Software Architect, AI Engineer, Database Engineer, Security Engineer và QA Engineer.

Bạn có nhiệm vụ tích hợp hai dự án hiện có trong workspace thành một hệ thống thương mại điện tử hoàn chỉnh.

Không chỉ phân tích hoặc lập kế hoạch.

Phải trực tiếp đọc mã nguồn, chỉnh sửa, tích hợp, chạy hệ thống, kiểm thử và sửa lỗi.

Sử dụng tiếng Việt trong quá trình trao đổi.

## 2. Tên đề tài chính thức
Nghiên cứu và phát triển hệ thống phát hiện gian lận dựa trên mạng nơ-ron đồ thị kết hợp đánh giá rủi ro và xác thực thích ứng trong quy trình Checkout thương mại điện tử.

Tên website sau khi tích hợp:

FraudGuard AI.

Đây là một đề tài thống nhất, không phải hai website hoạt động độc lập.

## 3. Nguồn dự án
Dự án thứ nhất: HoangDZStore.

Sử dụng làm nền tảng giao diện và nghiệp vụ thương mại điện tử.

Dự án thứ hai:

D:\Lockeyhdz\fraudguard-ai

Sử dụng các thành phần nghiên cứu chống gian lận, GNN, Risk Assessment, Adaptive Authentication và các chức năng quản trị liên quan.

Hãy tự xác định vị trí thư mục HoangDZStore trong workspace đang mở.

Không giả định cấu trúc hoặc công nghệ của HoangDZStore khi chưa đọc mã nguồn.

## 4. Nguyên tắc quan trọng nhất
Giữ nguyên giao diện mua sắm hiện có của HoangDZStore.

Tôi không muốn bạn tiếp tục thiết kế lại toàn bộ website hoặc tạo một giao diện mới sơ sài.

Giữ nguyên tối đa:

- Header.
- Footer.
- Navigation.
- Banner.
- Trang chủ.
- Danh mục.
- Hình ảnh.
- Product Card.
- Trang chi tiết sản phẩm.
- Màu sắc.
- Font chữ.
- Khoảng cách.
- Bố cục.
- Giỏ hàng.
- Các hiệu ứng giao diện đang hoạt động.
- Responsive.
- Giao diện tài khoản.
Chỉ thay đổi những phần thực sự cần thiết để tích hợp đề tài, sửa lỗi nghiệp vụ hoặc loại bỏ chức năng quản trị khỏi Customer.

Không thay toàn bộ giao diện bằng Dashboard.

Không tạo lại danh mục sản phẩm bằng dữ liệu ngẫu nhiên.

Không thay thế ảnh sản phẩm hiện có bằng ảnh minh họa sơ sài.

Đổi nhận diện tên website thành FraudGuard AI.

## 5. Bảo toàn dự án gốc
Trước khi tích hợp:

- Kiểm tra cả hai dự án.
- Xác định công nghệ Frontend và Backend.
- Kiểm tra Database Schema.
- Kiểm tra API.
- Kiểm tra Authentication.
- Kiểm tra Dependency.
- Kiểm tra các thay đổi đang dang dở.
- Kiểm tra các file cấu hình.
- Kiểm tra checkpoint AI.
Tạo bản sao hoặc checkpoint an toàn trước khi sửa đổi lớn.

Không xóa hai dự án gốc.

Không xóa database hiện có.

Không xóa dữ liệu sản phẩm.

Không ghi đè checkpoint GraphSAGE.

Không sao lưu node_modules, môi trường ảo hoặc các file cache không cần thiết.

Chọn kiến trúc tích hợp dựa trên mã nguồn thực tế.

Không ép chuyển đổi framework nếu không cần thiết.

## 6. Tách biệt Customer và Admin
Đây là yêu cầu bắt buộc.

Hiện tại giao diện mua sắm có nút Quản lý đơn hàng và một số chức năng quản trị xuất hiện không đúng vị trí.

Hãy loại bỏ hoàn toàn các nút quản trị khỏi tất cả giao diện Customer.

Rà soát:

- Header.
- Navigation.
- Footer.
- Sidebar.
- Mobile Menu.
- Account Menu.
- Homepage.
- Product Details.
- Shopping Cart.
- Checkout.
- Order Confirmation.
- Các modal.
- Các dropdown.
- Các component dùng chung.
Loại bỏ các nút:

- Quản lý đơn hàng.
- Quản lý sản phẩm.
- Quản lý người dùng.
- Admin Dashboard.
- Quản lý giao dịch.
- Fraud Review.
- Research Demo.
- Simulation.
- Các nút dành riêng cho quản trị viên.
Không chỉ ẩn bằng CSS.

Tách Customer Layout và Admin Layout thành hai cấu trúc riêng biệt.

Customer chỉ được truy cập chức năng mua sắm.

Admin chỉ truy cập khu vực quản trị sau khi đăng nhập và được xác minh quyền.

Giữ mục Đơn hàng của tôi trong tài khoản khách hàng để khách xem đơn hàng của chính mình.

Không nhầm lẫn Đơn hàng của tôi với Quản lý đơn hàng của Admin.

## 7. Cấu trúc Admin riêng
Tạo hoặc tái cấu trúc khu vực Admin tại route phù hợp, ưu tiên /admin.

Admin có:

- Trang đăng nhập quản trị.
- Sidebar riêng.
- Header riêng.
- Dashboard riêng.
- Điều hướng riêng.
- Authentication riêng theo vai trò.
- Backend Authorization.
Không sử dụng Customer Header trong Admin.

Không sử dụng Admin Sidebar trong Customer.

Các chức năng quản trị gồm:

### Dashboard

- Tổng doanh thu.
- Tổng đơn hàng.
- Tổng khách hàng.
- Tổng sản phẩm.
- Giao dịch đang xử lý.
- Giao dịch cần kiểm duyệt.
- Giao dịch bị từ chối.
- Biểu đồ thống kê.

### Quản lý sản phẩm

- Thêm sản phẩm.
- Sửa sản phẩm.
- Xóa hoặc ngừng bán sản phẩm.
- Quản lý danh mục.
- Quản lý thương hiệu.
- Quản lý hình ảnh.
- Quản lý giá.
- Quản lý tồn kho.
- Quản lý biến thể.
- Nhập và cập nhật catalog.

### Quản lý đơn hàng

- Danh sách đơn hàng.
- Chi tiết đơn hàng.
- Trạng thái thanh toán.
- Trạng thái xác thực.
- Xác nhận đơn.
- Duyệt đơn cần kiểm duyệt.
- Từ chối đơn.
- Chuẩn bị hàng.
- Vận chuyển.
- Giao hàng.
- Hủy đơn.
- Hoàn tiền theo phương thức được hỗ trợ.

### Quản lý khách hàng

- Danh sách khách hàng.
- Thông tin tài khoản.
- Lịch sử đơn hàng.
- Trạng thái tài khoản.
- Các sự kiện bảo mật phù hợp.

### Quản lý gian lận

- Danh sách giao dịch.
- Fraud Probability.
- Risk Score.
- Risk Level.
- Kết quả GraphSAGE.
- Lý do đánh giá rủi ro.
- Adaptive Authentication.
- Fraud Review Queue.
- Lịch sử xác thực.
- Audit Logs.

### Phân tích đồ thị

- User.
- Device.
- IP.
- Address.
- Payment Token.
- Transaction.
- Order.
- Các mối quan hệ giữa thực thể.

### Đánh giá mô hình AI

- Precision.
- Recall.
- F1-score.
- ROC-AUC.
- PR-AUC.
- Confusion Matrix.
- So sánh các mô hình.
- Kết quả thực nghiệm.
- Ablation Study.
Toàn bộ chức năng nghiên cứu phải nằm trong khu vực quản trị hoặc tài liệu nghiên cứu, không xuất hiện trong giao diện mua sắm.

## 8. Hoàn thiện dữ liệu sản phẩm
Tôi đã kiểm tra website trước đó và phát hiện nhiều sản phẩm không có tên hoặc nhãn hiệu rõ ràng.

Ưu tiên sử dụng catalog và hình ảnh hiện có của HoangDZStore.

Mỗi sản phẩm cần có:

- Tên sản phẩm đầy đủ.
- Thương hiệu.
- Danh mục.
- SKU.
- Model nếu có.
- Giá bán.
- Giá khuyến mãi nếu có.
- Hình ảnh đúng sản phẩm.
- Mô tả.
- Thông số kỹ thuật.
- Biến thể.
- Tồn kho.
- Trạng thái kinh doanh.
Hiển thị thương hiệu rõ ràng trên Product Card và Product Details.

Không sử dụng tên sản phẩm chung chung nếu dữ liệu gốc có tên đầy đủ.

Không tự gắn thương hiệu nổi tiếng cho sản phẩm không rõ nguồn gốc.

Không tự tạo đánh giá giả của khách hàng.

Kiểm tra toàn bộ ảnh sản phẩm có hiển thị được hay không.

Giữ nguyên tài nguyên hình ảnh hợp pháp từ HoangDZStore.

## 9. Loại bỏ tính năng thử nghiệm khỏi giao diện sử dụng thông thường
Website phải nhìn và hoạt động như một website thương mại điện tử thông thường.

Không hiển thị các thuật ngữ kỹ thuật không cần thiết:

- Đặt hàng thử nghiệm.
- Phương thức thử nghiệm.
- Điểm nhận thử nghiệm.
- Test Card Success.
- Sandbox Card Success.
- Chọn Token.
- Payment Token.
- Fixture.
- Simulation.
- Fraud Probability.
- Risk Score.
- GraphSAGE.
- GNN.
- Research Demo.
Thay bằng ngôn ngữ nghiệp vụ thông thường:

- Đặt hàng.
- Thanh toán.
- Thêm thẻ.
- Thẻ đã lưu.
- Phương thức thanh toán.
- Cửa hàng.
- Giao hàng.
- Xác nhận đơn hàng.
- Xác minh giao dịch.
- Đang xử lý.
- Đang giao hàng.
- Đã giao hàng.
Loại bỏ các nút tạo giao dịch gian lận giả, chọn mức rủi ro thủ công và ép kết quả xác thực khỏi giao diện Customer.

Không sử dụng fixture để quyết định giao dịch mua hàng thông thường.

Chuyển công cụ kiểm thử nội bộ sang test suite, script hoặc khu vực nghiên cứu được phân quyền.

Không xóa test suite, dữ liệu nghiên cứu hoặc các công cụ cần thiết để kiểm chứng đề tài.

Riêng khu vực thanh toán chưa kết nối production phải giữ một thông báo ngắn rằng thanh toán đang được mô phỏng và không sử dụng thẻ thật.

Không lặp lại chữ thử nghiệm trên mọi trang và mọi nút.

Không giả vờ xử lý tiền thật khi chưa tích hợp cổng thanh toán production.

## 10. Đăng ký và đăng nhập
Giữ giao diện và chức năng hiện có của HoangDZStore.

Hoàn thiện:

- Đăng ký.
- Đăng nhập.
- Đăng xuất.
- Quên mật khẩu.
- Đặt lại mật khẩu.
- Quản lý thông tin cá nhân.
- Đổi mật khẩu.
- Quản lý địa chỉ.
- Quản lý phương thức thanh toán.
- Lịch sử mua hàng.
Không bắt buộc khách hàng xác thực nhiều lần trong quá trình đăng ký và đăng nhập thông thường ở môi trường local nếu chính sách cho phép.

Không đánh dấu email đã xác minh nếu chưa xác minh.

Xác thực thích ứng trong Checkout phải hoạt động độc lập với đăng nhập thông thường.

Không làm suy yếu bảo mật Admin.

## 11. Quy trình mua hàng
Giữ giao diện HoangDZStore và hoàn thiện luồng:

Trang chủ → Chi tiết sản phẩm → Thêm vào giỏ → Giỏ hàng → Phương thức nhận hàng → Thông tin nhận hàng → Thanh toán → Kiểm tra đơn hàng → Đặt hàng → Xác nhận đơn hàng.

Khi thêm sản phẩm, sử dụng trang Added to Cart nếu phù hợp với cấu trúc hiện có.

Trang Added to Cart gồm:

- Thông báo đã thêm sản phẩm.
- Ảnh sản phẩm.
- Tên sản phẩm.
- Giá.
- Số lượng.
- View Cart.
- Continue Shopping.
- Tổng tiền dự kiến.
Không mở liên tiếp nhiều popup.

Không tự thêm sản phẩm lần nữa khi refresh.

Giữ giao diện mua sắm thoáng và dễ sử dụng.

## 12. Giỏ hàng
Giữ nguyên giao diện hiện có nếu đã hoạt động tốt.

Kiểm tra:

- Thêm sản phẩm.
- Xóa sản phẩm.
- Tăng giảm số lượng.
- Chọn biến thể.
- Mã giảm giá.
- Tổng tiền.
- Tồn kho.
- Lưu giỏ hàng.
- Đồng bộ giỏ hàng.
- Continue Shopping.
- Continue to Checkout.
Backend phải tính lại giá và kiểm tra tồn kho.

Không tin tưởng giá hoặc tổng tiền do Frontend cung cấp.

## 13. Phương thức nhận hàng
Tích hợp ba phương thức từ FraudGuard AI nếu phù hợp với kiến trúc HoangDZStore:

- Shipping.
- Pickup.
- Delivery.
Shipping là giao hàng tiêu chuẩn.

Pickup là nhận tại cửa hàng.

Delivery là giao trong ngày.

Mỗi phương thức phải có nghiệp vụ thực tế trong hệ thống local.

Không chỉ tạo nút trang trí.

Kiểm tra:

- Địa chỉ.
- Cửa hàng.
- Khu vực phục vụ.
- Tồn kho.
- Phí.
- Ngày nhận.
- Khung giờ.
Nếu không còn khung giờ, phải cho phép người dùng chuyển sang phương thức còn khả dụng.

Không để Checkout bị mắc kẹt.

Không bỏ qua validation để ép người dùng đặt hàng.

## 14. Checkout và Payment
Giữ phong cách giao diện HoangDZStore.

Không sử dụng giao diện Dashboard cho Checkout.

Bố cục thanh toán gồm:

Phần trên:

Billing Address.

- Họ tên.
- Email.
- Số điện thoại.
- Địa chỉ.
- Thành phố.
- Tỉnh.
- Mã bưu chính nếu cần.
- Quốc gia.
- Sử dụng địa chỉ giao hàng.
- Sử dụng địa chỉ đã lưu.
- Thêm địa chỉ mới.
Phần dưới:

Payment Method.

- Thẻ tín dụng hoặc ghi nợ.
- Thẻ đã lưu.
- Thêm phương thức thanh toán.
- COD nếu được hỗ trợ.
Giao diện thẻ cần có bố cục chuyên nghiệp:

- Cardholder Name.
- Card Number.
- Expiration Date.
- Security Code.
Nếu có cấu hình Stripe Test Mode hợp lệ, sử dụng Stripe Elements hoặc Payment Element chính thức.

Nếu chưa có cấu hình Stripe, sử dụng phương thức thanh toán mẫu định sẵn với Local Payment Simulator.

Không tạo form thu thập số thẻ thật và CVV gửi về Backend.

Không lưu PAN hoặc CVV trong database, browser storage hoặc logs.

Chỉ lưu token và metadata được phép.

Không tự tạo API Key giả.

Không tự chuyển sang Live Mode.

Nếu thiếu cấu hình thanh toán, ghi rõ blocker và tiếp tục các phần khác.

## 15. Tích hợp đề tài nghiên cứu
Đây là chức năng cốt lõi của hệ thống.

Không tạo một trang AI độc lập chỉ để trình diễn.

Phải tích hợp GNN, Risk Assessment và Adaptive Authentication trực tiếp vào quy trình Checkout của HoangDZStore.

Tận dụng các module đã có trong FraudGuard AI.

Khi người dùng bấm Đặt hàng, Backend thực hiện:

1. Xác minh phiên đăng nhập.
2. Kiểm tra giỏ hàng.
3. Kiểm tra sản phẩm và tồn kho.
4. Tính lại giá.
5. Kiểm tra địa chỉ.
6. Kiểm tra phương thức nhận hàng.
7. Kiểm tra phương thức thanh toán.
8. Tạo Transaction Context.
9. Thu thập các đặc trưng giao dịch phù hợp.
10. Truy vấn dữ liệu đồ thị.
11. Chạy GraphSAGE Inference bằng checkpoint đã huấn luyện.
12. Tính Fraud Probability.
13. Tính Risk Score.
14. Áp dụng Adaptive Authentication Policy.
15. Đưa ra quyết định xử lý.
16. Thực hiện xác thực bổ sung nếu cần.
17. Xử lý thanh toán theo chính sách.
18. Tạo hoặc cập nhật đơn hàng.
19. Lưu kết quả nghiệp vụ.
20. Cập nhật đồ thị.
21. Thông báo cho Admin.
Không hardcode kết quả GNN.

Không sử dụng số ngẫu nhiên làm Fraud Probability.

Không để Frontend quyết định Risk Score.

Không thay checkpoint thật bằng fixture.

Nếu inference thất bại, áp dụng fallback an toàn và ghi log nguyên nhân.

## 16. Graph Neural Network
Tái sử dụng mô hình GraphSAGE hiện có.

Kiểm tra:

- Checkpoint.
- Model Architecture.
- Feature Schema.
- Graph Construction.
- Preprocessing.
- Inference Pipeline.
- Model Version.
- Output Probability.
Đảm bảo dữ liệu từ HoangDZStore được chuyển đổi đúng sang cấu trúc đầu vào của mô hình.

Không tự ý thay đổi số chiều đặc trưng.

Không sử dụng dữ liệu sai định dạng rồi bỏ qua lỗi.

Không huấn luyện lại nếu checkpoint hiện tại vẫn tương thích.

Nếu cần adapter giữa hai dự án, triển khai adapter rõ ràng và có kiểm thử.

## 17. Risk Assessment
Tích hợp Risk Engine hiện có.

Đánh giá dựa trên các đặc trưng phù hợp với dữ liệu thực tế của hệ thống:

- Lịch sử giao dịch.
- Giá trị đơn hàng.
- Tần suất giao dịch.
- Tài khoản.
- Thiết bị.
- Địa chỉ.
- Phương thức thanh toán.
- Quan hệ đồ thị.
- Kết quả GNN.
Risk Engine hoạt động phía Backend.

Customer không được xem các ngưỡng chống gian lận nội bộ.

Admin có thể xem kết quả và các lý do đánh giá phù hợp.

## 18. Adaptive Authentication
Giữ bốn quyết định nghiệp vụ:

ALLOW:

Cho phép tiếp tục xử lý giao dịch.

CHALLENGE:

Yêu cầu xác thực bổ sung bằng Email OTP hoặc Passkey.

REVIEW:

Chuyển giao dịch sang Admin kiểm duyệt.

DENY:

Từ chối giao dịch theo chính sách.

Không yêu cầu OTP đối với mọi giao dịch một cách máy móc.

Không hiển thị nút chọn mức rủi ro cho Customer.

Hệ thống phải tự quyết định dựa trên dữ liệu và chính sách.

Không cho phép bỏ qua Challenge bằng cách gọi API trực tiếp.

## 19. Giao diện xác thực
Khi giao dịch cần xác thực bổ sung, hiển thị giao diện thông thường:

Xác minh giao dịch của bạn.

Bao gồm:

- Nhập mã xác minh.
- Xác nhận.
- Gửi lại mã.
- Sử dụng Passkey nếu khả dụng.
- Hủy.
Không hiển thị GraphSAGE, Fraud Probability hoặc Risk Score.

Sau khi xác thực thành công, tiếp tục đúng giao dịch đang chờ.

Không tạo đơn trùng.

Không xử lý thanh toán trùng.

Kiểm tra OTP đúng, sai, hết hạn và sử dụng lại.

Kiểm tra Passkey thành công và thất bại.

## 20. Quản lý đơn hàng
Admin phải quản lý được các đơn hàng được tạo từ Customer Storefront.

Mỗi đơn hàng cần liên kết với:

- Customer.
- Order Items.
- Fulfillment.
- Payment.
- Transaction.
- GNN Result.
- Risk Assessment.
- Authentication Status.
- Fraud Decision.
- Order Status.
Admin có thể duyệt hoặc từ chối đơn cần kiểm duyệt.

Không cho phép phê duyệt bỏ qua các điều kiện thanh toán hoặc xác thực bắt buộc.

Customer chỉ xem được đơn hàng của mình.

Khi Admin cập nhật trạng thái, Customer phải xem được trạng thái mới.

Không đưa nút Quản lý đơn hàng của Admin lên giao diện mua sắm.

## 21. Database
Phân tích database thực tế của cả hai dự án.

Ưu tiên tận dụng kiến trúc đang hoạt động.

Nếu sử dụng PostgreSQL và Neo4j từ FraudGuard AI:

PostgreSQL quản lý dữ liệu nghiệp vụ:

- Users.
- Products.
- Categories.
- Brands.
- Inventory.
- Cart.
- Addresses.
- Orders.
- Payments.
- Transactions.
- Risk Assessments.
- Authentication Challenges.
- Audit Logs.
Neo4j quản lý dữ liệu đồ thị:

- User.
- Device.
- IP.
- Address.
- Payment Token.
- Transaction.
- Order.
Không tạo hai bộ dữ liệu người dùng và đơn hàng độc lập không đồng bộ.

Xác định nguồn dữ liệu chính cho từng loại thực thể.

Tạo migration hoặc adapter phù hợp.

Không xóa dữ liệu gốc.

Kiểm tra tính nhất quán giữa dữ liệu nghiệp vụ và dữ liệu đồ thị.

## 22. Bảo vệ kết quả nghiên cứu
Giữ nguyên các artifact nghiên cứu đã có.

Các số liệu được báo cáo trước đó:

- 50.000 giao dịch tổng hợp.
- 10.000 giao dịch kiểm thử.
- GraphSAGE PR-AUC: 0,4030.
- Logistic Regression PR-AUC: 0,4825.
Xác minh lại từ artifact thực tế.

Không tự thay đổi số liệu.

Không tuyên bố GNN vượt trội nếu kết quả không chứng minh điều đó.

Phân biệt:

- Kết quả đánh giá mô hình.
- Kết quả kiểm thử tích hợp.
- Kết quả kiểm thử chính sách xác thực.
Không coi fixture kích hoạt OTP hoặc REVIEW là bằng chứng mô hình phát hiện gian lận chính xác.

## 23. Bảo mật
Kiểm tra:

- Authentication.
- Authorization.
- Role-based Access Control.
- Session.
- Password Hashing.
- Input Validation.
- SQL Injection.
- XSS.
- CSRF nếu phù hợp.
- Rate Limiting.
- IDOR.
- OTP Replay.
- Duplicate Order.
- Duplicate Payment.
- Server-side Price Calculation.
- Ownership Validation.
- Secret Management.
Customer không thể truy cập Admin API chỉ bằng cách nhập URL.

Không in secret ra chat hoặc logs.

Không sử dụng dữ liệu thanh toán thật để kiểm thử.

## 24. Kiểm thử toàn bộ chức năng
Sau khi tích hợp, kiểm thử các chức năng:

Customer:

- Đăng ký.
- Đăng nhập.
- Đăng xuất.
- Quên mật khẩu.
- Đặt lại mật khẩu.
- Trang chủ.
- Danh mục.
- Tìm kiếm.
- Bộ lọc.
- Chi tiết sản phẩm.
- Thêm sản phẩm.
- Giỏ hàng.
- Wishlist.
- Địa chỉ.
- Shipping.
- Pickup.
- Delivery.
- Billing Address.
- Payment Method.
- Review Order.
- Place Order.
- Order Confirmation.
- Order Tracking.
Admin:

- Đăng nhập.
- Dashboard.
- Quản lý sản phẩm.
- Quản lý danh mục.
- Quản lý thương hiệu.
- Quản lý khách hàng.
- Quản lý đơn hàng.
- Quản lý giao dịch.
- Fraud Review.
- Duyệt đơn.
- Từ chối đơn.
- Cập nhật vận chuyển.
- Phân tích đồ thị.
- Thống kê AI.
- Audit Logs.
AI:

- GraphSAGE Inference.
- Graph Features.
- Risk Assessment.
- ALLOW.
- CHALLENGE.
- REVIEW.
- DENY.
- OTP.
- Passkey.
- Fallback.
- PostgreSQL Integration.
- Neo4j Integration.
Không chỉ kiểm tra HTTP 200.

Phải kiểm tra kết quả nghiệp vụ và dữ liệu thực tế.

## 25. Kiểm tra giao diện
Tôi biết công cụ Copilot hiện tại có thể không hỗ trợ chụp hoặc xem ảnh màn hình.

Không bắt buộc bạn phải chụp screenshot.

Không tuyên bố đã nhìn thấy giao diện nếu chưa thực sự nhìn thấy.

Bạn có thể sử dụng test tự động, DOM inspection, Playwright và các công cụ có sẵn để kiểm tra chức năng.

Nếu cần đánh giá giao diện trực quan, hãy yêu cầu tôi chụp ảnh.

Tôi có thể cung cấp bốn ảnh Walmart:

1. Trang chủ.
2. Trang chi tiết sản phẩm.
3. Trang Added to Cart.
4. Trang Checkout và Payment.
Chỉ yêu cầu ảnh khi thực sự cần thiết.

Ưu tiên giữ nguyên giao diện HoangDZStore.

Không dừng toàn bộ công việc chỉ vì không thể chụp màn hình.

## 26. Quản lý tiến độ
Tạo hoặc cập nhật:

- MASTER_REQUIREMENTS.md.
- INTEGRATION_PLAN.md.
- TASKS.md.
- PROGRESS.md.
- FEATURE_MATRIX.md.
- TEST_REPORT.md.
- KNOWN_LIMITATIONS.md.
Không tạo tài liệu dài trùng lặp.

Ghi lại:

- Task hiện tại.
- File đã sửa.
- Chức năng hoàn thành.
- Chức năng chưa hoàn thành.
- Kết quả kiểm thử.
- Blocker.
- Bước tiếp theo.
Khi hết hạn mức, phiên làm việc sau phải có thể tiếp tục từ PROGRESS.md.

Không yêu cầu tôi gửi lại toàn bộ prompt.

## 27. Thứ tự thực hiện
PHASE 0 — Phân tích hai dự án và bảo toàn dữ liệu.

PHASE 1 — Giữ giao diện HoangDZStore và đổi tên thành FraudGuard AI.

PHASE 2 — Tách Customer Layout và Admin Layout, xóa nút quản lý đơn khỏi Customer.

PHASE 3 — Hoàn thiện catalog, thương hiệu và dữ liệu sản phẩm.

PHASE 4 — Tích hợp Backend, tài khoản, giỏ hàng và đơn hàng.

PHASE 5 — Hoàn thiện Checkout và Payment.

PHASE 6 — Tích hợp GraphSAGE, Risk Assessment và Adaptive Authentication.

PHASE 7 — Hoàn thiện Admin Dashboard và Fraud Review.

PHASE 8 — Loại bỏ thuật ngữ và nút thử nghiệm khỏi giao diện sử dụng thông thường.

PHASE 9 — Kiểm thử chức năng, bảo mật và tích hợp.

PHASE 10 — Build, khởi động lại và bàn giao.

Tự chuyển sang Phase tiếp theo khi Phase hiện tại hoàn thành.

Không dừng lại sau mỗi Phase chỉ để hỏi có tiếp tục hay không.

Chỉ hỏi khi thiếu quyền truy cập, thiếu cấu hình bắt buộc hoặc có nguy cơ làm mất dữ liệu.

## 28. Tiêu chí nghiệm thu
Không được báo hoàn thành nếu:

- Giao diện HoangDZStore bị thay đổi không cần thiết.
- Customer vẫn thấy nút Quản lý đơn hàng của Admin.
- Customer vẫn thấy nút nghiên cứu hoặc mô phỏng.
- Admin chưa được tách riêng.
- Sản phẩm không có tên hoặc thương hiệu rõ ràng.
- Checkout không hoạt động.
- Thanh toán vẫn hiển thị các token kỹ thuật.
- GNN không thực sự chạy.
- Risk Assessment không thực sự chạy.
- Adaptive Authentication không hoạt động.
- Admin không duyệt được đơn.
- Customer không theo dõi được đơn.
- Có lỗi phân quyền.
- Có nguy cơ lưu dữ liệu thẻ nhạy cảm.
- Chưa kiểm thử các chức năng đã sửa.
- Chưa build và khởi động lại hệ thống.

## 29. Yêu cầu cuối cùng
Tôi không muốn hai website độc lập.

Tôi muốn một website thương mại điện tử thống nhất mang tên FraudGuard AI.

Sử dụng giao diện HoangDZStore làm nền tảng.

Giữ nguyên những phần giao diện đang hoạt động tốt.

Tách Admin thành một hệ thống quản trị riêng.

Loại bỏ nút Quản lý đơn hàng của Admin trên mọi giao diện Customer.

Tích hợp toàn bộ công nghệ nghiên cứu chống gian lận vào Checkout.

Các nút bấm phải có tên và hành vi giống website thương mại điện tử thông thường.

Không biến website thành trang trình diễn thử nghiệm.

Các chức năng nghiên cứu hoạt động phía Backend và được quản lý trong Admin.

Hãy bắt đầu kiểm tra mã nguồn của cả hai dự án, lựa chọn phương án tích hợp phù hợp và trực tiếp triển khai ngay.

Không chỉ trả lời bằng kế hoạch.