// Stripe Sandbox wallet. Only Stripe Elements handles the three hosted fields.
const savedCards = (() => {
    const byId = id => document.getElementById("wallet-" + id);
    const dialog = document.getElementById("card-wallet");
    const form = byId("form");
    const field = name => form.elements.namedItem(name);
    const choice = byId("checkout-select");
    const endpoint = "/api/account/cards";
    const hosted = ["number", "expiry", "cvc"];
    const titles = {visa:"Visa", mastercard:"Mastercard", amex:"American Express", jcb:"JCB"};
    const caption = card => (titles[card.brand] || card.brand.toUpperCase()) + " •••• " + card.last4;
    const walletOrigin = ["localhost","127.0.0.1"].includes(location.hostname) ||
        location.origin === "https://hoangdzstore.pages.dev";
    const available = () => walletOrigin && stripeWalletEnabled && stripeAvailable &&
        stripePublicKey?.startsWith("pk_test_") && Boolean(currentUser);
    let stripe, elements = {}, hostedState = {}, loadingTimer, busy = false, generation = 0, confirming = false;
    let draftOwner, lifecycle, pendingRequest;
    function setAvailable() { byId("open").hidden = !activeAccount(); }
    function fitViewport(event) {
        const screen = window.visualViewport;
        if (!screen || !dialog.open) return;
        const bottom = Math.max(0,innerHeight - screen.height - screen.offsetTop) + "px";
        dialog.style.setProperty("--wallet-screen",Math.max(0,screen.height - 8) + "px");
        dialog.style.setProperty("--wallet-offset",bottom);
        // At pinch zoom the visible viewport can move inside the layout viewport.
        dialog.style.top = screen.scale > 1 ? screen.offsetTop + "px" : "";
        dialog.style.bottom = screen.scale > 1 ? bottom : "";
        if (event?.type === "scroll") return;
        const focused = dialog.querySelector(".StripeElement--focus, input:focus, select:focus, button:focus");
        if (focused && focused !== byId("close")) focused.scrollIntoView({block:"nearest"});
    }

    const updates = walletOrigin && window.BroadcastChannel ? new BroadcastChannel("hdz-wallet") : null;
    const activeAccount = () => available() && accessToken && accessToken === localStorage.getItem("hoangdz_token");
    function currentView(session) {
        return session === generation && dialog.open && activeAccount() && draftOwner === currentUser.id;
    }
    const expired = card => Date.UTC(card.exp_year,card.exp_month,1) <= Date.now();
    const checkoutPanel = document.getElementById("checkout-stripe-fields");
    let choiceVersion = 0, needsSelection = false;
    function notice(message = "") {
        byId("checkout-status").textContent = message;
        byId("checkout-status").hidden = !message;
    }
    function clearChoice() {
        choiceVersion++;
        choice.replaceChildren();
        needsSelection = false;
        byId("checkout-choice").hidden = true;
        checkoutPanel.classList.remove("wallet-using-saved");
        notice();
    }
    function selected() {
        return activeAccount() && researchCard && !byId("checkout-choice").hidden &&
            choice.querySelector("input:checked:not(:disabled)")?.value;
    }
    function canContinue() {
        if (!walletOrigin || !stripeWalletEnabled || !researchCard) return true;
        if (!activeAccount()) {
            setCheckoutRiskStatus("Phiên đăng nhập đã thay đổi. Vui lòng tải lại trang.");
            return false;
        }
        if (!needsSelection) return true;
        notice("Thẻ đã chọn không còn khả dụng. Hãy chọn lại thẻ hoặc dùng thẻ mới.");
        choice.querySelector("input:not(:disabled)")?.focus();
        return false;
    }
    choice.addEventListener("change", () => {
        needsSelection = false;
        notice();
        checkoutPanel.classList.toggle("wallet-using-saved",Boolean(selected()));
        if (selected() && stripeFields) {
            for (const name of ["cardNumber","cardExpiry","cardCvc"]) stripeFields[name].clear();
            document.getElementById("stripe-cardholder-name").value = "";
        }
    });
    function cardLine(card) {
        const line = document.createElement("div");
        line.className = "wallet-line";
        const meta = document.createElement("div");
        meta.className = "wallet-meta";
        const title = document.createElement("strong");
        title.textContent = caption(card);
        const expiry = document.createElement("p");
        expiry.textContent = (expired(card) ? "Đã hết hạn " : "Hết hạn ") +
            String(card.exp_month).padStart(2,"0") + "/" + card.exp_year;
        meta.append(title,expiry);
        line.append(byId("card-icon").content.cloneNode(true),meta);
        if (card.is_default) {
            const badge = document.createElement("small");
            badge.textContent = "Mặc định";
            line.append(badge);
        }
        return line;
    }
    function renderChoices(cards) {
        const previous = selected();
        const focused = choice.contains(document.activeElement);
        if (previous && !cards.some(c => c.id === previous && !expired(c))) {
            needsSelection = true;
            notice("Thẻ đã chọn không còn khả dụng. Vui lòng chọn lại.");
        }
        if (!cards.length && !needsSelection) return clearChoice();
        const nodes = [...cards,null].map(card => {
            const label = document.createElement("label");
            label.className = "wallet-row";
            const input = document.createElement("input");
            input.type = "radio";
            input.name = "wallet_card";
            input.value = card?.id || "";
            input.disabled = Boolean(card && expired(card));
            input.checked = !needsSelection && input.value === (previous || "");
            label.append(input,card ? cardLine(card) : "Dùng thẻ mới");
            return label;
        });
        choice.replaceChildren(...nodes);
        byId("checkout-choice").hidden = false;
        checkoutPanel.classList.toggle("wallet-using-saved",needsSelection || Boolean(selected()));
        if (focused) (choice.querySelector("input:checked") || choice.querySelector("input:not(:disabled)"))?.focus();
    }
    async function loadChoices(context) {
        if (!activeAccount() || !researchCard || !context) return;
        const version = ++choiceVersion;
        const user = currentUser.id;
        const relevant = () => version === choiceVersion && stripeFields === context &&
            activeAccount() && user === currentUser.id;
        try {
            const {cards} = await customerApiRequest(endpoint,{signal:AbortSignal.timeout(15000)});
            if (relevant()) renderChoices(cards);
        } catch {
            if (!relevant()) return;
            if (selected()) renderChoices([]);
            notice("Chưa cập nhật được ví. Bạn có thể chọn nhập thẻ mới.");
        }
    }
    function changed() {
        updates?.postMessage("refresh");
    }
    function refreshWallet() {
        if (!activeAccount()) return;
        if (stripeFields) loadChoices(stripeFields);
        if (dialog.open && !byId("manager").hidden && !busy) run(() => list());
    }
    updates?.addEventListener("message", refreshWallet);
    if (walletOrigin) {
        let resumeWallet = false;
        window.addEventListener("storage", e => {
            if ((e.key === "hoangdz_token" || e.key === null) && !activeAccount()) signOut();
        });
        function resume() {
            if (!activeAccount()) {
                if (draftOwner !== undefined || !byId("checkout-choice").hidden) signOut();
                return;
            }
            if (confirming) return;
            if (dialog.open && !byId("manager").hidden && !busy) run(() => list());
            if (!dialog.open && stripeFields && !document.getElementById("research-card-dialog").open)
                loadChoices(stripeFields);
        }
        window.addEventListener("focus", resume);
        document.addEventListener("visibilitychange", () => { if (!document.hidden) resume(); });
        window.addEventListener("pagehide", () => {
            resumeWallet = dialog.open;
            if (resumeWallet) {
                confirming = false;
                close(false);
            }
            if (stripeFields) clearChoice();
        });
        window.addEventListener("pageshow", event => {
            if (!event.persisted) return;
            if (resumeWallet && activeAccount() && draftOwner === currentUser.id) openWallet();
            else resume();
            resumeWallet = false;
        });
        window.addEventListener("popstate", () => {
            if (!dialog.open || confirming) return;
            close(false);
            resume();
        });
    }

    // Copy only the billing controls, without Checkout's values, IDs, events or validation state.
    const billing = {};
    for (const [key, input] of Object.entries({
        phone:"phone", country:"country", line1:"line1", line2:"line2", state:"state", city:"city", postalCode:"postal"
    })) {
        const original = document.getElementById("checkout-billing-" + input);
        const wrapper = document.createElement("div");
        const label = document.createElement("label");
        label.textContent = original.closest("label").querySelector("span").textContent.replace("*","").trim();
        const control = original.cloneNode(true);
        control.id = label.htmlFor = "wallet-" + key;
        control.removeAttribute("aria-invalid");
        control.name = key;
        control.disabled = control.readOnly = false;
        control.value = "";
        if (key.startsWith("line")) wrapper.className = "wallet-wide";
        wrapper.append(label,control);
        byId("address").append(wrapper);
        billing[key] = control;
    }
    const errors = new Map();
    const priorInvalid = new WeakMap();
    const controlFor = name => hosted.includes(name) ? byId(name) : field(name);
    for (const name of [...hosted,"name","use_saved",...Object.keys(billing),"consent"]) {
        const target = controlFor(name);
        const error = document.createElement("span");
        error.className = "wallet-error";
        error.id = "wallet-error-" + name;
        error.hidden = true;
        (target.type === "checkbox" ? target.closest("label") : target).after(error);
        errors.set(target,error);
        if (!hosted.includes(name)) {
            target.addEventListener("blur", () => {
                if (!form.hidden && dialog.open && !busy) validateField(name);
            });
            target.addEventListener("input", () => {
                if (!error.hidden) validateField(name,true);
            });
        }
    }
    function fieldError(target,message) {
        const error = errors.get(target);
        if (!error) return;
        error.hidden = !message;
        if (error.textContent !== message) error.textContent = message;
        const hints = new Set((target.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean));
        if (message) {
            if (!priorInvalid.has(target)) priorInvalid.set(target,target.getAttribute("aria-invalid"));
            target.setAttribute("aria-invalid","true");
            hints.add(error.id);
        } else {
            if (priorInvalid.has(target)) {
                const previous = priorInvalid.get(target);
                if (target.getAttribute("aria-invalid") === "true") {
                    if (previous === null) target.removeAttribute("aria-invalid");
                    else target.setAttribute("aria-invalid",previous);
                }
                priorInvalid.delete(target);
            }
            hints.delete(error.id);
            if (byId("alert").dataset.field && !form.querySelector(".wallet-error:not([hidden])")) clearAlert();
        }
        if (hints.size) target.setAttribute("aria-describedby",[...hints].join(" "));
        else target.removeAttribute("aria-describedby");
    }
    const vietnam = () => billing.country.value === "VN";
    let regions = [], localities = [], statePicker, cityPicker, addressRevision = 0;
    const region = () => regions.find(item => item.name === clean(billing.state.value));
    function picker(input, title, rows, changed) {
        const list = document.createElement("select");
        list.id = input.id + "-list";
        list.setAttribute("aria-label",title);
        list.size = 5;
        list.tabIndex = -1;
        list.hidden = true;
        input.after(list);
        return addressPicker(input,list,rows,changed,{
            isVietnam:vietnam, onSelect:() => validateField(input.name),
            report:(target,message) => {
                // Opening the list on focus must not clear a validation error.
                if (message) fieldError(target,message);
            }
        });
    }
    async function changeProvince() {
        // Typing while the province file is in flight must not invalidate that file.
        if (!regions.length) return;
        const version = ++addressRevision;
        cityPicker.close();
        fieldError(billing.city,"");
        localities = [];
        billing.city.value = "";
        billing.city.disabled = true;
        const province = region();
        if (!province) return;
        try {
            const rows = await readAddressList("wards/" + province.code);
            if (version !== addressRevision || field("use_saved").checked || !dialog.open || !activeAccount()) return;
            localities = rows;
            billing.city.disabled = false;
            if (!errors.get(billing.state).hidden) validateField("state");
        } catch {
            if (version === addressRevision && dialog.open && !form.hidden && !byId("address").hidden)
                alertUser("Không tải được phường/xã. Hãy chọn lại tỉnh/thành phố.","state");
        }
    }
    function configureAddress() {
        if (!statePicker) {
            statePicker = picker(billing.state,"Tỉnh/Thành phố",() => regions,changeProvince);
            cityPicker = picker(billing.city,"Phường/Xã",() => localities);
        }
        addressRevision++;
        localities = [];
        billing.state.value = billing.city.value = "";
        billing.city.disabled = vietnam();
        billing.city.labels[0].textContent = vietnam() ? "Phường/Xã" : "Thành phố";
        billing.line1.labels[0].textContent = vietnam() ? "Địa chỉ cụ thể" : "Địa chỉ dòng 1";
        billing.city.autocomplete = vietnam() ? "off" : "billing address-level2";
        billing.state.autocomplete = vietnam() ? "off" : "billing address-level1";
        statePicker.configure("Chọn hoặc tìm tỉnh/thành phố");
        cityPicker.configure("Chọn hoặc tìm phường/xã");
        updateAddress();
    }
    async function loadRegions() {
        const version = ++addressRevision;
        try {
            const data = await readAddressList("vn-provinces");
            if (version !== addressRevision || !activeAccount() || !dialog.open) return;
            regions = data;
            if (region()) changeProvince();
            if (document.activeElement === billing.state) statePicker.show(billing.state.value);
        } catch {
            if (version === addressRevision && !form.hidden && !byId("address").hidden)
                alertUser("Không tải được tỉnh/thành phố. Vui lòng kiểm tra kết nối.","state");
        }
    }
    function updateAddress() {
        const useSaved = field("use_saved").checked;
        byId("address").hidden = byId("address").disabled = useSaved;
        byId("address-summary").textContent = useSaved ? clean(currentUser.address) :
            field("use_saved").disabled ? "Bạn chưa có địa chỉ giao hàng hợp lệ. Hãy nhập địa chỉ thanh toán bên dưới." : "";
        const country = billing.country.value;
        billing.state.required = checkoutStateRequired(country);
        billing.postalCode.required = Boolean(checkoutPostalRule(country)?.required);
        if (useSaved) {
            addressRevision++;
            statePicker.close();
            cityPicker.close();
            for (const input of Object.values(billing)) fieldError(input,"");
        } else if (vietnam() && dialog.open && !form.hidden) {
            if (!regions.length) loadRegions();
            else if (region() && billing.city.disabled) changeProvince();
        }
    }
    field("use_saved").addEventListener("change",() => {
        updateAddress();
        validateField("use_saved");
    });
    billing.country.addEventListener("change",() => {
        for (const key of ["state","city"]) fieldError(billing[key],"");
        configureAddress();
        for (const key of ["phone","postalCode"]) if (!errors.get(billing[key]).hidden) validateField(key);
    });
    function clearAlert() {
        byId("alert").hidden = true;
        byId("alert").textContent = "";
        delete byId("alert").dataset.field;
        delete byId("alert").dataset.sdk;
    }
    function alertUser(message, name, focus = false) {
        const box = byId("alert");
        const target = name && controlFor(name);
        const inline = target && !form.hidden && errors.has(target) && !target.matches(":disabled");
        const summary = inline ? "Vui lòng kiểm tra các ô được đánh dấu bên dưới." : message;
        if (box.textContent !== summary) box.textContent = summary;
        box.hidden = false;
        delete box.dataset.field;
        delete box.dataset.sdk;
        if (inline) {
            box.dataset.field = errors.get(target).id;
            fieldError(target,message);
            if (!focus) return;
            if (hosted.includes(name)) elements[name]?.focus();
            else target.focus();
            target.scrollIntoView({block:"center",behavior:"instant"});
        }
    }
    // Use only known field keys and storefront copy, never provider or proxy text.
    function invalidInput(name) {
        const messages = new Map([
            ["name","Vui lòng kiểm tra tên trên thẻ."], ["consent","Bạn cần đồng ý lưu thẻ để tiếp tục."],
            ["use_saved","Địa chỉ đã lưu không hợp lệ. Hãy nhập địa chỉ thanh toán riêng."],
            ["country","Vui lòng chọn quốc gia được hỗ trợ."], ["phone","Vui lòng kiểm tra số điện thoại."],
            ["line1","Vui lòng kiểm tra địa chỉ thanh toán."], ["line2","Vui lòng kiểm tra địa chỉ dòng 2."],
            ["state","Vui lòng kiểm tra tỉnh hoặc bang."], ["city","Vui lòng kiểm tra phường/xã hoặc thành phố."],
            ["postalCode","Vui lòng kiểm tra mã bưu chính."]
        ]);
        if (!messages.has(name)) return alertUser("Vui lòng kiểm tra lại thông tin đã nhập.");
        if (billing[name] && field("use_saved").checked) return;
        alertUser(messages.get(name),name,true);
    }
    function view(id) {
        for (const section of ["manager","form","pending"]) byId(section).hidden = id !== section;
        byId("title").textContent = id === "form" ? "Thêm thẻ" : "Phương thức thanh toán";
        byId("status").textContent = "";
        byId("status").closest(".wallet-content").scrollTop = 0;
    }
    function resetHosted() {
        clearTimeout(loadingTimer);
        for (const element of Object.values(elements)) element.destroy();
        for (const key of hosted) byId(key).removeAttribute("aria-busy");
        elements = {};
        hostedState = {};
        stripe = null;
        field("name").value = "";
        field("consent").checked = false;
    }
    // A click on the padding around a hosted iframe should also focus that field.
    for (const key of hosted) byId(key).addEventListener("click", () => elements[key]?.focus());
    const accountLayer = document.getElementById("customer-login-modal");
    const accountButton = document.getElementById("account-toggle");
    function tabWithin(layer, event) {
        if (event.key !== "Tab" || event.defaultPrevented) return;
        const items = [...layer.querySelectorAll("button,input,select,textarea,a[href],iframe")]
            .filter(item => item.tabIndex >= 0 && !item.matches(":disabled") && item.getClientRects().length);
        const edge = event.shiftKey ? items.at(-1) : items[0];
        if (edge && event.target === (event.shiftKey ? items[0] : items.at(-1))) {
            event.preventDefault();
            edge.focus();
        }
    }
    dialog.addEventListener("keydown",event => {
        if (!confirming && dialog.matches(":modal")) tabWithin(dialog,event);
    });
    // Activate the account layer's return path only after leaving its wallet.
    function returnFocus() {
        const opener = byId("open");
        if (!accountLayer.classList.contains("open") || !opener.getClientRects().length || !activeAccount()) {
            accountButton.focus({preventScroll:true});
            return;
        }
        opener.focus({preventScroll:true});
        const parent = new AbortController();
        const leave = () => {
            parent.abort();
            if (!dialog.open && !accountLayer.classList.contains("open"))
                accountButton.focus({preventScroll:true});
        };
        const observer = new MutationObserver(() => {
            if (!accountLayer.classList.contains("open") || opener.hidden) leave();
        });
        observer.observe(accountLayer,{attributes:true,attributeFilter:["class"]});
        observer.observe(opener,{attributes:true,attributeFilter:["hidden"]});
        parent.signal.addEventListener("abort",() => observer.disconnect(),{once:true});
        opener.addEventListener("click",leave,{once:true,signal:parent.signal});
        accountLayer.addEventListener("keydown",event => {
            if (dialog.open || event.defaultPrevented) return;
            if (event.key === "Escape") {
                event.preventDefault();
                closeCustomerAccount();
                leave();
            } else tabWithin(accountLayer,event);
        },{signal:parent.signal});
    }
    function close(restoreFocus = true) {
        if (confirming) return; // Stripe owns the challenge and its cancel control.
        generation++;
        addressRevision++;
        lifecycle?.abort();
        busy = false;
        dialog.removeAttribute("aria-busy");
        pendingRequest = null;
        statePicker?.close();
        cityPicker?.close();
        window.visualViewport?.removeEventListener("resize",fitViewport);
        window.visualViewport?.removeEventListener("scroll",fitViewport);
        resetHosted();
        byId("cards").replaceChildren();
        byId("address-summary").textContent = "";
        clearAlert();
        byId("status").textContent = "";
        dialog.close();
        if (restoreFocus) returnFocus();
    }
    function signOut() {
        confirming = false;
        if (dialog.open) close(false);
        if (draftOwner !== undefined && accountLayer.classList.contains("open") &&
            !document.getElementById("account-profile-view").hidden) closeCustomerAccount();
        draftOwner = undefined;
        addressRevision++;
        form.reset();
        byId("cards").replaceChildren();
        clearChoice();
        byId("open").hidden = true;
    }
    function requestOptions(timeout) {
        return {signal:AbortSignal.any([lifecycle.signal,AbortSignal.timeout(timeout)])};
    }
    function post(action, data = {}) {
        return customerApiRequest(endpoint + "/" + action, {
            method:"POST", body:JSON.stringify(data), ...requestOptions(45000)
        });
    }
    async function run(operation) {
        if (busy || !activeAccount() || !dialog.open) return;
        busy = true;
        const session = generation;
        if (operation !== add && operation !== submit) clearAlert();
        dialog.setAttribute("aria-busy","true");
        if (operation !== submit) byId("status").textContent = "Đang xử lý…";
        try {
            await operation();
        } catch (err) {
            if (!currentView(session)) return;
            if (err.code === "CHECK_SETUP") {
                try { return await list(false); }
                catch (refreshError) {
                    if (!currentView(session)) return;
                    err = refreshError;
                }
            }
            byId("status").textContent = "";
            if (err.code === "SETUP_BUSY") {
                pending();
                byId("status").textContent = "Có lượt thiết lập thẻ đang xử lý. Vui lòng kiểm tra lại trạng thái.";
            } else if (err.code === "CHECK_SETUP") {
                pending();
                byId("status").textContent = "Phiên thiết lập đã thay đổi. Hãy kiểm tra trạng thái mới nhất.";
            } else if (err.code === "BAD_INPUT" && err.status === 400) invalidInput(err.field);
            else if (operation === add) {
                alertUser("Không tải được biểu mẫu Stripe. Hãy kiểm tra kết nối rồi mở lại.");
                byId("alert").dataset.sdk = "true";
            } else if (err.code === "STRIPE_TEMPORARY") alertUser("Stripe Sandbox tạm gián đoạn. Vui lòng kiểm tra lại trạng thái.");
            else if (err.code === "STRIPE_CONNECTION") alertUser("Mất kết nối với Stripe Sandbox. Vui lòng kiểm tra lại trạng thái.");
            else if (err.status >= 500) alertUser("Dịch vụ ví tạm gián đoạn. Vui lòng kiểm tra lại trạng thái.");
            else if (err.status === 429) alertUser("Bạn thao tác quá nhanh. Vui lòng thử lại sau.");
            else if (err.status === 403 || err.status === 404) alertUser("Không thể truy cập phương thức thanh toán này.");
            else if (err.code === "CARD_EXPIRED") alertUser("Thẻ đã hết hạn. Vui lòng chọn thẻ khác.");
            else alertUser(err.status ? "Chưa thể thực hiện thao tác. Hãy kiểm tra lại trạng thái." :
                "Mất kết nối. Hãy kiểm tra lại trạng thái trước khi tiếp tục.");
        } finally {
            if (session === generation) {
                busy = false;
                dialog.removeAttribute("aria-busy");
            }
        }
    }
    function pending(cancellable = false) {
        resetHosted();
        view("pending");
        byId("cancel").hidden = !cancellable;
        byId("status").textContent = cancellable
            ? "Lần thiết lập trước chưa hoàn tất. Bạn có thể kiểm tra lại hoặc hủy phiên đó."
            : "Đang kiểm tra trạng thái…";
    }
    async function list(reconcile = true) {
        const session = generation;
        pending();
        const data = await customerApiRequest(endpoint,requestOptions(15000));
        if (!currentView(session)) return;
        pendingRequest = data.request_id;
        if (data.pending) {
            if (reconcile) await sync(false);
            else byId("status").textContent = "Có lượt thiết lập thẻ mới. Vui lòng kiểm tra lại trạng thái.";
            return;
        }
        view("manager");
        const cards = byId("cards");
        cards.replaceChildren();
        byId("status").textContent = data.cards.length ? "" : "Bạn chưa lưu thẻ nào.";
        byId("list-title").hidden = !data.cards.length;
        for (const card of data.cards) {
            const row = document.createElement("article");
            const actions = document.createElement("div");
            row.className = "wallet-row";
            actions.className = "wallet-actions";
            row.append(cardLine(card),actions);
            for (const action of ["default","remove"]) {
                if (action === "default" && (card.is_default || expired(card))) continue;
                const button = document.createElement("button");
                button.type = "button";
                button.textContent = action === "default" ? "Đặt làm mặc định" : "Xóa thẻ";
                button.setAttribute("aria-label",button.textContent + " " + caption(card));
                button.addEventListener("click", () => run(async () => {
                    if (!currentView(session)) return;
                    const remove = action === "remove";
                    if (confirm((remove ? "Xóa " : "Đặt làm mặc định ") + caption(card) + "?")) {
                        await post(action,{id:card.id});
                        if (!currentView(session)) return;
                        changed();
                        const latest = await list();
                        if (!latest || !currentView(session)) return;
                        if (remove && !latest.some(c => c.id === card.id)) byId("status").textContent = "Đã xóa thẻ.";
                        if (!remove && latest.some(c => c.id === card.id && c.is_default))
                            byId("status").textContent = "Đã đổi thẻ mặc định.";
                    } else byId("status").textContent = "";
                    byId("add").focus();
                }));
                actions.append(button);
            }
            cards.append(row);
        }
        if (stripeFields && researchCard) {
            choiceVersion++;
            renderChoices(data.cards);
        }
        return data.cards;
    }
    async function add() {
        const session = generation;
        const create = await Promise.race([
            loadStripeJs(),
            new Promise((_,reject) => {
                loadingTimer = setTimeout(() => reject(new Error("Stripe SDK timeout")),15000);
            })
        ]);
        if (!currentView(session)) return;
        resetHosted();
        for (const target of errors.keys()) fieldError(target,"");
        view("form");
        updateAddress();
        stripe = create(stripePublicKey);
        const group = stripe.elements({locale:"vi"});
        const types = {number:"cardNumber",expiry:"cardExpiry",cvc:"cardCvc"};
        const submitButton = form.querySelector("[type=submit]");
        submitButton.disabled = true;
        byId("status").textContent = "Đang tải các ô nhập thẻ…";
        const failed = () => {
            if (!currentView(session) || form.hidden) return;
            resetHosted();
            submitButton.disabled = true;
            byId("status").textContent = "";
            alertUser("Không tải được ô nhập thẻ của Stripe. Hãy quay lại danh sách và mở lại biểu mẫu.");
        };
        loadingTimer = setTimeout(failed,15000);
        for (const key of hosted) {
            byId(key).setAttribute("aria-busy","true");
            const options = key === "number" ? {placeholder:"Số thẻ",disableLink:true} :
                {placeholder:key === "expiry" ? "MM/YY" : "CVV"};
            const item = group.create(types[key], {...options,style:{
                base:{fontFamily:"Arial, Helvetica, sans-serif",fontSize:"16px",fontWeight:"400",lineHeight:"22px",color:"#0f1111",
                    "::placeholder":{color:"#565959"}},
                invalid:{color:"#b01c2d"}
            }});
            elements[key] = item;
            const state = hostedState[key] = {ready:false, empty:true, complete:false, focused:false, error:""};
            // Keyboard events inside the hosted iframe do not bubble to <dialog>.
            item.on("escape", () => {
                if (elements[key] === item && dialog.open) close();
            });
            item.on("change", event => {
                if (elements[key] !== item) return;
                state.empty = event.empty;
                state.complete = event.complete;
                state.error = event.error ? event.error.code || "invalid" : "";
                if (state.ready && (state.error || !errors.get(byId(key)).hidden)) validateField(key,state.focused);
                if (state.complete && !state.error && !byId("alert").dataset.field) clearAlert();
            });
            item.on("focus", () => { state.focused = true; });
            item.on("blur", () => {
                state.focused = false;
                if (elements[key] === item && state.ready && !busy && !form.hidden) validateField(key);
            });
            item.on("loaderror", () => {
                if (elements[key] === item) failed();
            });
            item.on("ready", () => {
                if (elements[key] !== item) return;
                state.ready = true;
                byId(key).removeAttribute("aria-busy");
                if (hosted.every(id => hostedState[id]?.ready)) {
                    clearTimeout(loadingTimer);
                    if (byId("alert").dataset.sdk) clearAlert();
                    byId("status").textContent = "";
                    submitButton.disabled = false;
                }
            });
            item.mount(byId(key));
        }
    }
    // Only SDK state crosses the iframe boundary. Never inspect a hosted input.
    function hostedError(key, editing) {
        const state = hostedState[key];
        if (!state?.ready) return "";
        const label = {number:"số thẻ",expiry:"ngày hết hạn",cvc:"mã bảo mật"}[key];
        if (state.empty) return "Vui lòng nhập " + label + ".";
        if (key === "expiry") {
            if (state.error === "invalid_expiry_year_past") return "Ngày hết hạn đã qua.";
            if (state.error === "invalid_expiry_month") return "Vui lòng kiểm tra lại tháng hết hạn.";
            if (state.error === "invalid_expiry_year") return "Vui lòng kiểm tra lại năm hết hạn.";
        }
        if (state.error && !state.error.startsWith("incomplete_")) return "Vui lòng kiểm tra lại " + label + ".";
        if (editing && !state.complete) return "Tiếp tục nhập " + label + ".";
        return state.complete && !state.error ? "" : "Vui lòng nhập đầy đủ " + label + ".";
    }
    function clean(value) {
        return typeof value === "string" ? value.normalize("NFC").trim().replace(/\s+/gu," ") : "";
    }
    function validSavedAddress() {
        const source = currentUser?.address || "";
        const address = clean(source);
        return address.length >= 5 && address.length <= 500 &&
            !/[\u0000-\u001F]/.test(source.replace(/[\r\n]+/g," ")) && !/(?:\d[ -]?){13,}/.test(address);
    }
    function fieldMessage(key, editing) {
        if (hosted.includes(key)) return hostedError(key,editing);
        const input = field(key);
        if (key === "consent") return input.checked ? "" : "Bạn cần đồng ý lưu thẻ để tiếp tục.";
        if (key === "use_saved") return input.checked && !validSavedAddress()
            ? "Địa chỉ đã lưu không hợp lệ. Hãy nhập địa chỉ thanh toán riêng." : "";
        if (billing[key] && field("use_saved").checked) return "";
        const value = clean(input.value);
        if (/[\u0000-\u001F]/.test(input.value) || /(?:\d[ -]?){13,}/.test(value) ||
            (input.maxLength > 0 && value.length > input.maxLength)) return "Vui lòng kiểm tra lại nội dung ô này.";
        switch (key) {
            case "name":
                if (!value) return "Vui lòng nhập tên trên thẻ.";
                if (editing && value.length === 1 && /\p{L}/u.test(value)) return "Tiếp tục nhập tên trên thẻ.";
                return value.length >= 2 && /\p{L}/u.test(value) ? "" : "Tên cần ít nhất 2 ký tự và phải có chữ cái.";
            case "country":
                return checkoutPostalRule(value) ? "" : "Vui lòng chọn quốc gia được hỗ trợ.";
            case "phone":
                if (!value) return "Vui lòng nhập số điện thoại.";
                if (editing && vietnam() && /^(?:0|\+84)\d{0,8}$/.test(value)) return "Tiếp tục nhập số điện thoại.";
                if (vietnam()) return /^(0|\+84)\d{9}$/.test(value) ? "" : "Nhập 0 hoặc +84 và 9 chữ số tiếp theo.";
                return /^\+?[0-9 ()-]{9,20}$/.test(value) && value.replace(/\D/g,"").length >= 9
                    ? "" : "Vui lòng kiểm tra số điện thoại.";
            case "line1":
                if (!value) return "Vui lòng nhập địa chỉ.";
                return value.length >= 5 ? "" : "Địa chỉ cần ít nhất 5 ký tự.";
            case "state":
                if (vietnam()) return region() ? "" : "Vui lòng chọn tỉnh/thành phố trong danh sách.";
                return checkoutStateRequired(billing.country.value) && !value ? "Vui lòng nhập tỉnh hoặc bang." : "";
            case "city":
                if (!vietnam()) return value ? "" : "Vui lòng nhập thành phố.";
                return input.disabled || localities.some(item => item.name === value)
                    ? "" : "Vui lòng chọn phường/xã thuộc tỉnh/thành phố đã chọn.";
            case "postalCode": {
                const rule = checkoutPostalRule(billing.country.value);
                if (!value && rule?.required) return "Vui lòng nhập mã bưu chính.";
                return value && rule && !rule.pattern.test(value) ? "Mã bưu chính không đúng định dạng quốc gia đã chọn." : "";
            }
            default: return "";
        }
    }
    function validateField(key, editing = false) {
        const message = fieldMessage(key,editing);
        fieldError(controlFor(key),message);
        return message;
    }
    async function sync(cancel, afterConfirmation = false) {
        const session = generation;
        const requestId = pendingRequest;
        pending();
        let result;
        try {
            result = await post(cancel ? "cancel" : "sync",{request_id:requestId});
        } catch (err) {
            if (!afterConfirmation || cancel || err.status !== 502 || !requestId ||
                !currentView(session) || pendingRequest !== requestId) throw err;
            // One reconciliation for this request only. Never re-create or re-confirm an intent.
            result = await post("sync",{request_id:requestId});
        }
        if (!currentView(session) || pendingRequest !== requestId) return;
        if (result.status === "pending") {
            pending(result.cancellable);
            if (result.authentication) byId("status").textContent =
                "Stripe đang chờ xác thực. Hãy hoàn tất ở cửa sổ đã mở hoặc hủy phiên này.";
            else if (!result.cancellable) byId("status").textContent =
                "Stripe đang xử lý. Hãy kiểm tra lại trạng thái sau ít phút.";
            return;
        }
        if (result.status === "saved") changed();
        const latest = await list(false);
        if (!currentView(session) || !latest) return;
        // A different tab may have removed the card while the sync response was in flight.
        if (result.card_id && latest.some(card => card.id === result.card_id)) {
            byId("status").textContent = result.status === "saved"
                ? "Đã lưu thẻ thử nghiệm." : "Thẻ này đã có trong danh sách.";
        }
        if (result.status === "cancelled" || result.status === "failed") {
            byId("status").textContent = "";
            const reason = result.status === "cancelled" ? "Bạn đã hủy thiết lập thẻ." :
                result.reason === "declined" ? "Stripe Sandbox đã từ chối thẻ thử nghiệm." :
                result.reason === "authentication" ? "Thẻ không được xác minh." : "Không thể thiết lập thẻ thử nghiệm.";
            alertUser(reason + " Hãy nhập lại thông tin thẻ nếu muốn thử lại.");
        } else byId("add").focus();
    }
    async function submit() {
        if (form.hidden || !hosted.every(key => hostedState[key]?.ready)) return;
        const session = generation;
        const useSaved = field("use_saved").checked;
        const applicable = [...hosted,"name","use_saved",...(!useSaved ? Object.keys(billing) : []),"consent"];
        const invalid = applicable.filter(key => validateField(key));
        if (!useSaved && vietnam() && region() && billing.city.disabled) {
            fieldError(billing.state,"Vui lòng chờ tải phường/xã hoặc chọn lại tỉnh/thành phố.");
            invalid.push("state");
        }
        if (invalid.length) {
            byId("status").textContent = "";
            const first = invalid[0];
            return alertUser(errors.get(controlFor(first)).textContent,first,true);
        }
        const data = {name:clean(field("name").value),use_saved:useSaved,
            consent:field("consent").checked,request_id:crypto.randomUUID()};
        if (!useSaved) data.address = Object.fromEntries(
            Object.entries(billing).map(([key,input]) => [key,clean(input.value)]));
        clearAlert();
        byId("status").textContent = "Đang thiết lập thẻ…";
        let setup;
        try { setup = await post("setup",data); }
        catch (err) {
            if (currentView(session) && (!err.status || err.status >= 500)) pending(false);
            throw err;
        }
        if (!currentView(session)) return;
        pendingRequest = data.request_id;
        byId("status").textContent = "Đang xác minh với Stripe Sandbox…";
        // Stripe inserts its own challenge iframe outside the dialog. Release the native modal
        // top layer during confirmation so that the bank challenge can take keyboard focus.
        dialog.close();
        dialog.show();
        confirming = true;
        let sdkSucceeded = false;
        try {
            const confirmation = await stripe.confirmCardSetup(setup.client_secret,
                {payment_method:{card:elements.number,billing_details:setup.billing}});
            sdkSucceeded = confirmation.setupIntent?.status === "succeeded";
        } catch {
            // Transport failures have an unknown outcome. Only the Worker may finalize.
        } finally {
            if (currentView(session)) {
                confirming = false;
                resetHosted();
                dialog.close();
                dialog.showModal();
            }
        }
        if (currentView(session)) await sync(false,sdkSucceeded);
    }
    dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
    byId("close").addEventListener("click",() => close());
    function openWallet() {
        if (!activeAccount() || busy || dialog.open) return;
        generation++;
        lifecycle = new AbortController();
        field("use_saved").disabled = !validSavedAddress();
        if (draftOwner !== currentUser.id) {
            form.reset();
            draftOwner = currentUser.id;
            field("use_saved").checked = !field("use_saved").disabled;
            billing.country.value = "VN";
            configureAddress();
        } else if (field("use_saved").disabled) field("use_saved").checked = false;
        view("pending");
        dialog.showModal();
        window.visualViewport?.addEventListener("resize",fitViewport);
        window.visualViewport?.addEventListener("scroll",fitViewport);
        fitViewport();
        run(() => list());
    }
    byId("open").addEventListener("click",openWallet);
    byId("add").addEventListener("click",() => run(add));
    byId("back").addEventListener("click",() => run(async () => {
        const session = generation;
        addressRevision++;
        if (await list() && currentView(session)) byId("add").focus();
    }));
    // If the setup request never reached the server, there is no intent to synchronize.
    byId("sync").addEventListener("click",() => run(() => list()));
    byId("cancel").addEventListener("click",() => run(() => sync(true)));
    form.addEventListener("submit",event => { event.preventDefault(); run(submit); });
    return {setAvailable,clearChoice,loadChoices,selected,canContinue,signOut};
})();
