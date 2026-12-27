(function () {
    "use strict";

    const apiBase = String(window.HOANGDZ_API_BASE_URL || "").replace(/\/+$/, "");
    let token = localStorage.getItem("hoangdz_token");

    const loginView = document.getElementById("admin-login-view");
    const appView = document.getElementById("admin-app-view");
    const loginError = document.getElementById("admin-login-error");
    const loginForm = document.getElementById("admin-login-form");
    const loginButton = loginForm.querySelector('button[type="submit"]');
    const pageTitle = document.getElementById("admin-page-title");

    let sessionRevision = 0;
    let viewRevision = 0;
    const READ_TIMEOUT = 15000;
    async function api(path, options = {}) {
        const revision = sessionRevision;
        const session = token;
        const signingIn = path === "/api/auth/login";
        const response = await fetch(apiBase + path, {
            signal: AbortSignal.timeout(READ_TIMEOUT),
            ...options,
            headers: {
                "Content-Type": "application/json",
                ...(!signingIn && session ? { Authorization: "Bearer " + session } : {}),
                ...(options.headers || {})
            }
        }).catch(error => {
            if (error.name === "TimeoutError") throw new Error("Máy chủ phản hồi quá chậm. Vui lòng thử lại.");
            if (!signingIn && options.method && options.method !== "GET") throw new Error("Mất kết nối. Kiểm tra lại trạng thái trước khi gửi lại.");
            throw new Error("Không thể kết nối máy chủ. Vui lòng kiểm tra mạng và thử lại.");
        });
        // Never let an old 401 clear a more recent login.
        if (revision !== sessionRevision || session !== token) throw new Error("Phiên đăng nhập đã thay đổi.");
        if (response.status === 401) {
            if (signingIn) throw new Error("Email hoặc mật khẩu không đúng. Hãy kiểm tra tài khoản của môi trường này.");
            const expired = "Phiên đăng nhập đã hết hạn hoặc bị thu hồi. Vui lòng đăng nhập lại.";
            endAdminSession(expired, true);
            throw new Error(expired);
        }
        if (response.status === 403) throw new Error("Bạn không có quyền thực hiện thao tác này.");
        if (response.status === 429) throw new Error("Quá nhiều yêu cầu. Vui lòng đợi rồi thử lại.");
        if (response.status >= 500) throw new Error("Dịch vụ quản trị đang gián đoạn. Vui lòng thử lại sau.");
        const body = await response.json().catch(error => {
            if (error.name === "TimeoutError") throw new Error("Máy chủ phản hồi quá chậm. Vui lòng thử lại.");
            if (response.ok && response.status !== 204) throw new Error("Không đọc được phản hồi. Vui lòng kiểm tra lại trạng thái.");
            return {};
        });
        if (revision !== sessionRevision || session !== token) throw new Error("Phiên đăng nhập đã thay đổi.");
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

    /* Lớp hiển thị thuần túy. Không dùng nhãn hoặc màu để quyết định nghiệp vụ. */
    const tuDien = {
      decision: {
        allow:  ['Cho phép tiếp tục', 'ok', 'Đơn đã qua bước đánh giá rủi ro. Hãy kiểm tra riêng tình trạng thanh toán trước khi xử lý đơn.'],
        review: ['Chờ duyệt', 'wait', 'Xem các yếu tố cần chú ý và đối chiếu thông tin đơn hàng trước khi quyết định.'],
        challenge: ['Cần xác thực thêm', 'info', 'Xem hướng dẫn của từng phương thức thanh toán và kết quả xác thực mới nhất.'],
        deny: ['Bị từ chối', 'bad', 'Hệ thống đã từ chối giao dịch ở bước đánh giá rủi ro. Xem chi tiết để biết lý do.']
      },
      risk: {low:['Thấp','ok'],medium:['Trung bình','wait'],high:['Cao','bad'],critical:['Rất cao','bad']},
      payment: {unpaid:['Chưa thanh toán','wait'],paid:['Đã thanh toán','ok'],pending:['Chờ xác nhận thanh toán','wait'],failed:['Thanh toán thất bại','bad'],refunded:['Đã hoàn tiền','info'],partially_refunded:['Đã hoàn một phần','info'],cancelled:['Đã hủy thanh toán','neutral']},
      simulation: {completed:['Đã hoàn tất mô phỏng','info'],pending:['Đang chờ mô phỏng','wait'],failed:['Mô phỏng thất bại','bad'],cancelled:['Đã hủy mô phỏng','neutral']},
      order: {preparing:['Đang chuẩn bị','info'],pending:['Chờ xử lý','wait'],confirmed:['Đã xác nhận','info'],processing:['Đang xử lý','info'],shipped:['Đã gửi hàng','info'],shipping:['Đang giao hàng','info'],delivered:['Đã giao hàng','ok'],completed:['Đã hoàn tất','ok'],cancelled:['Đã hủy','neutral'],canceled:['Đã hủy','neutral']},
      analysis: {complete:['Đã phân tích','ok'],completed:['Đã phân tích','ok'],pending:['Chờ phân tích','wait'],failed:['Phân tích thất bại','bad'],unavailable:['Chưa thể phân tích','neutral'],not_required:['Không yêu cầu','neutral']},
      auth: {research_3ds:['3DS nghiên cứu'],stripe_3ds:['3DS qua Stripe'],none:['Không yêu cầu'],manual_review:['Duyệt thủ công']},
      verification: {manual_review:['Chờ xét duyệt','wait'],none:['Không yêu cầu'],not_required:['Không yêu cầu','neutral'],required:['Cần xác thực','wait'],pending:['Chờ xác thực','wait'],verified:['Đã xác thực','ok'],failed:['Xác thực thất bại','bad'],cancelled:['Đã hủy xác thực','neutral'],expired:['Đã hết hạn xác thực','wait']},
      review: {not_required:['Không cần duyệt','neutral'],pending:['Chờ duyệt','wait'],approved:['Đã duyệt','ok'],rejected:['Đã từ chối','bad']},
      provider: {vnpay_sandbox:['VNPAY thử nghiệm'],stripe_sandbox:['Stripe thử nghiệm']},
      method: {simulation:['Thanh toán mô phỏng'],stripe_card:['Thẻ qua Stripe','neutral'],cod:['Thanh toán khi nhận hàng','neutral'],bank_transfer:['Chuyển khoản','neutral'],vnpay:['VNPAY','neutral'],vnpayqr:['Quét mã QR qua VNPAY','neutral'],vnbank:['Thẻ hoặc tài khoản ngân hàng nội địa','neutral'],intcard:['Thẻ quốc tế qua VNPAY','neutral'],credit_card:['Thẻ tín dụng hoặc ghi nợ','neutral']},
      feature: {
        amount:['Giá trị đơn hàng'],
        account_age_days:['Tuổi tài khoản theo ngày'],
        recent_transactions:['Số giao dịch gần đây'],
        failed_payments:['Số lần thanh toán thất bại'],
        known_devices:['Số thiết bị đã biết'],
        new_device:['Thiết bị mới'],
        device_accounts:['Số tài khoản dùng chung thiết bị'],
        location_anomaly:['Vị trí bất thường'],
        previous_transactions:['Số giao dịch trước đây'],
        failed_authentications:['Số lần xác thực thất bại'],
        hours_since_last:['Số giờ từ giao dịch gần nhất'],
        linked_risk:['Rủi ro từ tài khoản liên quan'],
        shared_address_accounts:['Số tài khoản dùng chung địa chỉ']
      },
      reason: {
        address_sharing:['Nhiều tài khoản dùng chung địa chỉ giao hàng'],
        payment_failures:['Có lần thanh toán thất bại trước đó'],
        authentication_failures:['Có lần xác thực thất bại trước đó'],
        unfamiliar_network:['Khách dùng mạng chưa từng ghi nhận'],
        checkout_velocity:['Nhiều lần đặt hàng trong thời gian ngắn'],
        device_sharing:['Thiết bị được dùng chung giữa các tài khoản'],
        challenge_requires_review:['Đơn cần được xem xét sau bước yêu cầu xác thực'],
        large_order:['Đơn hàng có giá trị lớn'],
        new_account:['Tài khoản mới tạo'],
        new_device:['Khách dùng thiết bị mới'],
        rapid_retry:['Khách thử lại trong thời gian ngắn'],
        connected_account_risk:['Có tín hiệu rủi ro từ tài khoản liên quan'],
        gnn_probability:['Ước tính nguy cơ gian lận của hệ thống']
      }
    };
    const trong = v => v == null || (typeof v === 'string' && v.trim()==='');
    function nhanQuanTri(nhom, giaTri) {
      const key = typeof giaTri === 'string' ? giaTri.trim().toLowerCase() : '';
      const bang = Object.hasOwn(tuDien,nhom) ? tuDien[nhom] : null;
      if (bang && Object.hasOwn(bang,key)) {
        const [text,tone='neutral',suggestion=''] = bang[key];
        return {text,tone,suggestion,known:true};
      }
      const text=trong(giaTri) ? (nhom==='reason'?'Chưa có thông tin về yếu tố này':'Chưa có dữ liệu') :
        (nhom==='reason'?'Yếu tố khác':'Chưa xác định');
      return {text, tone:'neutral', suggestion:'',known:false};
    }
    function yeuToHienThi(values) {
      if (!Array.isArray(values)) return [];
      const texts = values.filter(v=>!trong(v)).map(v=>nhanQuanTri('reason',v).text);
      return [...new Set(texts)];
    }
    function soHopLe(v) {
      if (typeof v==='number') return Number.isFinite(v)?v:null;
      if (typeof v!=='string'||!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(v.trim())) return null;
      const n=Number(v);return Number.isFinite(n)?n:null;
    }
    function hienDiem(value) {
      const n=soHopLe(value);
      return n===null?'Chưa có dữ liệu':new Intl.NumberFormat('vi-VN',{maximumFractionDigits:2}).format(n)+' điểm';
    }
    function hienTyLe(value,donVi) {
      const n=soHopLe(value);
      if(n===null || n<0 || !['fraction','percent'].includes(donVi))return 'Chưa có dữ liệu';
      const pct=donVi==='fraction'?n*100:n;
      if(pct>100)return 'Chưa có dữ liệu';
      if(pct>0 && pct<0.01)return 'Dưới 0,01%';
      if(pct<100 && pct>99.99)return 'Trên 99,99%';
      return new Intl.NumberFormat('vi-VN',{maximumFractionDigits:2}).format(pct)+'%';
    }


    /**
     * Giao diện quản trị. Không gắn sự kiện nghiệp vụ, không gửi yêu cầu.
     * Đặt hdz-admin trên gốc Admin. Gọi lại sau mỗi lần trang dựng hàng mới.
     * Không thay id, data-action, name, value, type, disabled hay selected.
     */

    const symbols={
      view:'M2 12Q12-4 22 12Q12 28 2 12ZM15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z',
      update:'M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM7 3v6h9V3M7 21v-7h10v7',
      approve:'m4 12 5 5L20 6',
      reject:'M6 6l12 12M18 6 6 18',
      refresh:'M3 11a9 9 0 0 1 15.5-5.2L21 8M21 3v5h-5M21 13a9 9 0 0 1-15.5 5.2L3 16M3 21v-5h5',
      cancel:'M18 12H5m6-6-6 6 6 6',edit:'M14 5l5 5M4 16 17 3a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1Z',
      add:'M5 12h14M12 5v14', remove:'M3 6h18M8 6V3h8v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
      shop:'M3 10h18l-2-7H5ZM4 10v11h16V10M9 21v-7h6v7',
      filter:'M2 5h20M5 12h14M9 19h6',close:'M6 6l12 12M18 6 6 18',
      orders:'M6 7h12l2 14H4L6 7ZM9 10V6a3 3 0 0 1 6 0v4',
      product:'M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
      review:'M12 2 3.5 5.5V11c0 5 4 8.6 8.5 11 4.5-2.4 8.5-6 8.5-11V5.5L12 2Z M8 11.6l2.6 2.6 5.3-5.3',
      grid:'M3 3h7v9H3zM3 16h7v5H3zM14 3h7v5h-7zM14 12h7v9h-7z',
      people:'M2 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1M12 7.5a3.5 3.5 0 1 0-7 0 3.5 3.5 0 1 0 7 0M16 4a3.5 3.5 0 0 1 0 7m2 3q4 1 4 6',
      clock:'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M12 6v6l4 2',
      warn:'M12 3 1.8 21h20.4ZM12 10v4m0 3v.2',
      info:'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M12 11v5M12 7.5v.3',
      help:'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M9 9a3 3 0 1 1 4.7 2.5Q12 12.5 12 14m0 3h.01',
      search:'M18 10.5a7.5 7.5 0 1 0-15 0 7.5 7.5 0 0 0 15 0M16 16l5 5',
      arrow:'m9 6 6 6-6 6',down:'m6 9 6 6 6-6',menu:'M3 5h18M3 12h18M3 19h18',
      lock:'M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
      note:'M4 3h16v18l-4-2-4 2-4-2-4 2V3ZM8 8h8m-8 4h5',
      card:'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM2 10h20M6 15h4'
    };
    const buttonPalette={view:'plain',update:'primary',approve:'positive',reject:'danger',refresh:'plain',edit:'plain',cancel:'plain',add:'primary',remove:'danger',shop:'plain',help:'plain',close:'plain'};
    function iconPath(key) {
      return Object.hasOwn(symbols,key)?symbols[key]:'';
    }
    function buttonClass(action) {
      const color=Object.hasOwn(buttonPalette,action)?buttonPalette[action]:'plain';
      return 'ha-btn ha-btn--'+color;
    }
    /* Thêm biểu tượng trang trí mà không thay nội dung hay nút đã có. */
    function styleButton(el,action,{icon=true}={}){
      if(!el || !['A','BUTTON','INPUT'].includes(el.tagName))return el;
      const prev=el.querySelector('svg[data-ha-symbol]');
      el.classList.remove('ha-btn--plain','ha-btn--primary','ha-btn--positive','ha-btn--danger');
      el.classList.add(...buttonClass(action).split(' '));
      const path=iconPath(action);
      if(!icon||!path||el.tagName==='INPUT'){prev?.remove();return el}
      if(prev){prev.querySelector('path')?.setAttribute('d',path);return el}
      if(el.querySelector('svg,img,i,[role="img"]'))return el;
      const doc=el.ownerDocument,ns='http://www.w3.org/2000/svg';
      const svg=doc.createElementNS(ns,'svg'),p=doc.createElementNS(ns,'path');
      svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
      svg.setAttribute('focusable','false');svg.setAttribute('data-ha-symbol','');
      p.setAttribute('d',path);svg.append(p);el.prepend(svg);
      return el;
    }
    /* Dùng label để giữ nguyên cả giá trị ngầm định của option không có value. */
    function styleSelect(select,group){
      if(!select || select.tagName!=='SELECT'||select.multiple||select.size>1)return select;
      select.classList.add('ha-select');
      for(const opt of select.options){
        const label=nhanQuanTri(group,opt.value);
        if(label.known)opt.label=label.text;
      }
      if (![...select.options].some(option => option.value === select.dataset.original)) {
          select.selectedIndex = -1;
          const unknown = document.createElement("small");
          unknown.textContent = nhanQuanTri(group,select.dataset.original).text;
          select.after(unknown);
      }
      setSelectTone(select,group);
      return select;
    }
    function setSelectTone(select,group) {
      select.setAttribute('data-ha-tone',nhanQuanTri(group,select.value).tone);
    }
    function icon(key) {
        return `<svg aria-hidden="true" class="ha-icon" viewBox="0 0 24 24"><path d="${iconPath(key)}"/></svg>`;
    }
    function decorate(root) {
        root.querySelectorAll("[data-ha-button]").forEach(el => styleButton(el, el.dataset.haButton));
        root.querySelectorAll("select[data-ha-group]").forEach(el => styleSelect(el, el.dataset.haGroup));
        if (root.matches("tbody")) {
            const headers = root.closest("table").tHead.rows[0].cells;
            for (const row of root.rows) {
                if (row.cells.length === headers.length) {
                    for (const cell of row.cells) cell.dataset.haLabel = headers[cell.cellIndex].textContent;
                }
            }
        }
    }

    const tabs = { dashboard:"grid", orders:"orders", products:"product", customers:"people", fraud:"review" };
    document.querySelectorAll("[data-admin-tab]").forEach(button => {
        button.insertAdjacentHTML("afterbegin", icon(tabs[button.dataset.adminTab]));
    });
    document.querySelector("[data-icon=review]").innerHTML = icon("review");
    document.getElementById("admin-logout").insertAdjacentHTML("afterbegin", icon("cancel"));
    decorate(document.body);

    function badge(group, value) {
        const {text,tone} = nhanQuanTri(group,value);
        return `<span class="ha-badge" data-ha-tone="${tone}">${text}</span>`;
    }

    function label(group, code) {
        const value = nhanQuanTri(group, code);
        return value.known || trong(code) ? value.text : value.text + " (" + escapeHtml(code) + ")";
    }

    function notice(area, message = "", failed = false) {
        let el = document.getElementById("admin-" + area + "-message");
        if (!el) {
            const panel = document.getElementById("admin-" + area + "-panel");
            el = document.createElement("p");
            el.id = "admin-" + area + "-message";
            el.className = "ha-message";
            el.setAttribute("role","status");
            panel.querySelector(".admin-panel-heading").after(el);
        }
        el.hidden = !message;
        el.classList.toggle("ha-error", failed);
        el.textContent = message;
    }

    function identity(id, name, email) {
        return `<div class="ha-identity"><span class="ha-order-icon">${icon("orders")}</span>
            <div><strong>${id == null ? "Bị từ chối" : "#" + escapeHtml(id)}</strong>
            <div>${escapeHtml(name || "Khách hàng")}</div><small>${escapeHtml(email).replace("@", "<wbr>@")}</small></div></div>`;
    }

    function openDetail(type, html) {
        const dialog = document.getElementById("admin-detail");
        dialog.querySelectorAll("section").forEach(section => {
            section.hidden = section.id !== "admin-" + type + "-detail";
            section.innerHTML = section.hidden ? "" : html;
        });
        dialog.querySelector("h3").id = "admin-detail-title";
        dialog.showModal();
        dialog.scrollTop = 0;
    }

    function confirmChange(orderId, change) {
        const box = document.getElementById("admin-confirm");
        document.getElementById("admin-confirm-title").textContent = "Cập nhật đơn #" + orderId;
        document.getElementById("admin-change").textContent = change;
        box.returnValue = "cancel";
        return new Promise(resolve => {
            box.addEventListener("close", () => resolve(box.returnValue === "confirm"), {once:true});
            box.showModal();
        });
    }

    function busy(button, value) {
        button.disabled = value;
        button.setAttribute("aria-busy", String(value));
    }

    const orderCodes = ["pending", "confirmed", "preparing", "shipping", "delivered", "cancelled"];

    // Lọc trên chính các hàng đã tải để giữ nguyên lựa chọn chưa lưu và không gọi thêm API.
    function filterRows(area) {
        const controls = document.querySelector(`[data-area="${area}"]`);
        if (!controls) return;
        const body = document.getElementById("admin-" + area + "-body");
        const status = document.getElementById("admin-" + area + "-matches");
        const fold = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replaceAll("đ","d");
        const query = fold(controls.querySelector("input").value.trim());
        const filter = controls.querySelector("select").value;
        const rows = body.querySelectorAll("tr[data-filter-value]");
        let count = 0;
        for (const row of rows) {
            row.hidden = Boolean((filter && row.dataset.filterValue !== filter) ||
                (query && !fold(row.cells[0].textContent).includes(query)));
            if (!row.hidden) count++;
        }
        status.hidden = !rows.length || !(query || filter);
        status.textContent = count ? `Hiển thị ${count} trong ${rows.length} kết quả đã tải.` : "Không có kết quả phù hợp.";
        body.closest("table").hidden = Boolean(rows.length && !count);
    }

    function resetFilters(controls) {
        controls.querySelector("input").value = "";
        controls.querySelector("select").value = "";
        filterRows(controls.dataset.area);
    }

    for (const controls of document.querySelectorAll(".ha-filters")) {
        const select = controls.querySelector("select");
        const group = select.dataset.filter;
        const keys = group === "order" ? orderCodes : ["low","medium","high","critical"];
        for (const key of keys) select.add(new Option(nhanQuanTri(group,key).text,key));
        controls.addEventListener("input", () => filterRows(controls.dataset.area));
        controls.querySelector("button").addEventListener("click", () => resetFilters(controls));
    }

    // Chỉ hiển thị phản hồi mới nhất của mỗi danh sách trong phiên hiện tại.
    const revisions = new Map();
    const listPages = new Map();
    const pagedLists = new Map([["orders",loadOrders], ["products",loadProducts], ["customers",loadCustomers]]);

    function renderPager(area, body, result) {
        const load = pagedLists.get(area);
        if (!load) return;
        const page = Number(result.page);
        const pages = Number(result.total_pages);
        const id = "admin-" + area + "-pager";
        const previous = document.getElementById(id);
        const retainFocus = previous?.contains(document.activeElement);
        previous?.remove();
        listPages.set(area, Number.isSafeInteger(page) && page > 0 ? page : 1);
        if (!Number.isSafeInteger(pages) || pages <= 1 || !Number.isSafeInteger(page) || page < 1) return;

        const nav = document.createElement("nav");
        nav.id = id;
        nav.className = "ha-pager";
        nav.setAttribute("aria-label","Phân trang danh sách");
        const info = document.createElement("span");
        info.setAttribute("role","status");
        info.textContent = `Trang ${page} / ${pages}`;
        function pagerButton(text, target) {
            const button = document.createElement("button");
            button.type = "button";
            button.dataset.haButton = "plain";
            button.textContent = text;
            button.disabled = target < 1 || target > pages;
            button.addEventListener("click", async () => {
                if (body.hasAttribute("aria-busy") || body.querySelector('[aria-busy="true"]')) return;
                const unsaved = [...body.querySelectorAll("select[data-original]")].some(s => s.value !== s.dataset.original);
                if (unsaved && !window.confirm("Đổi trang sẽ bỏ các lựa chọn chưa lưu. Bạn muốn tiếp tục?")) return;
                busy(button,true);
                try { await load(target); }
                finally { if (button.isConnected) busy(button,false); }
            });
            return button;
        }
        nav.append(pagerButton("Trang trước", page - 1),info,pagerButton("Trang sau", page + 1));
        body.closest(".ha-table-wrap").after(nav);
        decorate(nav);
        if (retainFocus) nav.querySelector("button:enabled")?.focus({preventScroll:true});
    }

    async function getRows(area, path, columns, render) {
        const body = document.getElementById("admin-" + area + "-body");
        const revision = Symbol();
        revisions.set(area, revision);
        body.setAttribute("aria-busy","true");
        try {
            const result = await api(path);
            if (revisions.get(area) !== revision) return false;
            body.innerHTML = render(result);
            renderPager(area,body,result);
            decorate(body);
            filterRows(area);
            return true;
        } catch (error) {
            if (revisions.get(area) !== revision) return false;
            body.innerHTML = `<tr><td class="ha-error" colspan="${columns}" role="alert">${escapeHtml(error.message)}</td></tr>`;
            filterRows(area);
            return false;
        } finally {
            if (revisions.get(area) === revision) body.removeAttribute("aria-busy");
        }
    }

    async function loadSummary() {
        const revision = Symbol();
        revisions.set("summary",revision);
        const current = token;
        const summary = await api("/api/orders/admin/summary").catch(error => {
            if (current === token && revisions.get("summary") === revision) {
                notice("dashboard",error.message,true);
                document.getElementById("admin-stats").replaceChildren();
            }
            return null;
        });
        if (!summary || !current || current !== token || revisions.get("summary") !== revision) return;
        notice("dashboard");
        document.getElementById("admin-stats").innerHTML = [
            ["Tổng đơn hàng", summary.total_orders],
            ["Chờ xác nhận", summary.pending_orders],
            ["Đang xử lý", summary.active_orders],
            ["Doanh thu đã thanh toán", formatPrice(summary.revenue_total)]
        ].map(([label, value]) => `<article class="admin-stat-card"><span>${label}</span><strong>${escapeHtml(value ?? "—")}</strong></article>`).join("");
    }

    let productsById = new Map();

    function orderSelect(order, payment) {
        const group = payment ? "payment" : "order";
        const value = payment ? order.payment_status : order.status;
        const title = payment ? "Thanh toán" : "Trạng thái";
        const options = payment ? ["unpaid", "paid", "refunded"]
            : orderCodes;
        return `<select aria-label="${title} đơn #${Number(order.id)}" data-ha-group="${group}"
                data-original="${escapeHtml(value)}" data-order-${payment ? "payment" : "status"}="${Number(order.id)}">
            ${options.map(code => `<option value="${code}" ${code === value ? "selected" : ""}>${label(group,code)}</option>`).join("")}
        </select>`;
    }

    async function loadOrders(page = listPages.get("orders") || 1) {
        notice("orders");
        return getRows("orders", `/api/orders/admin/all?page=${page}&page_size=50`, 5, result =>
            (result.orders || []).map(order => `<tr data-filter-value="${escapeHtml(order.status)}">
                <td>${identity(order.id,order.user_name,order.user_email)}</td>
                <td><strong class="ha-cash">${formatPrice(order.total_amount)}</strong>
                    ${order.research_payment ? `<small>${label("simulation", order.research_payment)} · Không thu tiền</small>` : ""}</td>
                <td>${orderSelect(order,true)}</td><td>${orderSelect(order,false)}</td>
                <td><div class="ha-actions">
                    <button type="button" data-ha-button="view" data-order-detail="${Number(order.id)}">Chi tiết</button>
                    <button type="button" data-ha-button="update" data-order-save="${Number(order.id)}">Cập nhật</button>
                </div></td>
            </tr>`).join("") || '<tr><td colspan="5">Chưa có đơn hàng.</td></tr>');
    }

    async function loadProducts(page = listPages.get("products") || 1) {
        return getRows("products",`/api/admin/products?page=${page}&page_size=100`,7,result => {
            productsById = new Map((result.items || []).map(product => [Number(product.id), product]));
            return (result.items || []).map(product =>
                `<tr><td>${escapeHtml(product.name)}</td><td>${escapeHtml(product.brand)}</td><td>${escapeHtml(product.category)}</td><td>${formatPrice(product.sale_price || product.price)}</td><td>${escapeHtml(product.stock)}</td><td>${product.is_active ? "Đang bán" : "Ngừng bán"}</td><td>
                    <button type="button" data-ha-button="edit" data-product-edit="${Number(product.id)}">Sửa</button>
                    <button type="button" data-ha-button="product" data-product-stock="${Number(product.id)}">Tồn kho</button>
                    <button type="button" data-ha-button="plain" data-product-toggle="${Number(product.id)}">${product.is_active ? "Ngừng bán" : "Mở bán"}</button>
                </td></tr>`
            ).join("") || '<tr><td colspan="7">Chưa có sản phẩm.</td></tr>';
        });
    }

    async function loadCustomers(page = listPages.get("customers") || 1) {
        return getRows("customers",`/api/admin/customers?page=${page}&page_size=100`,5,result => {
            return (result.items || []).map(customer =>
                `<tr><td>${escapeHtml(customer.full_name)}</td><td>${escapeHtml(customer.email)}</td><td>${escapeHtml(customer.phone || "—")}</td><td>${escapeHtml(customer.order_count || 0)}</td><td><button type="button" data-ha-button="view" data-customer-detail="${Number(customer.id)}">Chi tiết / sửa</button></td></tr>`
            ).join("") || '<tr><td colspan="5">Chưa có khách hàng.</td></tr>';
        });
    }

    function policy(item) {
        if (item.enforcement_action === "reconcile") return "Cần đối soát VNPAY · Chặn giao hàng";
        if (item.enforcement_action === "monitor_only") {
            if (item.payment_method === "cod") return "COD · miễn duyệt theo chính sách";
            if (item.payment_method === "bank_transfer" && item.payment_provider === null) {
                return "Chuyển khoản · miễn duyệt rủi ro" +
                    (item.payment_status === "unpaid" && item.order_status !== "cancelled" ? " · Chờ đối soát" : "");
            }
            return "Chỉ giao khi IPN của VNPAY xác nhận thanh toán QR";
        }
        if (item.review_status === "rejected") return "Quản trị viên đã từ chối";
        if (item.review_status === "approved") return "Đã duyệt · Kiểm tra thanh toán riêng";
        if (item.adaptive_decision === "DENY") return "Giao dịch đã bị chặn";
        if (item.authentication_status === "failed") return "Xác thực thất bại";
        if (item.adaptive_decision === "CHALLENGE") {
            return item.authentication_status === "required"
                ? "Chờ khách hàng xác thực" : label("verification",item.authentication_status);
        }
        if (item.adaptive_decision === "ALLOW") return "Kiểm tra trạng thái thanh toán";
        return item.review_status === "pending" ? "Đối chiếu thông tin trước khi quyết định" : label("review",item.review_status);
    }

    function assessmentRow(item, denied) {
        const id = Number(item.order_id);
        const action = denied ? `data-fraud-denial="${escapeHtml(item.checkout_id)}"` : `data-fraud-order="${id}"`;
        const reviewable = !denied && !item.enforcement_action && item.review_status === "pending" &&
            item.adaptive_decision === "REVIEW";
        const decision = denied ? "DENY" : item.adaptive_decision;
        // Quyết định ban đầu, tình trạng duyệt và thanh toán là các trường độc lập.
        let main = badge("decision",decision);
        if (!denied && decision !== "DENY") {
            if (item.enforcement_action === "reconcile") main = '<span class="ha-badge" data-ha-tone="bad">Cần đối soát</span>';
            else if (item.enforcement_action === "monitor_only") main = '<span class="ha-badge" data-ha-tone="info">Theo dõi</span>';
            else if (decision === "REVIEW" || ["approved","rejected"].includes(item.review_status)) main = badge("review",item.review_status);
            else if (decision === "CHALLENGE" && ["verified","failed"].includes(item.authentication_status)) main = badge("verification",item.authentication_status);
        }
        return `<tr data-filter-value="${escapeHtml(String(item.risk_level || "").toLowerCase())}">
            <td>${identity(denied ? null : item.order_id,item.customer_name,item.customer_email)}</td>
            <td>${badge("risk",item.risk_level) + "<small>" + hienDiem(item.risk_score) + "</small>"}</td>
            <td>${main}<small class="${item.enforcement_action === "reconcile" ? "ha-error" : ""}">${denied ? "Giao dịch đã bị chặn" : policy(item)}</small>
                ${item.gnn_status && item.gnn_status !== "complete" ? `<small>${label("analysis",item.gnn_status)}</small>` : ""}</td>
            <td><div class="ha-actions">
                <button type="button" data-ha-button="view" ${action}>Chi tiết</button>
                ${reviewable ? `<button type="button" data-ha-button="approve" data-fraud-review="approved" data-order-id="${id}">Phê duyệt</button>
                    <button type="button" data-ha-button="reject" data-fraud-review="rejected" data-order-id="${id}">Từ chối</button>` : ""}
            </div></td>
        </tr>`;
    }

    let assessmentList = new Map();
    async function loadFraudAssessments() {
        notice("fraud");
        revisions.delete("audit");
        document.getElementById("admin-audit-body").replaceChildren();
        const loaded = await getRows("fraud", "/api/admin/fraud-assessments", 4, result => {
            const items = result.items || [];
            assessmentList = new Map(items.map(item => [Number(item.order_id),item]));
            return [...items.map(item => assessmentRow(item,false)),
                ...(result.denied_items || []).map(item => assessmentRow(item,true))].join("") ||
                '<tr><td colspan="4">Chưa có đánh giá giao dịch.</td></tr>';
        });
        if (loaded) await loadAuditLogs();
    }

    function readJson(value) {
        try { return JSON.parse(value); } catch { return value; }
    }

    async function loadAuditLogs() {
        const actions = new Map([["fraud.review.approved","Phê duyệt giao dịch"],["fraud.review.rejected","Từ chối giao dịch"]]);
        return getRows("audit", "/api/admin/audit-logs", 5, result => (result.items || []).map(item => {
            const details = readJson(item.details_json || "{}");
            return `<tr><td>${escapeHtml(item.created_at)}</td><td>${escapeHtml(item.admin_name)}
                <small>${escapeHtml(item.admin_email)}</small></td><td>${escapeHtml(actions.get(item.action) || item.action)}</td>
                <td>${item.entity_type === "fraud_assessment" ? "Đánh giá" : escapeHtml(item.entity_type)} #${escapeHtml(item.entity_id)}</td>
                <td><details><summary>Xem nhật ký</summary><pre>${escapeHtml(JSON.stringify(details,null,2))}</pre></details></td></tr>`;
        }).join("") || '<tr><td colspan="5">Chưa có nhật ký quản trị.</td></tr>');
    }

    function renderFraudDetail(item) {
        const factors = (item.risk_factors || []).map(factor =>
            `<li>${label("reason",factor.code)} · ${hienDiem(factor.points)}</li>`
        ).join("") || "<li>Không có lý do bổ sung.</li>";
        const gnnFactors = (item.gnn_factors || []).map(factor =>
            `<li>${label("feature",factor.feature)} · ${escapeHtml(factor.impact)}</li>`
        ).join("") || "<li>Không có yếu tố nổi bật.</li>";
        const reasons = yeuToHienThi(item.reasons).join(" · ");
        const technical = {
            adaptive_decision:item.adaptive_decision, enforcement_action:item.enforcement_action,
            risk_level:item.risk_level, gnn_status:item.gnn_status, reasons:item.reasons, risk_factors:item.risk_factors,
            gnn_factors:item.gnn_factors, features:item.features, entities:item.entities
        };
        openDetail("fraud", `
            <h3>Chi tiết đánh giá ${item.order_id ? "đơn #" + escapeHtml(item.order_id) : "giao dịch bị từ chối"}</h3>
            <p>${badge("risk",item.risk_level)} · ${hienDiem(item.risk_score)} · Xác suất gian lận theo GraphSAGE ${hienTyLe(item.gnn_probability,"fraction")}</p>
            <p>Đề xuất ban đầu · ${item.adaptive_decision === "REVIEW" ? "Duyệt thủ công" : label("decision",item.adaptive_decision)}</p>
            ${item.order_id ? `<p>${policy(item)}</p><p>Duyệt đơn · ${label("review",item.review_status)}</p>
            <p>Xác thực theo đánh giá rủi ro · ${label("verification",item.authentication_status)}</p>
            <p>Thanh toán thực tế · ${label("payment",item.payment_status)}</p>
            <p>Nếu là đơn mô phỏng, xem kết quả riêng trong chi tiết đơn hàng.</p>` : ""}
            <h4>Lý do đánh giá</h4><p>${reasons}</p><ul>${factors}</ul>
            <h4>GraphSAGE · ${label("analysis",item.gnn_status)}</h4>
            <p>Phiên bản ${escapeHtml(item.gnn_model_version || "—")} · Thời gian suy luận ${escapeHtml(item.inference_ms ?? "—")} ms · Số nút lân cận ${escapeHtml(item.graph_neighbors ?? "—")}</p>
            <p>Mức ảnh hưởng của từng yếu tố đến mô hình</p><ul>${gnnFactors}</ul>
            <details><summary>Mã kỹ thuật, đặc trưng và thực thể đã giả danh hóa</summary>
                <pre>${escapeHtml(JSON.stringify(technical,null,2))}</pre></details>`);
    }

    let detailRevision = 0;
    async function showOrderDetail(orderId) {
        const revision = ++detailRevision;
        const order = await api(`/api/orders/admin/${orderId}`);
        if (revision !== detailRevision) return;
        const items = (order.items || []).map(item =>
            `<li>${escapeHtml(item.product_name)} × ${escapeHtml(item.quantity)} — ${formatPrice(item.subtotal)}</li>`
        ).join("") || "<li>Không có sản phẩm.</li>";
        const history = (order.status_history || []).map(item =>
            `<li>${escapeHtml(item.changed_at)} · ${escapeHtml(item.event_description)}</li>`
        ).join("") || "<li>Chưa có cập nhật trạng thái.</li>";
        const payment = order.vnpay_transaction;
        const paymentEvents = (order.payment_events || []).map(item =>
            `<li>${escapeHtml(item.created_at)} · ${item.callback_source === "RETURN" ? "Trở về từ cổng (chỉ ghi nhận)" :
                (item.callback_source === "IPN" ? "IPN · " : "") + escapeHtml(item.event_type)} · mã ${escapeHtml(item.response_code)}${item.callback_source
                ? ` · Loại: ${escapeHtml(item.vnp_card_type || "—")} · Ngân hàng: ${escapeHtml(item.vnp_bank_code || "—")}` : ""}</li>`
        ).join("") || "<li>Chưa có sự kiện thanh toán.</li>";
        if (appView.hidden || document.getElementById("admin-orders-panel").hidden) return;
        openDetail("order", `
            <h3>Đơn hàng #${escapeHtml(order.id)}</h3>
            <p>${escapeHtml(order.recipient_name || order.user_name)} · ${escapeHtml(order.shipping_details?.email || order.user_email)} · ${escapeHtml(order.recipient_phone)}</p>
            <p>Địa chỉ: ${escapeHtml(order.shipping_address)}</p>
            <p>Trạng thái: ${label("order",order.status)} · Thanh toán: ${label("payment",order.payment_status)} · Tổng: ${formatPrice(order.total_amount)}</p>
            <h4>Phương thức và giao dịch</h4>
            <p>${label("method",order.payment_method)} · ${order.payment_provider ? label("provider",order.payment_provider) : "không có cổng trực tuyến"}</p>
            ${payment ? `<p>Tham chiếu: ${escapeHtml(payment.txn_ref)} · Trạng thái: ${label("payment",payment.payment_state)} · Mã VNPAY: ${escapeHtml(payment.response_code || "—")}</p>
                <p>Mã giao dịch VNPAY: ${escapeHtml(payment.transaction_no || "—")} · Hạn thanh toán: ${escapeHtml(payment.expires_at)}</p>`
                : order.research_payment ? "<p>Thử nghiệm thẻ · Không thu tiền.</p>" : order.payment_method === "vnpay" ? "<p>Chưa có giao dịch VNPAY.</p>" : ""}
            <h4>Lịch sử thanh toán</h4><ul>${paymentEvents}</ul>
            <h4>Xác thực bổ sung</h4>
            <p>${label("verification",order.checkout_authentication_status)} · ${label("auth",order.checkout_authentication_method)}</p>
            <p>Duyệt đơn · ${label("review",order.checkout_review_status)}</p>
            ${order.research_payment ? `<p>Thanh toán mô phỏng · ${label("simulation",order.research_payment)}</p>` : ""}
            <h4>Sản phẩm</h4><ul>${items}</ul><h4>Lịch sử đơn hàng</h4><ul>${history}</ul>`);
    }

    async function showCustomerDetail(customerId) {
        const revision = ++detailRevision;
        const customer = await api(`/api/admin/customers/${customerId}`);
        if (revision !== detailRevision || document.getElementById("admin-customers-panel").hidden) return;
        const orders = (customer.orders || []).map(order =>
            `<li><button type="button" data-ha-button="view" data-order-detail="${Number(order.id)}">#${Number(order.id)}</button> · ${label("order",order.status)} · ${formatPrice(order.total_amount)}</li>`
        ).join("") || "<li>Khách hàng chưa có đơn hàng.</li>";
        document.getElementById("admin-customer-detail").innerHTML = `
            <h3>Hồ sơ khách hàng</h3>
            <form data-customer-edit="${Number(customer.id)}">
                <label>Họ tên <input name="full_name" value="${escapeHtml(customer.full_name)}" required maxlength="150"></label>
                <label>Số điện thoại <input name="phone" value="${escapeHtml(customer.phone || "")}" maxlength="20"></label>
                <label>Địa chỉ <input name="address" value="${escapeHtml(customer.address || "")}" maxlength="1000"></label>
                <button type="submit" data-ha-button="update">Lưu thông tin</button>
            </form>
            <p>Email: ${escapeHtml(customer.email)} · Ngày tạo: ${escapeHtml(customer.created_at)}</p>
            <h4>Đơn hàng (${escapeHtml(customer.order_count)})</h4><ul>${orders}</ul>`;
        decorate(document.getElementById("admin-customer-detail"));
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
        if (appView.hidden) return;
        ++detailRevision;
        ++viewRevision;
        for (const key of ["orders","fraud","audit","products","customers"]) revisions.delete(key);
        appView.querySelectorAll("tbody[aria-busy]").forEach(body => body.removeAttribute("aria-busy"));
        const labels = { dashboard: "Tổng quan", orders: "Đơn hàng", products: "Sản phẩm", customers: "Khách hàng", fraud: "Kiểm duyệt giao dịch" };
        document.querySelectorAll("[data-admin-tab]").forEach(button => {
            const active = button.dataset.adminTab === name;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", String(active));
        });
        document.querySelectorAll(".admin-panel").forEach(panel => panel.hidden = true);
        const panel = document.getElementById("admin-" + name + "-panel");
        if (panel) panel.hidden = false;
        document.getElementById("admin-page-title").textContent = labels[name] || name;
        if (name === "dashboard") {
            if (!document.getElementById("admin-stats").childElementCount) loadSummary();
            return;
        }
        notice(name);
        if (name === "orders") loadOrders();
        if (name === "products") loadProducts();
        if (name === "customers") loadCustomers();
        if (name === "fraud") loadFraudAssessments();
    }

    async function showDashboard() {
        loginForm.reset();
        loginError.textContent = "";
        pageTitle.textContent = "Tổng quan";
        loginView.hidden = true;
        appView.hidden = false;
        await Promise.all([loadSummary(), loadOrders()]);
    }

    loginForm.addEventListener("submit", async event => {
        event.preventDefault();
        if (loginButton.disabled || loginView.hidden) return;
        const login = ++sessionRevision;
        const formData = new FormData(loginForm);
        loginError.textContent = "";
        busy(loginButton, true);
        try {
            const result = await api("/api/auth/login", {
                method: "POST",
                body: JSON.stringify({ email: formData.get("email").trim(), password: formData.get("password") })
            });
            if (login !== sessionRevision) return;
            if (!result?.user || typeof result.access_token !== "string" || !result.access_token.trim()) {
                throw new Error("Phản hồi đăng nhập không hợp lệ. Vui lòng thử lại.");
            }
            if (result.user.role !== "admin") throw new Error("Tài khoản này không có quyền quản trị.");
            token = result.access_token;
            localStorage.setItem("hoangdz_token", token);
            localStorage.setItem("hoangdz_user", JSON.stringify(result.user));
            await showDashboard();
        } catch (error) {
            if (login === sessionRevision) loginError.textContent = error.message;
        } finally {
            if (login === sessionRevision) busy(loginButton, false);
        }
    });

    document.querySelectorAll("[data-admin-tab]").forEach(button =>
        button.addEventListener("click", () => showTab(button.dataset.adminTab))
    );
    document.getElementById("admin-product-form").addEventListener("submit", async event => {
        const view = viewRevision;
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        let specifications;
        try {
            specifications = JSON.parse(String(data.get("specifications") || "{}"));
        } catch {
            form.elements.namedItem("specifications").focus();
            notice("products","Thông số sản phẩm phải là JSON hợp lệ.",true);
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
            if (view !== viewRevision) return;
            resetProductForm();
            if (view === viewRevision) await loadProducts();
        } catch (error) {
            if (view === viewRevision) notice("products",error.message,true);
        }
    });
    document.getElementById("admin-product-cancel-edit").addEventListener("click", resetProductForm);
    document.getElementById("admin-products-body").addEventListener("click", async event => {
        const view = viewRevision;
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
            if (view === viewRevision) await loadProducts();
        } catch (error) {
            if (view === viewRevision) notice("products",error.message,true);
        }
    });
    const orderBody = document.getElementById("admin-orders-body");
    orderBody.addEventListener("change", event => {
        const select = event.target.closest("select[data-ha-group]");
        if (select) setSelectTone(select,select.dataset.haGroup);
    });
    let savingOrder = false;
    orderBody.addEventListener("click", async event => {
        const detail = event.target.closest("[data-order-detail]");
        const save = event.target.closest("[data-order-save]");
        if (detail) {
            try { await showOrderDetail(Number(detail.dataset.orderDetail)); }
            catch (error) { if (detail.isConnected && !detail.closest("[hidden]")) notice("orders",error.message,true); }
            return;
        }
        if (!save || savingOrder) return;
        const view = viewRevision;
        const id = Number(save.dataset.orderSave);
        const row = save.closest("tr");
        const changes = [];
        for (const [name, title, key] of [["status","Trạng thái đơn","status"],["payment","Thanh toán","payment_status"]]) {
            const select = row.querySelector(`[data-order-${name}]`);
            const {original, haGroup} = select.dataset;
            if (select.selectedIndex < 0 || original === select.value) continue;
            const from = nhanQuanTri(haGroup,original).text;
            const to = nhanQuanTri(haGroup,select.value).text;
            changes.push({name, description: `${title} · ${from} → ${to}`, body:{[key]:select.value}});
        }
        if (!changes.length) return notice("orders","Chưa có thay đổi để lưu.");
        savingOrder = true;
        let sent = false;
        try {
            // Xác nhận mọi thay đổi trước khi gửi yêu cầu đầu tiên.
            for (const change of changes) {
                if (!await confirmChange(id,change.description)) return;
            }
            if (!save.isConnected || appView.hidden) return;
            busy(save,true);
            sent = true;
            for (const change of changes) {
                await api(`/api/orders/admin/${id}/${change.name}`, {
                    method:"PATCH", body:JSON.stringify(change.body)
                });
            }
            const [loaded] = await Promise.all([view === viewRevision && loadOrders(),loadSummary()]);
            if (loaded && view === viewRevision) notice("orders","Đã cập nhật đơn #" + id + ".");
        } catch (error) {
            if (view !== viewRevision) return;
            if (sent) await loadOrders();
            if (view === viewRevision) notice("orders",error.message,true);
        } finally {
            savingOrder = false;
            busy(save,false);
            if (document.activeElement === document.body) orderBody.querySelector(`[data-order-save="${id}"]`)?.focus();
        }
    });
    document.getElementById("admin-customers-body").addEventListener("click", async event => {
        const view = viewRevision;
        const button = event.target.closest("[data-customer-detail]");
        if (!button) return;
        try {
            await showCustomerDetail(Number(button.dataset.customerDetail));
        } catch (error) {
            if (view === viewRevision) notice("customers",error.message,true);
        }
    });
    document.getElementById("admin-customer-detail").addEventListener("click", async event => {
        let view = viewRevision;
        const orderButton = event.target.closest("[data-order-detail]");
        if (!orderButton) return;
        try {
            document.querySelector('[data-admin-tab="orders"]').click();
            view = viewRevision;
            await showOrderDetail(Number(orderButton.dataset.orderDetail));
        } catch (error) {
            if (view === viewRevision) notice("orders",error.message,true);
        }
    });
    document.getElementById("admin-customer-detail").addEventListener("submit", async event => {
        const view = viewRevision;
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
            if (view !== viewRevision) return;
            await Promise.all([loadCustomers(), showCustomerDetail(Number(form.dataset.customerEdit))]);
        } catch (error) {
            if (view === viewRevision) notice("customers",error.message,true);
        }
    });
    const fraudBody = document.getElementById("admin-fraud-body");
    let reviewing = false;
    fraudBody.addEventListener("click", async event => {
        const detail = event.target.closest("[data-fraud-order]");
        const denial = event.target.closest("[data-fraud-denial]");
        const review = event.target.closest("[data-fraud-review]");
        if (reviewing || (!detail && !denial && !review)) return;
        const view = viewRevision;
        const button = detail || denial || review;
        const id = Number(detail?.dataset.fraudOrder || review?.dataset.orderId);
        try {
            if (detail || denial) {
                const revision = ++detailRevision;
                const key = detail ? id : "denials/" + encodeURIComponent(denial.dataset.fraudDenial);
                const item = await api("/api/admin/fraud-assessments/" + key);
                if (revision === detailRevision && button.isConnected && !button.closest("[hidden]")) {
                    renderFraudDetail({...assessmentList.get(id),...item});
                }
                return;
            }
            const decision = review.dataset.fraudReview;
            const verb = decision === "approved" ? "Phê duyệt" : "Từ chối";
            const reason = window.prompt(verb + " đơn #" + id + " · Nhập lý do");
            if (reason === null) return;
            reviewing = true;
            busy(review,true);
            await api(`/api/admin/fraud-assessments/${id}/review`, {
                method: "POST",
                body: JSON.stringify({ decision, reason: reason.trim() })
            });
            await Promise.all([view === viewRevision && loadFraudAssessments(), view === viewRevision && loadOrders(), loadSummary()]);
            if (view === viewRevision) notice("fraud","Đã ghi nhận quyết định cho đơn #" + id + ".");
        } catch (error) {
            if (view === viewRevision) notice("fraud",error.message,true);
        } finally {
            if (review && reviewing) {
                reviewing = false;
                busy(review,false);
                if (document.activeElement === document.body) {
                    fraudBody.querySelector(`[data-fraud-order="${id}"]`)?.focus();
                }
            }
        }
    });
    document.getElementById("admin-refresh").addEventListener("click", async event => {
        const button = event.currentTarget;
        busy(button,true);
        try { await loadOrders(); }
        finally { busy(button,false); }
    });
    function endAdminSession(message, forgetSession) {
        if (forgetSession && token && token === localStorage.getItem("hoangdz_token")) {
            localStorage.removeItem("hoangdz_token");
            localStorage.removeItem("hoangdz_user");
        }
        const detail = document.getElementById("admin-detail");
        if (detail.open) detail.close();
        busy(loginButton, false);
        loginError.textContent = message;
        token = null;
        ++detailRevision;
        ++sessionRevision;
        ++viewRevision;
        revisions.clear();
        listPages.clear();
        appView.querySelectorAll(".ha-pager").forEach(nav => nav.remove());
        productsById.clear();
        resetProductForm();
        document.getElementById("admin-login-form").reset();
        document.querySelectorAll(".ha-filters").forEach(resetFilters);
        document.querySelectorAll("#admin-detail section").forEach(el => el.replaceChildren());
        for (const area of ["dashboard","orders","fraud","products","customers"]) notice(area);
        assessmentList.clear();
        appView.querySelectorAll("tbody, #admin-customer-detail, #admin-stats").forEach(el => el.replaceChildren());
        appView.hidden = true;
        loginView.hidden = false;
        document.querySelectorAll("[data-admin-tab]").forEach(el => {
            const active = el.dataset.adminTab === "dashboard";
            el.classList.toggle("active",active);
            el.setAttribute("aria-pressed",String(active));
        });
        pageTitle.textContent = "Đăng nhập";
        document.querySelectorAll(".admin-panel").forEach(panel => panel.hidden = panel.id !== "admin-dashboard-panel");
        loginForm.elements.email.focus();
    }

    document.getElementById("admin-logout").addEventListener("click", () => endAdminSession("", true));
    window.addEventListener("storage", event => {
        if (event.storageArea === localStorage && (event.key === "hoangdz_token" || event.key === null) &&
            token !== localStorage.getItem("hoangdz_token")) {
            endAdminSession("Phiên đã thay đổi ở thẻ khác. Tải lại trang để kiểm tra tài khoản.", false);
        }
    });

    async function restoreAdminSession() {
        pageTitle.textContent = "Đăng nhập";
        if (!token) return;
        const login = sessionRevision;
        try {
            const profile = await api("/api/auth/me");
            if (login !== sessionRevision) return;
            if (profile.role !== "admin") throw new Error("Tài khoản này không có quyền quản trị.");
            await showDashboard();
        } catch (error) {
            // A customer opening /admin, or a transient network error, must not sign the shop out.
            if (login === sessionRevision) loginError.textContent = error.message;
        }
    }
    restoreAdminSession();
})();
