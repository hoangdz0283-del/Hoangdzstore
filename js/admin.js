(function () {
    "use strict";

    const apiBase = String(window.HOANGDZ_API_BASE_URL || "").replace(/\/+$/, "");
    let token = localStorage.getItem("hoangdz_token");

    const loginView = document.getElementById("admin-login-view");
    const appView = document.getElementById("admin-app-view");
    const loginError = document.getElementById("admin-login-error");

    async function api(path, options = {}) {
        const response = await fetch(apiBase + path, {
            ...options,
            headers: {
                "Content-Type": "application/json",
                ...(token ? { Authorization: "Bearer " + token } : {}),
                ...(options.headers || {})
            }
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.detail || body.message || "Yêu cầu thất bại.");
        return body;
    }

    function formatPrice(value) {
        return new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" }).format(Number(value) || 0);
    }

    function escapeHtml(value) {
        return String(value ?? "").replace(/[&<>"']/g, character => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
        })[character]);
    }

    async function loadSummary() {
        const summary = await api("/api/orders/admin/summary");
        document.getElementById("admin-stats").innerHTML = [
            ["Tổng đơn hàng", summary.total_orders],
            ["Chờ xác nhận", summary.pending_orders],
            ["Đang xử lý", summary.active_orders],
            ["Doanh thu đã thanh toán", formatPrice(summary.revenue_total)]
        ].map(([label, value]) => `<article class="admin-stat-card"><span>${label}</span><strong>${value ?? "—"}</strong></article>`).join("");
    }

    let productsById = new Map();
    let customersById = new Map();

    async function loadOrders() {
        const result = await api("/api/orders/admin/all?page=1&page_size=50");
        document.getElementById("admin-orders-body").innerHTML = (result.orders || []).map(order =>
            `<tr>
                <td>#${escapeHtml(order.id)}</td>
                <td>${escapeHtml(order.user_name || "Khách hàng")}<br><small>${escapeHtml(order.user_email || "")}</small></td>
                <td><select data-order-payment="${Number(order.id)}">
                    ${["unpaid", "paid", "refunded"].map(status => `<option value="${status}" ${status === order.payment_status ? "selected" : ""}>${escapeHtml(status)}</option>`).join("")}
                </select></td>
                <td><select data-order-status="${Number(order.id)}">
                    ${["pending", "confirmed", "preparing", "shipping", "delivered", "cancelled"].map(status => `<option value="${status}" ${status === order.status ? "selected" : ""}>${escapeHtml(status)}</option>`).join("")}
                </select></td>
                <td>${formatPrice(order.total_amount)}</td>
                <td><button type="button" data-order-detail="${Number(order.id)}">Chi tiết</button>
                    <button type="button" data-order-save="${Number(order.id)}">Cập nhật</button></td>
            </tr>`
        ).join("") || '<tr><td colspan="6">Chưa có đơn hàng.</td></tr>';
    }

    async function loadProducts() {
        const result = await api("/api/admin/products?page=1&page_size=100");
        productsById = new Map((result.items || []).map(product => [Number(product.id), product]));
        document.getElementById("admin-products-body").innerHTML = (result.items || []).map(product =>
            `<tr><td>${escapeHtml(product.name)}</td><td>${escapeHtml(product.brand)}</td><td>${escapeHtml(product.category)}</td><td>${formatPrice(product.sale_price || product.price)}</td><td>${escapeHtml(product.stock)}</td><td>${product.is_active ? "Đang bán" : "Ngừng bán"}</td><td>
                <button type="button" data-product-edit="${Number(product.id)}">Sửa</button>
                <button type="button" data-product-stock="${Number(product.id)}">Tồn kho</button>
                <button type="button" data-product-toggle="${Number(product.id)}">${product.is_active ? "Ngừng bán" : "Mở bán"}</button>
            </td></tr>`
        ).join("") || '<tr><td colspan="7">Chưa có sản phẩm.</td></tr>';
    }

    async function loadCustomers() {
        const result = await api("/api/admin/customers?page=1&page_size=100");
        customersById = new Map((result.items || []).map(customer => [Number(customer.id), customer]));
        document.getElementById("admin-customers-body").innerHTML = (result.items || []).map(customer =>
            `<tr><td>${escapeHtml(customer.full_name)}</td><td>${escapeHtml(customer.email)}</td><td>${escapeHtml(customer.phone || "—")}</td><td>${escapeHtml(customer.order_count || 0)}</td><td><button type="button" data-customer-detail="${Number(customer.id)}">Chi tiết / sửa</button></td></tr>`
        ).join("") || '<tr><td colspan="5">Chưa có khách hàng.</td></tr>';
    }

    async function loadFraudAssessments() {
        const result = await api("/api/admin/fraud-assessments");
        const body = document.getElementById("admin-fraud-body");
        const orderRows = (result.items || []).map(item => {
            const reasons = item.reasons_json ? JSON.parse(item.reasons_json) : [];
            const exemptCod = item.payment_method === "cod" && item.enforcement_action === "monitor_only";
            const factors = exemptCod ? JSON.parse(item.risk_factors_json || "[]") : [];
            const policy = exemptCod ? "COD · miễn duyệt theo chính sách"
                : item.enforcement_action === "reconcile" ? "Cần đối soát VNPAY · Chặn giao hàng"
                : item.enforcement_action === "monitor_only" ? "Theo dõi · Chỉ giao khi IPN xác nhận QR"
                : item.review_status || "—";
            const actions = [
                `<button type="button" data-fraud-order="${Number(item.order_id)}">Chi tiết</button>`,
                !item.enforcement_action && item.review_status === "pending" && item.adaptive_decision === "REVIEW"
                    ? `<button type="button" data-fraud-review="approved" data-order-id="${Number(item.order_id)}">Phê duyệt</button>
                       <button type="button" data-fraud-review="rejected" data-order-id="${Number(item.order_id)}">Từ chối</button>`
                    : ""
            ].join(" ");
            return `<tr>
                <td>#${escapeHtml(item.order_id)}</td>
                <td>${escapeHtml(item.customer_name)}<br><small>${escapeHtml(item.customer_email)}</small></td>
                <td>${Number.isFinite(Number(item.gnn_probability)) ? `${(Number(item.gnn_probability) * 100).toFixed(2)}%` : "—"}</td>
                <td>${escapeHtml(item.risk_score)}</td>
                <td>${escapeHtml(item.risk_level)}</td>
                <td>${escapeHtml(item.adaptive_decision)}<br><small>${escapeHtml(policy)}</small></td>
                <td>${escapeHtml(item.gnn_status)}${item.gnn_model_version ? `<br><small>${escapeHtml(item.gnn_model_version)}</small>` : ""}</td>
                <td>${escapeHtml(reasons.join(", ") || "—")}${factors.map(factor =>
                    `<br><small>${escapeHtml(factor.code)}: ${escapeHtml(factor.points)} điểm</small>`).join("")}</td>
                <td>${actions}</td>
            </tr>`;
        });
        const deniedRows = (result.denied_items || []).map(item => {
            const reasons = item.reasons_json ? JSON.parse(item.reasons_json) : [];
            return `<tr>
                <td>Bị từ chối</td>
                <td>${escapeHtml(item.customer_name)}<br><small>${escapeHtml(item.customer_email)}</small></td>
                <td>${(Number(item.gnn_probability) * 100).toFixed(2)}%</td>
                <td>${escapeHtml(item.risk_score)}</td>
                <td>${escapeHtml(item.risk_level)}</td>
                <td>DENY</td>
                <td>${escapeHtml(item.gnn_status)}<br><small>${escapeHtml(item.gnn_model_version)}</small></td>
                <td>${escapeHtml(reasons.join(", ") || "—")}</td>
                <td><button type="button" data-fraud-denial="${escapeHtml(item.checkout_id)}">Chi tiết</button></td>
            </tr>`;
        });
        body.innerHTML = [...orderRows, ...deniedRows].join("") || '<tr><td colspan="9">Chưa có đánh giá giao dịch.</td></tr>';
        await loadAuditLogs();
    }

    async function loadAuditLogs() {
        const result = await api("/api/admin/audit-logs");
        document.getElementById("admin-audit-body").innerHTML = (result.items || []).map(item => {
            const details = JSON.parse(item.details_json || "{}");
            return `<tr><td>${escapeHtml(item.created_at)}</td><td>${escapeHtml(item.admin_name)}<br><small>${escapeHtml(item.admin_email)}</small></td><td>${escapeHtml(item.action)}</td><td>${escapeHtml(item.entity_type)} #${escapeHtml(item.entity_id)}</td><td>${escapeHtml(JSON.stringify(details))}</td></tr>`;
        }).join("") || '<tr><td colspan="5">Chưa có nhật ký quản trị.</td></tr>';
    }

    function renderFraudDetail(item) {
        const factors = (item.risk_factors || []).map(factor =>
            `<li>${escapeHtml(factor.code)}: ${escapeHtml(factor.points)} điểm</li>`
        ).join("") || "<li>Không có lý do bổ sung.</li>";
        const gnnFactors = (item.gnn_factors || []).map(factor =>
            `<li>${escapeHtml(factor.feature)}: ${escapeHtml(factor.impact)}</li>`
        ).join("") || "<li>Không có yếu tố GNN nổi bật.</li>";
        const features = Object.entries(item.features || {}).map(([name, value]) =>
            `<li>${escapeHtml(name)}: ${escapeHtml(value)}</li>`
        ).join("");
        document.getElementById("admin-fraud-detail").innerHTML = `
            <h3>Chi tiết đánh giá ${item.order_id ? `đơn #${escapeHtml(item.order_id)}` : "giao dịch bị từ chối"}</h3>
            <p>Fraud Probability: ${Number(item.gnn_probability * 100).toFixed(2)}% · Risk Score: ${escapeHtml(item.risk_score)} · Mức: ${escapeHtml(item.risk_level)}</p>
            <p>GraphSAGE: ${escapeHtml(item.gnn_model_version)} · Trạng thái: ${escapeHtml(item.gnn_status)} · Inference: ${escapeHtml(item.inference_ms)} ms · Graph neighbors: ${escapeHtml(item.graph_neighbors)}</p>
            <h4>Lý do đánh giá</h4><ul>${factors}</ul>
            <h4>Yếu tố mô hình</h4><ul>${gnnFactors}</ul>
            <h4>Features đã chuẩn hóa</h4><ul>${features}</ul>
            <h4>Graph entities đã giả danh hóa</h4><pre>${escapeHtml(JSON.stringify(item.entities || {}, null, 2))}</pre>`;
    }

    async function showOrderDetail(orderId) {
        const order = await api(`/api/orders/admin/${orderId}`);
        const items = (order.items || []).map(item =>
            `<li>${escapeHtml(item.product_name)} × ${escapeHtml(item.quantity)} — ${formatPrice(item.subtotal)}</li>`
        ).join("") || "<li>Không có sản phẩm.</li>";
        const history = (order.status_history || []).map(item =>
            `<li>${escapeHtml(item.changed_at)} · ${escapeHtml(item.event_description)}</li>`
        ).join("") || "<li>Chưa có cập nhật trạng thái.</li>";
        const payment = order.vnpay_transaction;
        const paymentEvents = (order.payment_events || []).map(item =>
            `<li>${escapeHtml(item.created_at)} · ${item.callback_source === "RETURN" ? "Return (chỉ ghi nhận)" :
                (item.callback_source === "IPN" ? "IPN · " : "") + escapeHtml(item.event_type)} · mã ${escapeHtml(item.response_code)}${item.callback_source
                ? ` · Loại: ${escapeHtml(item.vnp_card_type || "—")} · Ngân hàng: ${escapeHtml(item.vnp_bank_code || "—")}` : ""}</li>`
        ).join("") || "<li>Chưa có sự kiện thanh toán.</li>";
        document.getElementById("admin-order-detail").innerHTML = `
            <h3>Đơn hàng #${escapeHtml(order.id)}</h3>
            <p>${escapeHtml(order.recipient_name || order.user_name)} · ${escapeHtml(order.shipping_details?.email || order.user_email)} · ${escapeHtml(order.recipient_phone)}</p>
            <p>Địa chỉ: ${escapeHtml(order.shipping_address)}</p>
            <p>Trạng thái: ${escapeHtml(order.status)} · Thanh toán: ${escapeHtml(order.payment_status)} · Tổng: ${formatPrice(order.total_amount)}</p>
            <h4>Phương thức và giao dịch</h4>
            <p>${escapeHtml(order.payment_method)} · ${escapeHtml(order.payment_provider || "không có cổng trực tuyến")}</p>
            ${payment ? `<p>Tham chiếu: ${escapeHtml(payment.txn_ref)} · Trạng thái: ${escapeHtml(payment.payment_state)} · Mã VNPAY: ${escapeHtml(payment.response_code || "—")}</p>
                <p>Mã giao dịch VNPAY: ${escapeHtml(payment.transaction_no || "—")} · Hạn thanh toán: ${escapeHtml(payment.expires_at)}</p>`
                : "<p>Chưa có giao dịch cổng thanh toán.</p>"}
            <h4>Lịch sử thanh toán</h4><ul>${paymentEvents}</ul>
            <h4>Xác thực bổ sung</h4>
            <p>${escapeHtml(order.checkout_authentication_status || "none")} · ${escapeHtml(order.checkout_authentication_method || "none")}</p>
            <h4>Sản phẩm</h4><ul>${items}</ul><h4>Lịch sử đơn hàng</h4><ul>${history}</ul>`;
    }

    async function showCustomerDetail(customerId) {
        const customer = await api(`/api/admin/customers/${customerId}`);
        const orders = (customer.orders || []).map(order =>
            `<li><button type="button" data-order-detail="${Number(order.id)}">#${Number(order.id)}</button> · ${escapeHtml(order.status)} · ${formatPrice(order.total_amount)}</li>`
        ).join("") || "<li>Khách hàng chưa có đơn hàng.</li>";
        document.getElementById("admin-customer-detail").innerHTML = `
            <h3>Hồ sơ khách hàng</h3>
            <form data-customer-edit="${Number(customer.id)}">
                <label>Họ tên <input name="full_name" value="${escapeHtml(customer.full_name)}" required maxlength="150"></label>
                <label>Số điện thoại <input name="phone" value="${escapeHtml(customer.phone || "")}" maxlength="20"></label>
                <label>Địa chỉ <input name="address" value="${escapeHtml(customer.address || "")}" maxlength="1000"></label>
                <button type="submit" class="primary-button">Lưu thông tin</button>
            </form>
            <p>Email: ${escapeHtml(customer.email)} · Ngày tạo: ${escapeHtml(customer.created_at)}</p>
            <h4>Đơn hàng (${escapeHtml(customer.order_count)})</h4><ul>${orders}</ul>`;
    }

    function resetProductForm() {
        const form = document.getElementById("admin-product-form");
        form.reset();
        form.elements.namedItem("product_id").value = "";
        form.elements.namedItem("specifications").value = "{}";
        document.getElementById("admin-product-form-title").textContent = "Thêm sản phẩm";
        document.getElementById("admin-product-cancel-edit").hidden = true;
    }

    function fillProductForm(product) {
        const form = document.getElementById("admin-product-form");
        for (const key of ["name", "brand", "category", "description", "price", "sale_price", "image", "badge", "stock"]) {
            form.elements.namedItem(key).value = product[key] ?? "";
        }
        form.elements.namedItem("specifications").value = JSON.stringify(product.specifications || {}, null, 2);
        form.elements.namedItem("is_active").checked = Boolean(product.is_active);
        form.elements.namedItem("product_id").value = String(product.id);
        document.getElementById("admin-product-form-title").textContent = `Sửa sản phẩm #${product.id}`;
        document.getElementById("admin-product-cancel-edit").hidden = false;
        form.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    function showTab(name) {
        const labels = { dashboard: "Tổng quan", orders: "Đơn hàng", products: "Sản phẩm", customers: "Khách hàng", fraud: "Kiểm duyệt giao dịch" };
        document.querySelectorAll("[data-admin-tab]").forEach(button => button.classList.toggle("active", button.dataset.adminTab === name));
        document.querySelectorAll(".admin-panel").forEach(panel => panel.hidden = true);
        const panel = document.getElementById("admin-" + name + "-panel");
        if (panel) panel.hidden = false;
        document.getElementById("admin-page-title").textContent = labels[name] || name;
        if (name === "orders") loadOrders().catch(error => alert(error.message));
        if (name === "products") loadProducts().catch(error => alert(error.message));
        if (name === "customers") loadCustomers().catch(error => alert(error.message));
        if (name === "fraud") loadFraudAssessments().catch(error => alert(error.message));
    }

    document.getElementById("admin-login-form").addEventListener("submit", async event => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        loginError.textContent = "";
        try {
            const result = await api("/api/auth/login", {
                method: "POST",
                body: JSON.stringify({ email: formData.get("email"), password: formData.get("password") })
            });
            if (!result.user || result.user.role !== "admin") throw new Error("Tài khoản này không có quyền quản trị.");
            token = result.access_token;
            localStorage.setItem("hoangdz_token", token);
            localStorage.setItem("hoangdz_user", JSON.stringify(result.user));
            loginView.hidden = true;
            appView.hidden = false;
            await Promise.all([loadSummary(), loadOrders()]);
        } catch (error) {
            loginError.textContent = error.message;
        }
    });

    document.querySelectorAll("[data-admin-tab]").forEach(button =>
        button.addEventListener("click", () => showTab(button.dataset.adminTab))
    );
    document.getElementById("admin-product-form").addEventListener("submit", async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        let specifications;
        try {
            specifications = JSON.parse(String(data.get("specifications") || "{}"));
        } catch {
            alert("Thông số sản phẩm phải là JSON hợp lệ.");
            return;
        }
        const productId = String(data.get("product_id") || "");
        const payload = {
            name: String(data.get("name") || "").trim(),
            brand: String(data.get("brand") || "").trim(),
            category: String(data.get("category") || "").trim(),
            description: String(data.get("description") || "").trim() || null,
            price: Number(data.get("price")),
            sale_price: String(data.get("sale_price") || "").trim()
                ? Number(data.get("sale_price"))
                : null,
            image: String(data.get("image") || "").trim(),
            badge: String(data.get("badge") || "").trim() || null,
            stock: Number(data.get("stock")),
            specifications,
            is_active: form.elements.namedItem("is_active").checked
        };
        try {
            await api(productId ? `/api/admin/products/${productId}` : "/api/admin/products", {
                method: productId ? "PUT" : "POST",
                body: JSON.stringify(payload)
            });
            resetProductForm();
            await loadProducts();
        } catch (error) {
            alert(error.message);
        }
    });
    document.getElementById("admin-product-cancel-edit").addEventListener("click", resetProductForm);
    document.getElementById("admin-products-body").addEventListener("click", async event => {
        const edit = event.target.closest("[data-product-edit]");
        const stockButton = event.target.closest("[data-product-stock]");
        const toggle = event.target.closest("[data-product-toggle]");
        try {
            if (edit) {
                const product = productsById.get(Number(edit.dataset.productEdit));
                if (product) fillProductForm(product);
                return;
            }
            if (stockButton) {
                const product = productsById.get(Number(stockButton.dataset.productStock));
                if (!product) return;
                const value = window.prompt("Nhập số lượng tồn kho mới:", String(product.stock));
                if (value === null) return;
                await api(`/api/admin/products/${product.id}/stock`, {
                    method: "PATCH",
                    body: JSON.stringify({ stock: Number(value) })
                });
            } else if (toggle) {
                const product = productsById.get(Number(toggle.dataset.productToggle));
                if (!product) return;
                await api(`/api/admin/products/${product.id}/visibility`, {
                    method: "PATCH",
                    body: JSON.stringify({ is_active: !product.is_active })
                });
            } else {
                return;
            }
            await loadProducts();
        } catch (error) {
            alert(error.message);
        }
    });
    document.getElementById("admin-orders-body").addEventListener("click", async event => {
        const detail = event.target.closest("[data-order-detail]");
        const save = event.target.closest("[data-order-save]");
        try {
            if (detail) {
                await showOrderDetail(Number(detail.dataset.orderDetail));
                return;
            }
            if (!save) return;
            const orderId = Number(save.dataset.orderSave);
            const status = document.querySelector(`[data-order-status="${orderId}"]`).value;
            const paymentStatus = document.querySelector(`[data-order-payment="${orderId}"]`).value;
            await api(`/api/orders/admin/${orderId}/status`, {
                method: "PATCH",
                body: JSON.stringify({ status })
            });
            await api(`/api/orders/admin/${orderId}/payment`, {
                method: "PATCH",
                body: JSON.stringify({ payment_status: paymentStatus })
            });
            await Promise.all([loadOrders(), loadSummary()]);
        } catch (error) {
            alert(error.message);
            await loadOrders();
        }
    });
    document.getElementById("admin-customers-body").addEventListener("click", async event => {
        const button = event.target.closest("[data-customer-detail]");
        if (!button) return;
        try {
            await showCustomerDetail(Number(button.dataset.customerDetail));
        } catch (error) {
            alert(error.message);
        }
    });
    document.getElementById("admin-customer-detail").addEventListener("click", async event => {
        const orderButton = event.target.closest("[data-order-detail]");
        if (!orderButton) return;
        try {
            document.querySelector('[data-admin-tab="orders"]').click();
            await showOrderDetail(Number(orderButton.dataset.orderDetail));
        } catch (error) {
            alert(error.message);
        }
    });
    document.getElementById("admin-customer-detail").addEventListener("submit", async event => {
        const form = event.target.closest("[data-customer-edit]");
        if (!form) return;
        event.preventDefault();
        const data = new FormData(form);
        try {
            await api(`/api/admin/customers/${Number(form.dataset.customerEdit)}`, {
                method: "PATCH",
                body: JSON.stringify({
                    full_name: String(data.get("full_name") || "").trim(),
                    phone: String(data.get("phone") || "").trim() || null,
                    address: String(data.get("address") || "").trim() || null
                })
            });
            await Promise.all([loadCustomers(), showCustomerDetail(Number(form.dataset.customerEdit))]);
        } catch (error) {
            alert(error.message);
        }
    });
    document.getElementById("admin-fraud-body").addEventListener("click", async event => {
        const detail = event.target.closest("[data-fraud-order]");
        const denial = event.target.closest("[data-fraud-denial]");
        const review = event.target.closest("[data-fraud-review]");
        try {
            if (detail) {
                const item = await api(`/api/admin/fraud-assessments/${Number(detail.dataset.fraudOrder)}`);
                renderFraudDetail(item);
                return;
            }
            if (denial) {
                const item = await api(`/api/admin/fraud-assessments/denials/${denial.dataset.fraudDenial}`);
                renderFraudDetail(item);
                return;
            }
            if (!review) return;
            const decision = review.dataset.fraudReview;
            const reason = window.prompt(decision === "approved" ? "Lý do phê duyệt:" : "Lý do từ chối:");
            if (reason === null) return;
            await api(`/api/admin/fraud-assessments/${Number(review.dataset.orderId)}/review`, {
                method: "POST",
                body: JSON.stringify({ decision, reason: reason.trim() })
            });
            await Promise.all([loadFraudAssessments(), loadOrders(), loadSummary()]);
        } catch (error) {
            alert(error.message);
        }
    });
    document.getElementById("admin-refresh").addEventListener("click", () => loadOrders().catch(error => alert(error.message)));
    document.getElementById("admin-logout").addEventListener("click", () => {
        localStorage.removeItem("hoangdz_token");
        localStorage.removeItem("hoangdz_user");
        token = null;
        appView.hidden = true;
        loginView.hidden = false;
    });

    Promise.resolve().then(async () => {
        if (!token) return;
        try {
            const profile = await api("/api/auth/me");
            if (profile.role !== "admin") throw new Error("Không có quyền quản trị.");
            loginView.hidden = true;
            appView.hidden = false;
            await Promise.all([loadSummary(), loadOrders()]);
        } catch (_) {
            token = null;
            localStorage.removeItem("hoangdz_token");
        }
    });
})();
