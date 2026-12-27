let stripeAvailable = false;
let stripeWalletEnabled = false;
let researchCard = false;
let stripePublicKey;
let stripeGeneration = 0;
let stripeLoader = null;
let stripeFields = null;

async function loadStripeAvailability() {
    try {
        const response = await fetch(apiUrl("/api/payments/card/status"), {signal: AbortSignal.timeout(10000)});
        const config = await response.json();
        researchCard = config.research === true;
        stripeWalletEnabled = response.ok && config.wallet_enabled === true;
        stripePublicKey = config.publishable_key;
        stripeAvailable = response.ok && config.enabled === true &&
            typeof stripePublicKey === "string" && stripePublicKey.startsWith("pk_test_");
    } catch (error) {
        console.warn("Không thể kiểm tra cấu hình Stripe Sandbox.", error);
        stripeAvailable = false;
        stripeWalletEnabled = false;
    }
    document.getElementById("checkout-stripe-method").disabled = !stripeAvailable;
    savedCards.setAvailable();
    document.getElementById("checkout-stripe-availability").textContent = stripeAvailable
        ? (researchCard ? "Mô phỏng 3DS nghiên cứu · không thu tiền" : "Nhập thẻ thử nghiệm an toàn qua Stripe")
        : "Thanh toán thẻ thử nghiệm hiện chưa khả dụng";
}

function loadStripeJs() {
    if (!stripeLoader) {
        stripeLoader = new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = "https://js.stripe.com/v3/";
            function finish() {
                clearTimeout(timer);
                script.onload = script.onerror = null;
                if (typeof window.Stripe === "function") return resolve(window.Stripe);
                stripeLoader = null;
                script.remove();
                reject(new Error("Chưa tải được biểu mẫu thẻ của Stripe. Hãy kiểm tra kết nối và chọn lại thẻ."));
            }
            const timer = setTimeout(finish, 15000);
            script.onload = script.onerror = finish;
            document.head.appendChild(script);
        });
    }
    return stripeLoader;
}

function resetStripeFields() {
    savedCards.clearChoice();
    stripeGeneration++;
    const dialog = document.getElementById("research-card-dialog");
    if (dialog.open) dialog.close("cancel");
    if (stripeFields) {
        stripeFields.cardNumber.destroy();
        stripeFields.cardExpiry.destroy();
        stripeFields.cardCvc.destroy();
    }
    stripeFields = null;
    document.getElementById("stripe-cardholder-name").value = "";
    document.getElementById("checkout-stripe-fields").hidden = true;
}

function mountCardFields(stripe, amount, orderId) {
    const elements = stripe.elements({locale: "vi"});
    const style = {
        base: {
            color: "#101828",
            fontFamily: "Arial, Helvetica, sans-serif",
            fontSize: "16px",
            fontWeight: "400",
            lineHeight: "24px",
            "::placeholder": {color: "#9ca3af", fontSize: "14px", fontWeight: "400"}
        },
        invalid: {color: "#b42318"}
    };
    const cardNumber = elements.create("cardNumber", {
        style,
        placeholder: "1234 1234 1234 1234"
    });
    const cardExpiry = elements.create("cardExpiry", {
        style,
        placeholder: "MM / YY"
    });
    const cardCvc = elements.create("cardCvc", {
        style,
        placeholder: "CVV"
    });
    stripeFields = {
        orderId,
        stripe,
        elements,
        cardNumber,
        cardExpiry,
        cardCvc,
        amount,
        complete: {number: false, expiry: false, cvc: false}
    };
    document.getElementById("checkout-stripe-fields").hidden = false;
    const mounted = stripeFields;
    for (const [key, element] of Object.entries({number:cardNumber,expiry:cardExpiry,cvc:cardCvc})) {
        element.on("change", event => {
            if (stripeFields === mounted) mounted.complete[key] = event.complete;
        });
    }
    cardNumber.on("loaderror", () => setCheckoutRiskStatus("Stripe chưa tải được biểu mẫu. Vui lòng kiểm tra kết nối rồi chọn lại thanh toán thẻ."));
    cardNumber.mount("#stripe-card-number");
    cardExpiry.mount("#stripe-card-expiry");
    cardCvc.mount("#stripe-card-cvc");
    savedCards.loadChoices(stripeFields);
}

async function openStripePreview() {
    resetStripeFields();
    if (!stripeAvailable || !stripePublicKey) {
        setCheckoutRiskStatus("Môi trường thử nghiệm Stripe chưa sẵn sàng để nhập thẻ.");
        return;
    }
    const version = stripeGeneration;
    try {
        const createStripe = await loadStripeJs();
        if (version !== stripeGeneration || location.hash !== "#checkout") return;
        const pricing = getCartPricing();
        const fee = getDemoShippingMethod(document.getElementById("checkout-shipping-method").value)?.fee || 0;
        mountCardFields(createStripe(stripePublicKey), pricing.originalSubtotal - pricing.discount + Number(fee), null);
    } catch (error) {
        if (version === stripeGeneration) setCheckoutRiskStatus(error.message);
    }
}

function cardRequest(action, orderId, methodId, savedCardId) {
    return customerApiRequest("/api/payments/card/" + action, {
        method: "POST", signal: AbortSignal.timeout(20000), headers: {"X-Device-ID": checkoutDeviceId()},
        body: JSON.stringify({order_id: orderId, payment_method_id: methodId, saved_card_id:savedCardId})
    });
}

function createCardPaymentMethod() {
    if (!stripeFields) return null;
    const name = document.getElementById("stripe-cardholder-name").value.trim();
    const billingAddress = checkoutBillingAddress();
    const billingDetails = checkoutBillingDetails();
    const complete = Object.values(stripeFields.complete).every(Boolean);
    if (!name || !billingDetails.name || !billingAddress || !complete) {
        setCheckoutRiskStatus("Nhập tên chủ thẻ, địa chỉ thanh toán và hoàn tất các trường thẻ để tiếp tục.");
        return null;
    }
    return stripeFields.stripe.createPaymentMethod({
        type: "card",
        card: stripeFields.cardNumber,
        billing_details: {
            ...billingDetails,
            name,
            address: billingDetails.address
        }
    }).then(result => {
        if (result.error || !result.paymentMethod) {
            throw new Error("Vui lòng kiểm tra lại thông tin thẻ trong biểu mẫu Stripe.");
        }
        return result.paymentMethod.id;
    });
}

async function ensureCardFields(order, amount) {
    const matchingOrder = stripeFields &&
        (stripeFields.orderId === null || stripeFields.orderId === order.id);
    if (matchingOrder && stripeFields.amount === amount) {
        stripeFields.orderId = order.id;
        return true;
    }
    resetStripeFields();
    if (!stripeAvailable || !stripePublicKey) {
        setCheckoutRiskStatus("Môi trường thử nghiệm Stripe chưa sẵn sàng để nhập thẻ.");
        return false;
    }
    const version = stripeGeneration;
    const createStripe = await loadStripeJs();
    if (version !== stripeGeneration || location.hash !== "#checkout" ||
        resumedCheckoutOrder?.id !== order.id) return false;
    mountCardFields(createStripe(stripePublicKey), amount, order.id);
    setCheckoutRiskStatus("Nhập lại thông tin thẻ để tiếp tục thanh toán.");
    return false;
}

async function showCardResult(orderId, result) {
    resetStripeFields();
    if (result.status === "succeeded") {
        await continueCheckoutOrder(orderId);
    } else if (result.failed || result.status === "requires_payment_method") {
        if (resumedCheckoutOrder?.id === orderId) {
            await ensureCardFields(resumedCheckoutOrder, Number(result.amount || resumedCheckoutOrder.total_amount));
        }
        setCheckoutRiskStatus(result.authentication_failed
            ? "Thẻ không được xác minh. Vui lòng nhập lại thông tin thẻ."
            : "Thanh toán chưa hoàn tất. Vui lòng nhập lại thông tin thẻ. Giỏ hàng và địa chỉ nhận hàng vẫn được giữ.");
    } else {
        setCheckoutRiskStatus("Thanh toán đang chờ xác nhận. Nhấn tiếp tục để kiểm tra trạng thái.");
    }
}

const researchInput = document.querySelector("#research-card-dialog input[name=verification]");
const researchError = document.getElementById("research-code-error");
researchInput.addEventListener("invalid", event => {
    event.preventDefault();
    researchError.hidden = false;
    researchInput.setAttribute("aria-invalid", "true");
    researchInput.focus();
});
function clearResearchError() {
    researchError.hidden = true;
    researchInput.removeAttribute("aria-invalid");
}
researchInput.addEventListener("input", clearResearchError);

async function runResearchCard(order, paymentMethodId, pending, savedCardId, selection) {
    const active = currentCheckoutGuard();
    const api = (action, body) => customerApiRequest("/api/payments/card/" + action, {
        method: "POST", signal: AbortSignal.timeout(20000), body: JSON.stringify({order_id: order.id, ...body})
    });
    let result = pending || await api("research-start", savedCardId
        ? {saved_card_id:savedCardId,selection} : {payment_method_id:paymentMethodId});
    if (!active()) return;
    if (result.status === "research_pending") {
        clearResearchError();
        const dialog = document.getElementById("research-card-dialog");
        const form = dialog.querySelector("form");
        document.getElementById("research-card-summary").textContent = `Đơn #${result.order_id} · ${formatPrice(result.amount)}`;
        form.reset();
        dialog.returnValue = "cancel";
        const closed = new Promise(resolve => dialog.addEventListener("close", resolve, {once: true}));
        dialog.showModal();
        // Only the Worker knows the original start time of a resumed challenge.
        const expiry = setTimeout(() => dialog.close("expired"), 5 * 60 * 1000);
        await closed;
        clearTimeout(expiry);
        const code = dialog.returnValue === "verify" ? form.elements.verification.value : null;
        form.reset();
        if (!active()) return;
        if (dialog.returnValue === "expired") {
            resetStripeFields();
            await ensureCardFields(order, Number(order.total_amount));
            if (active()) setCheckoutRiskStatus("Phiên xác thực đã hết hạn. Hãy nhập lại thông tin thẻ.");
            return;
        }
        result = await api("research", {attempt_id: result.attempt_id, code});
    }
    if (!active()) return;
    resetStripeFields();
    if (location.hash !== "#checkout" || resumedCheckoutOrder?.id !== order.id) return;
    if (result.status === "research_completed") return continueCheckoutOrder(order.id);
    await ensureCardFields(order, Number(order.total_amount));
    if (!active()) return;
    setCheckoutRiskStatus(
        result.status === "research_cancelled"
            ? "Bạn đã hủy xác thực thẻ. Vui lòng nhập lại thông tin thẻ. Giỏ hàng và địa chỉ nhận hàng vẫn được giữ."
            : "Thẻ không được xác minh. Vui lòng nhập lại thông tin thẻ."
    );

}

async function advanceStripeCheckout(order) {
    const active = currentCheckoutGuard();
    try {
        if (!savedCards.canContinue()) return;
        const saved = savedCards.selected() || undefined;
        const prepared = await cardRequest("prepare", order.id, undefined, saved);
        if (!active() || (saved && saved !== savedCards.selected())) return;
        if (prepared.status === "research_pending") return await runResearchCard(order,null,prepared);
        if (prepared.status === "research_completed") return await continueCheckoutOrder(order.id);
        if (prepared.status === "requires_confirmation") {
            const finished = await cardRequest("finish", order.id);
            if (active()) await showCardResult(order.id, finished);
            return;
        }
        if (prepared.status === "requires_action") {
            const createStripe = await loadStripeJs();
            if (location.hash !== "#checkout" || resumedCheckoutOrder?.id !== order.id) return;
            const stripe = stripeFields?.stripe || createStripe(prepared.publishable_key || stripePublicKey);
            return await finishStripeAction(stripe, order.id, prepared);
        }
        if (prepared.status === "research_card_required") {
            if (saved) return await runResearchCard(order,null,null,saved,prepared.selection);
            if (!await ensureCardFields(order, Number(order.total_amount))) return;
            const paymentMethodId = await createCardPaymentMethod();
            if (!active() || !paymentMethodId) return;
            return await runResearchCard(order,paymentMethodId);
        }
        if (prepared.status !== "requires_payment_method") {
            return await showCardResult(order.id, prepared);
        }
        if (!await ensureCardFields(order, Number(prepared.amount))) return;
        const paymentMethodId = await createCardPaymentMethod();
        if (!active() || !paymentMethodId) return;
        const result = await cardRequest("confirm", order.id, paymentMethodId);
        if (!active()) return;
        if (result.status === "requires_action") return await finishStripeAction(stripeFields.stripe, order.id, result);
        await showCardResult(order.id, result);
    } catch (error) {
        if (!active()) return;
        const message = checkoutErrorText(error);
        resetStripeFields();
        await continueCheckoutOrder(order.id);
        if (!active()) return;
        if (!resumedCheckoutOrder?.checkout_denied && resumedCheckoutOrder?.checkout_review_status !== "pending" &&
            !separateCheckoutGate(resumedCheckoutOrder) &&
            resumedCheckoutOrder?.payment_method === "stripe_card") {
            await ensureCardFields(resumedCheckoutOrder, Number(resumedCheckoutOrder.total_amount));
            setCheckoutRiskStatus(message);
        }
    }
}

async function finishStripeAction(stripe, orderId, intent) {
    const active = currentCheckoutGuard();
    const action = await stripe.handleNextAction({clientSecret: intent.client_secret});
    if (!active()) return;
    const result = await cardRequest(action.error ? "check" : "finish", orderId);
    if (active()) await showCardResult(orderId, result);
}

async function handleStripeReturn() {
    const orderId = Number(new URLSearchParams(location.search).get("card_return"));
    history.replaceState(null, "", location.pathname + "#checkout");
    if (!Number.isSafeInteger(orderId) || orderId <= 0) return openCheckoutRoute();
    if (currentUser) {
        const order = await customerApiRequest("/api/orders/" + orderId);
        if (order.payment_status === "paid") return openPaidReceipt(order);
    }
    requestedCheckoutOrderId = orderId;
    await openCheckoutRoute();
    if (!currentUser || location.hash !== "#checkout") return;
    let result = await cardRequest("check", orderId);
    if (result.status === "requires_confirmation") result = await cardRequest("finish", orderId);
    await showCardResult(orderId, result);
}
