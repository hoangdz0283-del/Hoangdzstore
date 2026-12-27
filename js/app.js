
// ==========================================
// FraudGuard AI - JAVASCRIPT
// ==========================================


// ==========================================
// 1. CAU HINH API
// ==========================================

const API_BASE_URL = String(window.HOANGDZ_API_BASE_URL || "").trim().replace(/\/+$/, "");
const ANALYTICS_MODE = String(window.HOANGDZ_ANALYTICS_MODE || "disabled").trim().toLowerCase();
const PRODUCTS_DATA_URL = new URL("data/products.json", document.baseURI).toString();
const ANALYTICS_CONSENT_KEY = "hoangdz_analytics_consent";
const ANALYTICS_ID_KEY = "hoangdz_analytics_id";
const ANALYTICS_CONSENT_COOKIE = "hoangdz_analytics_consent";
const IMAGE_MANIFEST = window.HOANGDZ_IMAGE_MANIFEST || {};
const DEFAULT_IMAGE_FALLBACK = IMAGE_MANIFEST.defaultFallbackPath ||
    "assets/images/placeholders/unavailable.svg";


// ==========================================
// 2. KHAI BAO BIEN
// ==========================================

let products = [];
let checkoutSubmitting = false;
let checkoutStep = 1;
let checkoutRetryAt = 0;
let checkoutRedirecting = false;

function waitForCheckoutRetry(response) {
    const seconds = Number(response.headers.get("Retry-After"));
    if (response.status !== 429 || !Number.isFinite(seconds) || seconds <= 0) return;
    checkoutRetryAt = Date.now() + seconds * 1000;
    const button = document.querySelector('#checkout-form button[type="submit"]');
    function update() {
        const remaining = Math.ceil((checkoutRetryAt - Date.now()) / 1000);
        if (remaining > 0) {
            button.disabled = true;
            button.textContent = `Thử lại sau ${remaining} giây`;
            setTimeout(update, Math.min(1000, checkoutRetryAt - Date.now()));
        } else {
            button.disabled = checkoutSubmitting || checkoutRedirecting;
            updateDemoPaymentPanel();
        }
    }
    update();
}
window.addEventListener("pageshow", event => {
    if (event.persisted && checkoutRedirecting) {
        checkoutRedirecting = false;
        document.querySelector('#checkout-form button[type="submit"]').disabled = false;
        updateDemoPaymentPanel();
    }
});
let demoCheckoutConfig = null;
let demoCheckoutConfigPromise = null;
let vnpayPaymentConfig = { enabled: false, channels: [] };
let vnpayPaymentConfigPromise = null;
let demoShippingConfirmed = true;
let checkoutPageOpen = false;
let checkoutRouteRequest = null;
let resumedCheckoutOrder = null;
let requestedCheckoutOrderId = null;
let appReady = Promise.resolve();
let chatbotConversation = [];
const chatbotCompareProducts = new Map();

function apiUrl(path) {
    if (!API_BASE_URL) {
        throw new Error("Backend Worker chưa được cấu hình. Hãy điền URL Worker trong js/config.js.");
    }

    let apiOrigin;
    try {
        apiOrigin = new URL(API_BASE_URL);
    } catch {
        throw new Error("URL Backend Worker trong js/config.js không hợp lệ.");
    }
    const isLocalApi = ["localhost", "127.0.0.1"].includes(apiOrigin.hostname);
    if (apiOrigin.protocol !== "https:" && !(isLocalApi && apiOrigin.protocol === "http:")) {
        throw new Error("Backend Worker phải sử dụng HTTPS.");
    }
    return `${apiOrigin.origin}${path}`;
}

async function loadDemoCheckoutConfig() {
    if (!demoCheckoutConfigPromise) {
        demoCheckoutConfigPromise = (async () => {
            try {
                const response = await fetch(apiUrl("/api/demo/checkout-config"), {signal: AbortSignal.timeout(10000)});
                const result = await response.json();
                if (!response.ok) {
                    throw new Error(getApiErrorMessage(result.detail));
                }
                demoCheckoutConfig = result.enabled ? result : null;
                if (demoCheckoutConfig) initializeDemoCheckout();
            } catch (error) {
                demoCheckoutConfigPromise = null;
                console.warn("Không thể tải cấu hình checkout demo.");
            }
        })();
    }
    return demoCheckoutConfigPromise;
}

async function loadVnpayPaymentConfig() {
    if (vnpayPaymentConfigPromise) return vnpayPaymentConfigPromise;
    const radio = document.querySelector("#checkout-vnpay-choice input");
    const notice = document.getElementById("checkout-vnpay-unavailable");
    const select = document.getElementById("checkout-vnpay-channel");
    vnpayPaymentConfigPromise = (async () => {
        let channels = [];
        let message = "VNPAY Sandbox chưa khả dụng. Cửa hàng cần kiểm tra cấu hình và kết nối IPN HTTPS.";
        try {
            const response = await fetch(apiUrl("/api/payments/vnpay/status"), {signal: AbortSignal.timeout(10000)});
            if (!response.ok) throw new Error("status");
            const result = await response.json();
            if (result.enabled === true && result.environment === "sandbox" && Array.isArray(result.channels)) {
                channels = Array.from(select.options, option => option.value).filter(code => result.channels.includes(code));
            }
        } catch {
            message = "Chưa kiểm tra được kết nối VNPAY. Vui lòng thử lại sau hoặc chọn phương thức khác.";
        }
        const enabled = channels.length > 0;
        vnpayPaymentConfig = {enabled, channels};
        radio.disabled = !enabled || Boolean(resumedCheckoutOrder && resumedCheckoutOrder.payment_method !== "vnpay");
        notice.textContent = enabled ? "Chọn cách thanh toán trên cổng VNPAY" : message;
        for (const option of select.options) {
            option.hidden = option.disabled = !channels.includes(option.value);
        }
        if (!channels.includes(select.value)) select.value = channels[0] || "";
        updateDemoPaymentPanel();
    })().finally(() => { vnpayPaymentConfigPromise = null; });
    return vnpayPaymentConfigPromise;
}

function getAnalyticsId() {
    let id = localStorage.getItem(ANALYTICS_ID_KEY);
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        id = crypto.randomUUID();
        localStorage.setItem(ANALYTICS_ID_KEY, id);
    }
    return id;
}

function trackAnalytics(eventType, payload = {}) {
    if (!["production", "local"].includes(ANALYTICS_MODE) ||
        localStorage.getItem(ANALYTICS_CONSENT_KEY) !== "accepted" ||
        !API_BASE_URL) return;
    try {
        const body = {
            event_type: eventType,
            anonymous_id: getAnalyticsId(),
            consent: true,
            payload
        };
        const endpoint = apiUrl("/api/analytics/events");
        fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            keepalive: true
        }).then(response => {
            if (!response.ok) console.warn("Không lưu được sự kiện phân tích (HTTP " + response.status + ").");
        }).catch(() => {
            console.warn("Không thể kết nối dịch vụ phân tích.");
        });
    } catch {
        console.warn("Không thể chuẩn bị sự kiện phân tích.");
    }
}

function setAnalyticsConsentCookie(consent) {
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    const value = consent === "accepted" ? "granted" : "denied";
    document.cookie = `${ANALYTICS_CONSENT_COOKIE}=${value}; Path=/; Max-Age=15552000; SameSite=Lax${secure}`;
}

function initializeAnalyticsConsent() {
    const banner = document.getElementById("analytics-consent-banner");
    const consent = localStorage.getItem(ANALYTICS_CONSENT_KEY);
    if (consent === "accepted" || consent === "denied") {
        setAnalyticsConsentCookie(consent);
    } else {
        const secure = window.location.protocol === "https:" ? "; Secure" : "";
        document.cookie = `${ANALYTICS_CONSENT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
    }
    banner.hidden = consent === "accepted" || consent === "denied";
    document.body.classList.toggle("analytics-consent-open", !banner.hidden);

    document.getElementById("analytics-consent-accept").addEventListener("click", () => {
        localStorage.setItem(ANALYTICS_CONSENT_KEY, "accepted");
        setAnalyticsConsentCookie("accepted");
        banner.hidden = true;
        document.body.classList.remove("analytics-consent-open");
        trackAnalytics("page_view", { page: "home" });
    });
    document.getElementById("analytics-consent-decline").addEventListener("click", () => {
        localStorage.setItem(ANALYTICS_CONSENT_KEY, "denied");
        setAnalyticsConsentCookie("denied");
        localStorage.removeItem(ANALYTICS_ID_KEY);
        banner.hidden = true;
        document.body.classList.remove("analytics-consent-open");
    });
    document.getElementById("analytics-consent-open").addEventListener("click", () => {
        banner.hidden = false;
        document.body.classList.add("analytics-consent-open");
    });
    if (consent === "accepted") trackAnalytics("page_view", { page: "home" });
}

const productList = document.getElementById("product-list");
const searchInput = document.getElementById("search-input");
const sortSelect = document.getElementById("sort-select");
const brandFilter = document.getElementById("brand-filter");
const priceMinInput = document.getElementById("price-min");
const priceMaxInput = document.getElementById("price-max");
const stockFilter = document.getElementById("stock-filter");
const productDetailModal = document.getElementById("product-detail-modal");
const productDetailContent = document.getElementById("product-detail-content");
const SHOWCASE_BRANDS = ["Apple", "Samsung", "ASUS", "LG", "Lenovo"];
const cartCount = document.getElementById("cart-count");
const cartItems = document.getElementById("cart-items");
const cartTotal = document.getElementById("cart-total");
const cartOverlay = document.getElementById("cart-overlay");
const checkoutPage = document.getElementById("checkout-page");
const accountToggle = document.getElementById("account-toggle");
const customerPages = document.getElementById("customer-pages");
const customerOrdersSection = document.getElementById("customer-orders");
const customerOrdersList = document.getElementById("customer-orders-list");
const orderTrackingSection = document.getElementById("order-tracking");
const trackingLookupResult = document.getElementById("tracking-lookup-result");
const customerGuestAuth = document.getElementById("customer-guest-auth");
const customerOrderRouteDetail = document.getElementById("customer-order-route-content");
const customerLoginModal = document.getElementById("customer-login-modal");
const customerOrderModal = document.getElementById("customer-order-modal");
const adminOrdersSection = document.getElementById("admin-orders");
const adminLoginModal = document.getElementById("admin-login-modal");
const adminOrderModal = document.getElementById("admin-order-modal");
const adminOrdersBody = document.getElementById("admin-orders-body");
const adminProductsBody = document.getElementById("admin-products-body");
const adminCustomersBody = document.getElementById("admin-customers-body");
const adminProductCache = new Map();

let currentCategory = "all";
let searchKeyword = "";
let currentBrand = "";
let visibleProductCount = 12;
let searchDebounceTimer = null;
let cart = [];
let currentUser = null;
let accountIntent = "profile";
let pendingCheckoutAuthResolver = null;
let adminOrdersPage = 1;
const adminOrdersPageSize = 20;
let adminProductsPage = 1;
let adminProductsTotalPages = 0;
let adminCustomersPage = 1;
let adminCustomersTotalPages = 0;
let adminCurrentView = "orders";
let currentAdminOrder = null;
let customerOrdersPage = 1;
let currentCustomerOrder = null;
let customerRouteRequestId = 0;
let selectedDemoShippingMethod = "standard";
let analyticsEvents = [];
let analyticsCursor = null;
let analyticsOrdersTotal = 0;
let analyticsOrdersByPeriod = {};
let analyticsRangeStart = null;
let analyticsRangeEnd = null;
let analyticsOrdersTruncated = false;
let analyticsDataMode = "production";

let accessToken = localStorage.getItem("hoangdz_token");

function refreshStoredCart() {
    try {
        const saved = JSON.parse(localStorage.getItem("hoangdz_cart") || "[]");
        if (!Array.isArray(saved) || JSON.stringify(saved) === JSON.stringify(cart)) return false;
        cart = saved;
        return true;
    } catch {
        return false;
    }
}
refreshStoredCart();

function syncCartView() {
    if (!refreshStoredCart()) return;
    if (!resumedCheckoutOrder) offerExistingOrder(null);
    renderCart();
}
window.addEventListener("storage", event => {
    if (event.storageArea === localStorage && (event.key === "hoangdz_cart" || event.key === null)) syncCartView();
});
window.addEventListener("pageshow", event => {
    if (event.persisted) syncCartView();
});


// ==========================================
// 3. DINH DANG TIEN
// ==========================================

function formatPrice(price) {
    return new Intl.NumberFormat("vi-VN", {
        style: "currency",
        currency: "VND"
    }).format(price);
}


// ==========================================
// 4. XU LY THONG BAO LOI API
// ==========================================

function getApiErrorMessage(detail) {
    if (typeof detail === "string") {
        return detail;
    }

    if (Array.isArray(detail)) {
        return detail.map(item => {
            if (typeof item === "string") {
                return item;
            }

            if (item && typeof item === "object") {
                const field = Array.isArray(item.loc)
                    ? item.loc.filter(x => x !== "body").join(".")
                    : "";

                return field
                    ? `${field}: ${item.msg || "Dữ liệu không hợp lệ"}`
                    : item.msg || JSON.stringify(item);
            }

            return String(item);
        }).join("; ");
    }

    if (detail && typeof detail === "object") {
        return detail.message ||
            detail.msg ||
            JSON.stringify(detail);
    }

    return "Có lỗi xảy ra. Vui lòng thử lại!";
}


// ==========================================
// 5. LAY SAN PHAM TU JSON TINH
// ==========================================

function validateProductCatalog(data, { allowRemoteImages = false } = {}) {
    const specificationKeys = new Set([
        "accessory", "aspect_ratio", "audio", "battery", "battery_life", "brand", "camera",
        "case_size_and_connectivity", "charging_standard_and_power", "chip", "codec", "color",
        "connectivity", "connectivity_and_audio_features", "cover_display", "display",
        "display_size", "display_size_and_storage", "generation", "graphics", "memory",
        "memory_and_storage", "model", "model_and_generation", "noise_control",
        "operating_system", "output", "ports", "processor", "refresh_rate", "response_time",
        "storage", "sync", "water_resistance", "weight"
    ]);
    if (!Array.isArray(data)) {
        throw new Error("Dữ liệu sản phẩm không phải danh sách JSON.");
    }

    const productIds = new Set();
    for (const product of data) {
        if (!product || !Number.isSafeInteger(product.id) || product.id <= 0 ||
            typeof product.name !== "string" || !product.name.trim() ||
            typeof product.brand !== "string" ||
            typeof product.category !== "string" ||
            !Number.isSafeInteger(product.price) || product.price <= 0 ||
            !Number.isSafeInteger(product.stock) || product.stock < 0 ||
            typeof product.image !== "string" || !product.image.trim() ||
            (product.specifications !== null && product.specifications !== undefined &&
                (!product.specifications || typeof product.specifications !== "object" ||
                    Array.isArray(product.specifications)))) {
            throw new Error("Dữ liệu sản phẩm thiếu trường bắt buộc hoặc không hợp lệ.");
        }
        if (product.specifications && Object.entries(product.specifications).some(([key, value]) =>
            !specificationKeys.has(key) ||
            (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") ||
            (typeof value === "string" && value.length > 500) ||
            (typeof value === "number" && !Number.isFinite(value))
        )) {
            throw new Error(`Thông số sản phẩm không hợp lệ cho sản phẩm #${product.id}.`);
        }
        if (productIds.has(product.id)) {
            throw new Error(`Dữ liệu sản phẩm có ID bị trùng: ${product.id}.`);
        }
        productIds.add(product.id);

        const imagePath = product.image.trim().replace(/\\/g, "/");
        if (imagePath.startsWith("/") || imagePath.split("/").includes("..")) {
            throw new Error(`Đường dẫn ảnh không an toàn cho sản phẩm #${product.id}.`);
        }
        const imageUrl = new URL(imagePath, document.baseURI);
        const allowedRemoteImage = allowRemoteImages &&
            imageUrl.protocol === "https:" &&
            imageUrl.hostname === "images.unsplash.com" &&
            !imageUrl.port &&
            !imageUrl.username &&
            !imageUrl.password;
        if (imageUrl.origin === window.location.origin && !imagePath.startsWith("assets/images/")) {
            throw new Error(`Đường dẫn ảnh sản phẩm #${product.id} không nằm trong thư mục ảnh công khai.`);
        }
        if (imageUrl.origin !== window.location.origin && !allowedRemoteImage) {
            throw new Error(`Ảnh sản phẩm #${product.id} phải được lưu cùng website.`);
        }
    }

    return data;
}

function getSafeProductImage(value) {
    if (typeof value !== "string" || !value.trim()) return "";
    const path = value.trim().replace(/\\/g, "/");
    if (path.startsWith("/") || path.split("/").includes("..")) {
        return "";
    }

    try {
        const imageUrl = new URL(path, document.baseURI);
        if (imageUrl.origin === window.location.origin &&
            imageUrl.pathname.startsWith("/assets/images/") &&
            !imageUrl.search && !imageUrl.hash) return path;
        return imageUrl.protocol === "https:" &&
            imageUrl.hostname === "images.unsplash.com" &&
            !imageUrl.port &&
            !imageUrl.username &&
            !imageUrl.password
            ? imageUrl.href
            : "";
    } catch {
        return "";
    }
}

function matchesCanonicalCatalog(liveData, staticData) {
    if (liveData.length !== staticData.length) return false;

    const liveById = new Map(liveData.map(product => [product.id, product]));
    const canonicalFields = [
        "name", "brand", "category", "description", "price", "sale_price",
        "image", "badge", "specifications", "is_active"
    ];

    return staticData.every(canonical => {
        const live = liveById.get(canonical.id);
        return live && canonicalFields.every(field =>
            field === "specifications"
                ? JSON.stringify(live[field] ?? {}) === JSON.stringify(canonical[field] ?? {})
                : Object.is(live[field] ?? null, canonical[field] ?? null)
        );
    });
}

async function loadProducts() {
    try {
        productList.innerHTML = `
            <div class="catalog-state" role="status">
                <span class="loading-spinner" aria-hidden="true"></span>
                <p>Đang tải sản phẩm...</p>
            </div>
        `;
        productList.setAttribute("aria-busy", "true");

        const response = await fetch(PRODUCTS_DATA_URL, { cache: "no-cache", signal: AbortSignal.timeout(10000) });

        if (!response.ok) {
            throw new Error(`Không thể tải danh sách sản phẩm (HTTP ${response.status}).`);
        }

        const staticData = await response.json();
        validateProductCatalog(staticData);
        let data = staticData;

        if (API_BASE_URL) {
            try {
                const liveResponse = await fetch(apiUrl("/api/products"), { cache: "no-store", signal: AbortSignal.timeout(10000) });
                if (!liveResponse.ok) {
                    throw new Error(`Worker trả về HTTP ${liveResponse.status}.`);
                }
                const liveData = await liveResponse.json();
                if (!Array.isArray(liveData)) {
                    throw new Error("Worker trả về danh mục không hợp lệ.");
                }
                if (
                    liveData.length === 0 &&
                    staticData.length > 0 &&
                    ["localhost", "127.0.0.1"].includes(window.location.hostname)
                ) {
                    throw new Error("Worker local chưa có sản phẩm.");
                }
                validateProductCatalog(liveData, { allowRemoteImages: true });
                if (!matchesCanonicalCatalog(liveData, staticData)) {
                    throw new Error("Danh mục Worker không khớp catalog gốc.");
                }
                const liveById = new Map(liveData.map(product => [product.id, product]));
                data = staticData.map(product => ({
                    ...product,
                    stock: liveById.get(product.id).stock
                }));
                console.info(`Đã đồng bộ tồn kho cho ${data.length} sản phẩm từ Worker.`);
            } catch (error) {
                console.warn("Không thể đồng bộ dữ liệu trực tiếp từ Worker; đang dùng danh mục tĩnh.", error);
                data = staticData;
            }
        }

        products = data.filter(product => product && product.is_active !== false);

        refreshStoredCart();

        populateBrandFilter();
        renderBrandShowcaseCounts();
        renderProductShelves();
        renderProducts();
        renderCart();

        console.info(`Đã tải ${products.length} sản phẩm.`);

    } catch (error) {
        console.error("Lỗi tải sản phẩm:", error);

        productList.innerHTML = `
            <div class="catalog-state catalog-error" role="alert">
                <i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#warn"></use></svg></i>
                <p>Không thể tải dữ liệu sản phẩm. Hãy kiểm tra data/products.json và thử lại.</p>
                <button class="secondary-button retry-products" type="button">Thử tải lại</button>
            </div>
        `;
    } finally {
        productList.setAttribute("aria-busy", "false");
    }
}


// ==========================================
// 6. HIEN THI SAN PHAM
// ==========================================

function getProductPrice(product) {
    const price = Number(product.price);
    const salePrice = Number(product.sale_price);

    return Number.isFinite(salePrice) && salePrice > 0 && salePrice < price
        ? salePrice
        : price;
}

function hasValidSalePrice(product) {
    const price = Number(product.price);
    const salePrice = Number(product.sale_price);

    return Number.isFinite(price) &&
        Number.isFinite(salePrice) &&
        salePrice > 0 &&
        salePrice < price;
}

function getDiscountPercent(product) {
    if (!hasValidSalePrice(product)) return 0;
    return Math.round((Number(product.price) - Number(product.sale_price)) / Number(product.price) * 100);
}

function getProductStock(product) {
    const stock = Number(product.stock);
    return Number.isFinite(stock) ? Math.max(0, stock) : 0;
}

function getDisplayBadge(product) {
    if (hasValidSalePrice(product)) {
        return `Giảm ${getDiscountPercent(product)}%`;
    }

    return product.badge === "Gaming" ? "Gaming" : "";
}

function renderProductCard(product) {
    const productId = Number(product.id);
    const stock = getProductStock(product);
    const onSale = hasValidSalePrice(product);
    const badge = getDisplayBadge(product);

    return `
        <article class="product-card">
            <div class="product-image">
                ${badge ? `<span class="product-badge">${escapeHTML(badge)}</span>` : ""}
                <a href="product.html?id=${encodeURIComponent(productId)}" aria-label="Xem ${escapeHTML(product.name)}">
                    ${renderProductImage(product.id, product.name, "", product.image)}
                </a>
            </div>
            <div class="product-info">
                <span class="product-category">${escapeHTML(getCategoryName(product.category))}</span>
                <span class="product-brand">${renderBrandLabel(product.brand)}</span>
                <h3 title="${escapeHTML(product.name)}">
                    <a href="product.html?id=${encodeURIComponent(productId)}">${escapeHTML(product.name)}</a>
                </h3>
                <div class="product-price-row">
                    <strong class="product-price">${formatPrice(getProductPrice(product))}</strong>
                    ${onSale ? `
                        <del class="product-original-price">${formatPrice(Number(product.price))}</del>
                        <span class="product-discount">-${getDiscountPercent(product)}%</span>
                    ` : ""}
                </div>
                <p class="product-stock ${stock > 0 ? "" : "out-of-stock"}">
                    ${stock > 0 ? `Còn hàng · ${stock} sản phẩm` : "Tạm hết hàng"}
                </p>
                <div class="product-card-actions">
                    <a class="product-details-button" href="product.html?id=${encodeURIComponent(productId)}">
                        Chi tiết
                    </a>
                    <button class="add-cart" type="button" data-product-action="add" data-id="${productId}" ${stock > 0 ? "" : "disabled"}>
                        <i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#plus"></use></svg></i>
                        ${stock > 0 ? "Thêm vào giỏ" : "Hết hàng"}
                    </button>
                </div>
            </div>
        </article>
    `;
}

function populateBrandFilter() {
    const brands = [...new Set(products.map(product => product.brand || "Chưa xác định"))]
        .sort((left, right) => left.localeCompare(right, "vi"));
    const selectedBrand = currentBrand;

    brandFilter.innerHTML = `
        <option value="">Tất cả thương hiệu</option>
        ${brands.map(brand => `<option value="${escapeHTML(brand)}">${escapeHTML(brand)}</option>`).join("")}
    `;
    brandFilter.value = selectedBrand;
}

function renderBrandShowcaseCounts() {
    document.querySelectorAll("[data-brand-count]").forEach(element => {
        const brand = element.dataset.brandCount;
        const count = products.filter(product => product.brand === brand).length;
        element.textContent = `${count} sản phẩm`;
    });

    document.querySelectorAll(".brand-card").forEach(button => {
        const isActive = button.dataset.brand === currentBrand;
        button.classList.toggle("active", isActive);
        button.setAttribute("aria-pressed", String(isActive));
    });
}

function renderProductShelves() {
    const recommendationsSection = document.getElementById("recommendations-section");
    const newArrivalsSection = document.getElementById("new-arrivals-section");
    const promotionsSection = document.getElementById("promotions-section");

    recommendationsSection.hidden = products.length === 0;
    const recommendations = SHOWCASE_BRANDS
        .map(brand => products.find(product => product.brand === brand))
        .filter(Boolean);
    document.getElementById("recommended-products").innerHTML =
        recommendations.map(renderProductCard).join("");

    const newArrivals = [...products]
        .sort((left, right) => Number(right.id) - Number(left.id))
        .slice(0, 4);
    newArrivalsSection.hidden = newArrivals.length === 0;
    document.getElementById("new-arrivals-products").innerHTML =
        newArrivals.map(renderProductCard).join("");

    const promotions = products.filter(hasValidSalePrice);
    promotionsSection.hidden = promotions.length === 0;
    document.getElementById("promotion-products").innerHTML =
        promotions.map(renderProductCard).join("");
}

function getFilteredProducts() {
    const minPrice = priceMinInput.value === "" ? null : Number(priceMinInput.value);
    const maxPrice = priceMaxInput.value === "" ? null : Number(priceMaxInput.value);
    const invalidPriceRange = minPrice !== null &&
        maxPrice !== null &&
        minPrice > maxPrice;

    if (invalidPriceRange) {
        return { products: [], invalidPriceRange: true };
    }

    const filteredProducts = products.filter(product => {
        const name = normalizeSearch(String(product.name || ""));
        const productBrand = product.brand || "Chưa xác định";
        const price = getProductPrice(product);
        const stock = getProductStock(product);

        return (!currentBrand || productBrand === currentBrand) &&
            (currentCategory === "all" || product.category === currentCategory) &&
            (!searchKeyword || name.includes(searchKeyword)) &&
            (minPrice === null || price >= minPrice) &&
            (maxPrice === null || price <= maxPrice) &&
            (stockFilter.value !== "in-stock" || stock > 0) &&
            (stockFilter.value !== "out-of-stock" || stock === 0);
    });

    if (sortSelect.value === "low") {
        filteredProducts.sort((left, right) => getProductPrice(left) - getProductPrice(right));
    } else if (sortSelect.value === "high") {
        filteredProducts.sort((left, right) => getProductPrice(right) - getProductPrice(left));
    } else if (sortSelect.value === "name") {
        filteredProducts.sort((left, right) => left.name.localeCompare(right.name, "vi"));
    }

    return { products: filteredProducts, invalidPriceRange: false };
}

function renderProducts() {
    const { products: filteredProducts, invalidPriceRange } = getFilteredProducts();
    const visibleProducts = filteredProducts.slice(0, visibleProductCount);
    const emptyMessage = document.getElementById("empty-message");
    const emptyMessageText = emptyMessage.querySelector("p");
    const clearFiltersButton = document.getElementById("clear-filters");
    const filterIsActive = Boolean(
        currentBrand ||
        currentCategory !== "all" ||
        searchKeyword ||
        priceMinInput.value ||
        priceMaxInput.value ||
        stockFilter.value ||
        sortSelect.value !== "default"
    );

    document.getElementById("product-section-title").textContent =
        currentBrand ? `Sản phẩm ${currentBrand}` : "Tất cả sản phẩm";
    document.getElementById("brand-filter-status").hidden = !currentBrand;
    document.getElementById("brand-filter-status").textContent = currentBrand
        ? `Đang lọc thương hiệu ${currentBrand} · ${filteredProducts.length} sản phẩm phù hợp với các bộ lọc hiện tại.`
        : "";
    document.getElementById("product-results-count").textContent = invalidPriceRange
        ? "Giá tối thiểu phải nhỏ hơn hoặc bằng giá tối đa."
        : `Hiển thị ${visibleProducts.length} / ${filteredProducts.length} sản phẩm`;
    clearFiltersButton.hidden = !filterIsActive;
    emptyMessage.hidden = filteredProducts.length !== 0;
    emptyMessageText.textContent = invalidPriceRange
        ? "Khoảng giá chưa hợp lệ."
        : "Chưa tìm thấy sản phẩm phù hợp với lựa chọn này.";
    document.getElementById("load-more-products").hidden =
        invalidPriceRange || visibleProducts.length >= filteredProducts.length;

    productList.innerHTML = visibleProducts.map(renderProductCard).join("");
    renderBrandShowcaseCounts();
}

function renderFilteredProducts() {
    visibleProductCount = 12;
    renderProducts();
}


function getCategoryName(category) {
    const categories = {
        phone: "Điện thoại / Máy tính bảng",
        laptop: "Laptop",
        audio: "Âm thanh",
        accessory: "Phụ kiện"
    };

    return categories[category] || "Sản phẩm";
}


// ==========================================
// 7. TIM KIEM SAN PHAM
// ==========================================

searchInput.addEventListener("input", function () {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
        searchKeyword = normalizeSearch(this.value);
        renderFilteredProducts();
        if (searchKeyword) trackAnalytics("search");
    }, 220);
});

document.getElementById("search-toggle").addEventListener("click", () => {
    searchInput.focus();
    searchInput.scrollIntoView({ behavior: "smooth", block: "nearest" });
});


// ==========================================
// 8. LOC DANH MUC
// ==========================================

document.querySelectorAll(".category-card").forEach(button => {
    button.addEventListener("click", () => {
        document.querySelectorAll(".category-card").forEach(item => {
            item.classList.remove("active");
        });

        button.classList.add("active");
        currentCategory = button.dataset.category;

        renderFilteredProducts();
    });
});

document.querySelectorAll(".brand-card").forEach(button => {
    button.addEventListener("click", () => {
        currentBrand = button.dataset.brand;
        brandFilter.value = currentBrand;
        renderFilteredProducts();
        document.getElementById("products").scrollIntoView({ behavior: "smooth" });
    });
});

brandFilter.addEventListener("change", () => {
    currentBrand = brandFilter.value;
    renderFilteredProducts();
});

stockFilter.addEventListener("change", renderFilteredProducts);
priceMinInput.addEventListener("input", renderFilteredProducts);
priceMaxInput.addEventListener("input", renderFilteredProducts);
sortSelect.addEventListener("change", renderFilteredProducts);

function clearProductFilters() {
    clearTimeout(searchDebounceTimer);
    currentBrand = "";
    currentCategory = "all";
    searchKeyword = "";
    searchInput.value = "";
    brandFilter.value = "";
    priceMinInput.value = "";
    priceMaxInput.value = "";
    stockFilter.value = "";
    sortSelect.value = "default";
    document.querySelectorAll(".category-card").forEach(button => {
        button.classList.toggle("active", button.dataset.category === "all");
    });
    renderFilteredProducts();
}

document.getElementById("clear-filters").addEventListener("click", clearProductFilters);
document.getElementById("clear-filters-empty").addEventListener("click", clearProductFilters);
document.getElementById("load-more-products").addEventListener("click", () => {
    visibleProductCount += 12;
    renderProducts();
});

// ==========================================
// 9. SAP XEP SAN PHAM
// ==========================================




// ==========================================
// 10. LUU GIO HANG
// ==========================================

function saveCart() {
    localStorage.setItem("hoangdz_cart", JSON.stringify(cart));
}


// ==========================================
// 11. THEM SAN PHAM VAO GIO
// ==========================================

function addToCart(id) {
    refreshStoredCart();
    const product = products.find(item => item.id === id);

    if (!product) return;

    const stock = getProductStock(product);
    if (stock <= 0) {
        showToast("Sản phẩm hiện đã hết hàng.");
        return;
    }

    const existingItem = cart.find(item => item.id === id);

    if (existingItem) {
        if (existingItem.quantity >= Math.min(100, stock)) {
            showToast(`Chỉ còn ${stock} sản phẩm trong kho.`);
            return;
        }

        existingItem.quantity++;
    } else {
        cart.push({
            id: product.id,
            quantity: 1
        });
    }

    try {
        saveCart();
    } catch {
        if (existingItem) existingItem.quantity--;
        else cart.pop();
        showToast("Không lưu được giỏ hàng. Hãy kiểm tra quyền lưu trữ trên trình duyệt.");
        return;
    }
    renderCart();
    trackAnalytics("add_to_cart", { product_id: Number(product.id), quantity: 1 });
    window.showAddedToCart(product, 1, showCartRoute);
}

document.addEventListener("click", event => {
    const retryButton = event.target.closest(".retry-products");
    if (retryButton) {
        loadProducts();
        return;
    }

    const button = event.target.closest("[data-product-action]");
    if (!button) return;

    const productId = Number(button.dataset.id);
    if (button.dataset.productAction === "add") {
        window.addStoreCartItem(() => addToCart(productId));
    } else if (button.dataset.productAction === "details") {
        openProductDetails(productId);
    }
});

function openProductDetails(productId) {
    const product = products.find(item => Number(item.id) === productId);
    if (!product) return;
    trackAnalytics("product_view", { product_id: productId });

    const specifications = product.specifications &&
        typeof product.specifications === "object" &&
        !Array.isArray(product.specifications)
        ? Object.entries(product.specifications)
        : [];
    const stock = getProductStock(product);
    const onSale = hasValidSalePrice(product);

    productDetailContent.innerHTML = `
        <div class="product-detail-content">
            <div class="product-detail-image">
                ${renderProductImage(product.id, product.name, "", product.image)}
            </div>
            <div class="product-detail-copy">
                <span class="product-category">${escapeHTML(getCategoryName(product.category))}</span>
                <p class="product-brand">${renderBrandLabel(product.brand)}</p>
                <h2 id="product-detail-title">${escapeHTML(product.name)}</h2>
                <div class="product-price-row">
                    <strong class="product-price">${formatPrice(getProductPrice(product))}</strong>
                    ${onSale ? `
                        <del class="product-original-price">${formatPrice(Number(product.price))}</del>
                        <span class="product-discount">-${getDiscountPercent(product)}%</span>
                    ` : ""}
                </div>
                <p class="product-stock ${stock > 0 ? "" : "out-of-stock"}">
                    ${stock > 0 ? `Còn hàng · ${stock} sản phẩm` : "Tạm hết hàng"}
                </p>
                <p>${escapeHTML(product.description || "Thông tin sản phẩm đang được cập nhật.")}</p>
                ${specifications.length ? `
                    <h3>Thông số kỹ thuật</h3>
                    <ul class="product-spec-list">
                        ${specifications.map(([key, value]) => `
                            <li>
                                <strong>${escapeHTML(String(key).replace(/_/g, " "))}</strong>
                                <span>${escapeHTML(value)}</span>
                            </li>
                        `).join("")}
                    </ul>
                ` : ""}
                <button class="add-cart" type="button" data-product-action="add" data-id="${Number(product.id)}" ${stock > 0 ? "" : "disabled"}>
                    <i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#plus"></use></svg></i>
                    ${stock > 0 ? "Thêm vào giỏ hàng" : "Hết hàng"}
                </button>
            </div>
        </div>
    `;

    productDetailModal.classList.add("open");
    productDetailModal.setAttribute("aria-hidden", "false");
}

function closeProductDetails() {
    productDetailModal.classList.remove("open");
    productDetailModal.setAttribute("aria-hidden", "true");
}

document.getElementById("product-detail-close").addEventListener("click", closeProductDetails);
productDetailModal.addEventListener("click", event => {
    if (event.target === productDetailModal) {
        closeProductDetails();
    }
});

document.addEventListener("keydown", event => {
    if (event.key === "Escape" && productDetailModal.classList.contains("open")) {
        closeProductDetails();
    }
});


// ==========================================
// 12. HIEN THI GIO HANG
// ==========================================

function renderCart() {
    cartItems.innerHTML = "";

    let total = 0;
    let totalQuantity = 0;

    cart.forEach(item => {
        const product = products.find(p => p.id === item.id);

        if (!product) return;

        const unitPrice = getProductPrice(product);
        total += unitPrice * item.quantity;
        totalQuantity += item.quantity;

        const element = document.createElement("div");
        element.className = "cart-item";

        element.innerHTML = `
            <a class="cart-item-product-link" href="product.html?id=${encodeURIComponent(product.id)}">
                ${renderProductImage(product.id, product.name, "", product.image)}
            </a>

            <div class="cart-item-info">
                <h4><a href="product.html?id=${encodeURIComponent(product.id)}">${escapeHTML(product.name)}</a></h4>
                <p>
                    ${formatPrice(unitPrice)}
                    ${hasValidSalePrice(product) ? `<del class="cart-original-price">${formatPrice(Number(product.price))}</del>` : ""}
                </p>

                <div class="cart-quantity">
                    <button type="button" data-action="decrease" data-id="${product.id}" aria-label="${item.quantity === 1 ? "Xóa khỏi giỏ" : "Giảm số lượng"} ${escapeHTML(product.name)}">-</button>
                    <span>${item.quantity}</span>
                    <button type="button" data-action="increase" data-id="${product.id}" aria-label="Tăng số lượng ${escapeHTML(product.name)}" ${item.quantity >= Math.min(100, getProductStock(product)) ? "disabled" : ""}>+</button>
                </div>
            </div>

            <button
                type="button"
                class="remove-item"
                data-action="remove"
                data-id="${product.id}"
                aria-label="Xóa ${escapeHTML(product.name)} khỏi giỏ"
            >
                <svg class="cart-symbol" viewBox="0 0 24 24" focusable="false" aria-hidden="true"><path d="M3 6h18M8 6V3h8v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>
            </button>
        `;

        cartItems.appendChild(element);
    });

    if (totalQuantity === 0) {
        cartItems.innerHTML = `
            <p style="text-align:center;color:#667085;padding:30px 0">
                Giỏ hàng của bạn đang trống.
            </p>
        `;
    }

    cartTotal.textContent = formatPrice(total);
    cartCount.textContent = totalQuantity;
    document.getElementById("cart-toggle").setAttribute("aria-label", "Giỏ hàng, " + totalQuantity + " sản phẩm");
    document.getElementById("cart-summary-count").textContent = totalQuantity
        ? cartItems.childElementCount + " loại · " + totalQuantity + " sản phẩm" : "";

    if (demoCheckoutConfig) updateDemoShippingQuote();
}


// ==========================================
// 13. TANG GIAM VA XOA SAN PHAM
// ==========================================

cartItems.addEventListener("click", function (event) {
    const button = event.target.closest("[data-action]");

    if (!button) return;

    const id = Number(button.dataset.id);
    const action = button.dataset.action;
    window.updateStoreCart(() => changeCartQuantity(id, action));
});

function changeCartQuantity(id, action) {
    refreshStoredCart();
    const item = cart.find(product => product.id === id);

    if (!item) return;

    if (action === "increase") {
        const product = products.find(entry => entry.id === id);
        const stock = product ? getProductStock(product) : 0;
        if (item.quantity >= Math.min(100, stock)) {
            showToast(`Chỉ còn ${stock} sản phẩm trong kho.`);
            return;
        }

        item.quantity++;
    }

    if (action === "decrease") {
        item.quantity--;

        if (item.quantity <= 0) {
            cart = cart.filter(product => product.id !== id);
        }
    }

    if (action === "remove") {
        cart = cart.filter(product => product.id !== id);
    }

    try {
        saveCart();
    } catch {
        refreshStoredCart();
        showToast("Chưa lưu được thay đổi. Hãy kiểm tra quyền lưu trữ của trình duyệt.");
    }
    renderCart();
    // Khi dựng lại hàng, giữ phím Tab bên trong giỏ và ở đúng sản phẩm.
    const next = cartItems.querySelector(`button[data-id="${id}"][data-action="${action}"]:enabled`)
        || cartItems.querySelector(`button[data-id="${id}"]:enabled`)
        || cartItems.querySelector("button:enabled");
    if (next) next.focus({preventScroll:true});
    else focusCart();
}


// ==========================================
// 14. DONG MO GIO HANG
// ==========================================

function routeUrl(route) {
    return `${window.location.pathname}${window.location.search}#${route}`;
}

function focusCart() {
    document.getElementById("cart-close").focus({preventScroll:true});
}

function showCartRoute() {
    if (window.location.hash === "#cart") {
        cartOverlay.classList.add("open");
        focusCart();
        return;
    }
    window.location.hash = "cart";
}

function closeCartRoute() {
    cartOverlay.classList.remove("open");
    document.getElementById("cart-toggle").focus({preventScroll:true});
    if (window.location.hash === "#cart") {
        window.history.replaceState(null, "", routeUrl("home"));
    }
}

function hideCheckoutPage() {
    if (!checkoutPageOpen) return;
    resetStripeFields();
    checkoutPageOpen = false;
    checkoutPage.hidden = true;
    document.body.classList.remove("checkout-route");
    setCheckoutStep(1);
}

function checkoutRecipientStorageKey() {
    return currentUser ? `hoangdz_checkout_recipient:${currentUser.id}` : "";
}

function checkoutBillingFields() {
    return {
        name: document.getElementById("checkout-billing-name"),
        phone: document.getElementById("checkout-billing-phone"),
        line1: document.getElementById("checkout-billing-line1"),
        line2: document.getElementById("checkout-billing-line2"),
        city: document.getElementById("checkout-billing-city"),
        state: document.getElementById("checkout-billing-state"),
        postalCode: document.getElementById("checkout-billing-postal"),
        country: document.getElementById("checkout-billing-country")
    };
}

function checkoutBillingValues() {
    return Object.fromEntries(Object.entries(checkoutBillingFields()).map(([key, field]) =>
        [key, field.value.trim()]
    ));
}

function setCheckoutBillingValues(values) {
    for (const [key, field] of Object.entries(checkoutBillingFields())) {
        const value = values?.[key];
        if (typeof value === "string") field.value = value;
    }
}

function parseCheckoutBillingAddress(value) {
    const labels = {
        "Full name": "name",
        "Phone number": "phone",
        "Address Line 1": "line1",
        "Address Line 2": "line2",
        City: "city",
        "State / Province": "state",
        "ZIP / Postal Code": "postalCode",
        Country: "country"
    };
    const values = {};
    for (const line of String(value || "").split(/\r?\n/)) {
        const separator = line.indexOf(":");
        if (separator < 0) continue;
        const key = labels[line.slice(0, separator)];
        if (key) values[key] = line.slice(separator + 1).trim();
    }
    return values.line1 ? values : {line1: String(value || "")};
}

const shippingFieldIds = {email:"email", line1:"address", line2:"shipping-line2", city:"shipping-city",
    state:"shipping-state", postalCode:"shipping-postalCode", country:"shipping-country"};

function shippingField(key) {
    return document.getElementById("checkout-" + shippingFieldIds[key]);
}

function shippingDetails() {
    const details = Object.fromEntries(Object.keys(shippingFieldIds).map(key => [key, shippingField(key).value.trim()]));
    if (details.country === "VN") {
        details.provinceCode = selectedProvince()?.code || "";
        details.wardCode = selectedWard()?.code || "";
    }
    return details;
}

function shippingAddressText(fields) {
    return [fields.line1, fields.line2, fields.city, fields.state, fields.postalCode, fields.country].filter(Boolean).join(", ");
}

const provinceInput = shippingField("state");
const provinceList = document.getElementById("shipping-provinces");
const shippingPhone = document.getElementById("checkout-phone");
let provinces = [];
let provinceLoad;

function vietnamShipping() {
    return shippingField("country").value === "VN";
}

function normalizeSearch(value) {
    return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/g, "d").trim().replace(/\s+/g, " ");
}

function normalizeProvince(value) {
    return normalizeSearch(value).replace(/\./g, "");
}

// Chỉ cập nhật lỗi do Checkout quản lý, giữ nguyên mô tả trợ năng khác của ô.
function shippingError(field, message) {
    const container = field.closest(".checkout-customer-field, .checkout-billing-field");
    if (!container) return;
    let error = container.querySelector("small[role=alert], small.checkout-field-error");
    if (!error) {
        if (!message) return;
        error = document.createElement("small");
        error.id = field.id + "-error";
        error.setAttribute("role","alert");
        container.append(error);
    }
    error.classList.add("checkout-field-error");
    const ids = new Set((field.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean));
    ids.add(error.id);
    field.setAttribute("aria-describedby", [...ids].join(" "));
    field.setAttribute("aria-invalid", String(Boolean(message)));
    error.hidden = !message;
    if (error.textContent !== message) error.textContent = message;
}

const recipientLimits = new Map([
    ["customer", ["họ và tên", 2, 150]],
    ["phone", ["số điện thoại", 9, 20]],
    ["address", ["địa chỉ giao hàng", 5, 1000]]
]);

function checkoutFieldMessage(field) {
    if (field.disabled || field.readOnly) return "";
    if (field.validity.customError) return field.validationMessage;
    const value = field.value.trim();
    if (field === shippingPhone && vietnamShipping() && !validVietnamShippingPhone()) {
        return "Nhập 10 chữ số bắt đầu bằng 0 hoặc +84 và 9 chữ số.";
    }
    const rule = recipientLimits.get(field.name);
    if (rule && (value.length < rule[1] || value.length > rule[2])) {
        return `Vui lòng nhập ${rule[0]} từ ${rule[1]} đến ${rule[2]} ký tự.`;
    }
    if (field === provinceInput && vietnamShipping() && !selectedProvince()) {
        return "Vui lòng chọn tỉnh/thành phố trong danh sách.";
    }
    if (field === wardInput && vietnamShipping() && selectedProvince() && !selectedWard()) {
        return "Vui lòng chọn phường/xã thuộc tỉnh/thành phố.";
    }
    if (field.required && !value) {
        const label = field.closest(".checkout-customer-field, .checkout-billing-field")
            .querySelector("span, label").textContent.replace(/\*/g,"").trim().toLowerCase();
        return "Vui lòng " + (field.tagName === "SELECT" ? "chọn " : "nhập ") + label + ".";
    }
    if (field === document.getElementById("checkout-billing-postal") && value) {
        const rule = checkoutPostalRule(document.getElementById("checkout-billing-country").value);
        if (rule && !rule.pattern.test(value)) return "Vui lòng nhập mã bưu chính hợp lệ theo quốc gia đã chọn.";
    }
    if (field.type === "email" && field.validity.typeMismatch) return "Vui lòng nhập địa chỉ email hợp lệ.";
    if (!field.validity.valid) return "Vui lòng kiểm tra lại thông tin ở ô này.";
    return "";
}

const addressFields = "#checkout-form :is(.checkout-customer-field, .checkout-billing-field) :is(input, select:not([size]))";
function clearAddressErrors(container) {
    container.querySelectorAll(addressFields).forEach(field => {
        field.setCustomValidity("");
        shippingError(field,"");
    });
}

function focusAddressError(field) {
    if (!field) return;
    if (field.closest("#checkout-recipient-step") && checkoutStep !== 1) setCheckoutStep(1);
    field.focus({preventScroll:true});
    provincePicker.close();
    wardPicker.close();
    field.scrollIntoView({block:"center",behavior:"instant"});
}

// Giữ kiểm tra gốc của form khi gửi bằng Enter, kể cả ở bước thanh toán.
let firstInvalidAddress = null;
document.getElementById("checkout-form").addEventListener("invalid", event => {
    const field = event.target;
    if (!field.matches(addressFields)) return;
    event.preventDefault();
    shippingError(field,checkoutFieldMessage(field));
    if (firstInvalidAddress) return;
    firstInvalidAddress = field;
    setTimeout(() => {
        if (firstInvalidAddress.getAttribute("aria-invalid") === "true") focusAddressError(firstInvalidAddress);
        firstInvalidAddress = null;
    });
}, true);


const wardInput = shippingField("city");
let wards = [];
let loadedProvince = "";
let addressVersion = 0;
const selectedProvince = () => provinces.find(p => p.name === provinceInput.value);
const selectedWard = () => loadedProvince && selectedProvince()?.code === loadedProvince
    ? wards.find(w => w.name === wardInput.value) : null;

async function readAddressList(path) {
    const response = await fetch("data/" + path + ".json", {signal: AbortSignal.timeout(10000)});
    if (!response.ok) throw new Error("Address list unavailable");
    const data = await response.json();
    const code = path === "vn-provinces" ? /^\d{2}$/ : /^\d{5}$/;
    if (!Array.isArray(data) || !data.length ||
        !data.every(row => typeof row?.code === "string" && code.test(row.code) && typeof row.name === "string" && row.name.trim())) {
        throw new Error("Invalid address list");
    }
    return data;
}

function addressPicker(input, list, rows, changed, {
    isVietnam = vietnamShipping, report = shippingError, onSelect = saveCheckoutRecipient
} = {}) {
    function close() {
        list.hidden = true;
        input.removeAttribute("aria-activedescendant");
        if (isVietnam()) input.setAttribute("aria-expanded","false");
    }
    function highlight(index) {
        list.selectedIndex = index;
        const option = list.options[index];
        if (option) {
            input.setAttribute("aria-activedescendant",option.id);
            option.scrollIntoView({block:"nearest"});
        }
    }
    function show(filter = "", editing = false) {
        if (!isVietnam() || input.disabled || !rows().length) return;
        const query = normalizeProvince(filter);
        const matches = rows().filter(row => normalizeProvince(row.name).includes(query));
        close();
        list.replaceChildren(...matches.map(row => {
            const option = new Option(row.name,row.name);
            option.id = list.id + "-" + row.code;
            return option;
        }));
        if (!matches.length) report(input,"Không tìm thấy kết quả.");
        else if (editing || input.getAttribute("aria-invalid") !== "true" || isVietnam() && rows().some(row => row.name === input.value)) {
            report(input,"");
        }
        if (!matches.length) return;
        list.hidden = false;
        input.setAttribute("aria-expanded","true");
        highlight(Math.max(0,matches.findIndex(row => row.name === input.value)));
    }
    function choose() {
        if (list.hidden || !list.value) return;
        input.value = list.value;
        input.focus({preventScroll:true});
        close();
        report(input,"");
        changed?.();
        onSelect();
    }
    input.addEventListener("focus", () => show());
    input.addEventListener("click", () => show());
    input.addEventListener("input", () => {
        if (!isVietnam()) return;
        changed?.();
        show(input.value, true);
    });
    input.addEventListener("blur", e => { if (e.relatedTarget !== list) close(); });
    list.addEventListener("mousedown", e => e.preventDefault());
    list.addEventListener("click", e => {
        if (e.target instanceof HTMLOptionElement) list.value = e.target.value;
        choose();
    });
    list.addEventListener("change", choose);
    list.addEventListener("blur", close);
    input.addEventListener("keydown", e => {
        if (!isVietnam() || e.isComposing) return;
        if (e.key === "Escape") {
            if (!list.hidden) e.preventDefault();
            return close();
        }
        if (e.key === "Enter" && !list.hidden) {
            e.preventDefault();
            choose();
        } else if (["ArrowDown","ArrowUp"].includes(e.key)) {
            e.preventDefault();
            if (list.hidden) return show();
            highlight(Math.max(0,Math.min(list.length-1,list.selectedIndex + (e.key === "ArrowDown" ? 1 : -1))));
        }
    });
    function configure(placeholder) {
        close();
        report(input,"");
        input.placeholder = isVietnam() ? placeholder : "";
        const attributes = {role:"combobox","aria-controls":list.id,"aria-autocomplete":"list","aria-expanded":"false"};
        for (const [key,value] of Object.entries(attributes)) {
            if (isVietnam()) input.setAttribute(key,value);
            else input.removeAttribute(key);
        }
    }
    return {close, show, configure};
}

const provincePicker = addressPicker(provinceInput,provinceList,() => provinces,() => {
    if (provinces.length && (!loadedProvince || loadedProvince !== selectedProvince()?.code)) loadWards();
});
const wardPicker = addressPicker(wardInput,document.getElementById("shipping-wards"),() => wards);

async function loadWards(restore = false) {
    const version = ++addressVersion;
    const province = selectedProvince();
    loadedProvince = "";
    wards = [];
    wardPicker.close();
    shippingError(wardInput,"");
    wardInput.disabled = true;
    if (!restore) wardInput.value = "";
    if (!province) return;
    try {
        const data = await readAddressList("wards/" + province.code);
        if (version !== addressVersion) return;
        wards = data;
        loadedProvince = province.code;
        if (!selectedWard()) wardInput.value = "";
        wardInput.disabled = false;
    } catch {
        if (version === addressVersion) shippingError(wardInput,"Không tải được danh sách. Vui lòng chọn lại tỉnh/thành phố.");
    }
}

async function configureProvinceField(reset = false) {
    const version = ++addressVersion;
    const vn = vietnamShipping();
    loadedProvince = "";
    wards = [];
    if (reset) provinceInput.value = wardInput.value = "";
    wardInput.disabled = vn || Boolean(resumedCheckoutOrder);
    provincePicker.configure("Chọn hoặc tìm tỉnh/thành phố");
    wardPicker.configure("Chọn hoặc tìm phường/xã");
    shippingError(shippingPhone, "");
    document.getElementById("shipping-locality-label").firstChild.nodeValue = vn ? "Phường/Xã " : "Thành phố ";
    document.getElementById("shipping-line1-label").firstChild.nodeValue = vn ? "Địa chỉ cụ thể " : "Địa chỉ dòng 1 ";
    wardInput.autocomplete = vn ? "off" : "shipping address-level2";
    if (!vn || resumedCheckoutOrder) return;
    try {
        provinceLoad ||= readAddressList("vn-provinces");
        provinces = await provinceLoad;
        if (version !== addressVersion) return;
        if (document.activeElement === provinceInput) provincePicker.show(provinceInput.value);
        await loadWards(true);
    } catch {
        provinceLoad = null;
        if (version === addressVersion) shippingError(provinceInput,"Không tải được danh sách tỉnh/thành phố. Vui lòng tải lại trang.");
    }
}

function validVietnamShippingPhone() {
    return /^(?:0|\+84)[0-9]{9}$/.test(shippingPhone.value.trim());
}

function validateVietnamShipping() {
    if (!vietnamShipping() || resumedCheckoutOrder) return true;
    const province = selectedProvince();
    const ward = selectedWard();
    const phoneValid = validVietnamShippingPhone();
    if (!phoneValid) shippingPhone.focus();
    else if (!province) provinceInput.focus();
    else if (!ward) wardInput.focus();
    provincePicker.close();
    wardPicker.close();
    shippingError(provinceInput, province ? "" : "Vui lòng chọn tỉnh/thành phố trong danh sách.");
    shippingError(wardInput, !province || ward ? "" : "Vui lòng chọn phường/xã thuộc tỉnh/thành phố.");
    shippingError(shippingPhone, phoneValid ? "" : "Nhập 10 chữ số bắt đầu bằng 0 hoặc +84 và 9 chữ số.");
    return Boolean(province && ward && phoneValid);
}

function updateShippingRequirements() {
    const country = shippingField("country").value;
    const postal = shippingField("postalCode");
    postal.required = Boolean(checkoutPostalRule(country)?.required);
    shippingField("state").required = checkoutStateRequired(country);
    for (const input of [postal, shippingField("state")]) {
        input.closest(".checkout-customer-field").querySelector(".shipping-required").textContent = input.required ? "*" : "";
    }
    const rule = checkoutPostalRule(country);
    postal.setCustomValidity(rule && postal.value && !rule.pattern.test(postal.value.trim()) ? "Mã bưu chính chưa hợp lệ." : "");
}

function saveCheckoutRecipient() {
    const key = checkoutRecipientStorageKey();
    if (!key) return;
    const form = document.getElementById("checkout-form");
    const values = {
        customer: form.elements.namedItem("customer").value,
        phone: form.elements.namedItem("phone").value,
        address: form.elements.namedItem("address").value,
        billing_address: checkoutBillingAddress(),
        shipping_details: shippingDetails(),
        billing_fields: checkoutBillingValues(),
        shipping_method: selectedDemoShippingMethod,
        billing_same_as_shipping: document.getElementById("checkout-billing-same-as-shipping").checked
    };
    try {
        sessionStorage.setItem(key, JSON.stringify(values));
    } catch (error) {
        console.warn("Không thể lưu thông tin giao hàng cho phiên Checkout:", error);
    }
}

function restoreCheckoutRecipient(order = null) {
    const form = document.getElementById("checkout-form");
    let values = order ? {
        customer: order.recipient_name,
        phone: order.recipient_phone,
        address: order.shipping_details?.line1 || order.shipping_address,
        shipping_details: order.shipping_details,
        billing_address: order.billing_address || order.shipping_address,
        billing_same_as_shipping: !order.billing_address ||
            order.billing_address.trim() === order.shipping_address.trim()
    } : null;
    if (!values) {
        const key = checkoutRecipientStorageKey();
        try {
            const stored = key ? sessionStorage.getItem(key) : null;
            values = stored ? JSON.parse(stored) : null;
        } catch (error) {
            console.warn("Không thể khôi phục thông tin giao hàng từ phiên Checkout:", error);
        }
    }
    if (demoCheckoutConfig) {
        const saved = getDemoShippingMethod(order?.shipping_method || values?.shipping_method);
        selectedDemoShippingMethod = saved?.id || "standard";
        document.getElementById("checkout-shipping-method").value = selectedDemoShippingMethod;
        demoShippingConfirmed = true;
        document.getElementById("checkout-shipping-update").textContent = "Cập nhật phương thức giao hàng";
        updateDemoShippingQuote();
    }
    // Restore only the active account's draft, never the last form left in the DOM.
    for (const field of Object.values(checkoutBillingFields())) field.value = "";
    document.getElementById("checkout-billing-same-as-shipping").checked = true;
    if (!values || typeof values !== "object") return;
    for (const name of ["customer", "phone", "address"]) {
        const field = form.elements.namedItem(name);
        const value = values[name];
        if (field && typeof value === "string" && value.trim()) field.value = value;
    }
    if (values.shipping_details) {
        for (const key of Object.keys(shippingFieldIds)) shippingField(key).value = values.shipping_details[key] || (key === "country" && !order ? "VN" : "");
    }
    updateShippingRequirements();
    if (values.billing_fields && typeof values.billing_fields === "object") {
        setCheckoutBillingValues(values.billing_fields);
    } else if (typeof values.billing_address === "string" &&
        values.billing_same_as_shipping === false) {
        setCheckoutBillingValues(parseCheckoutBillingAddress(values.billing_address));
    }
    if (typeof values.billing_same_as_shipping === "boolean") {
        document.getElementById("checkout-billing-same-as-shipping").checked = values.billing_same_as_shipping;
    }
    updateCheckoutBillingFields();
}

function checkoutBillingAddress() {
    const sameAsShipping = document.getElementById("checkout-billing-same-as-shipping").checked;
    const shippingAddress = shippingAddressText(shippingDetails());
    const hiddenAddress = document.getElementById("checkout-billing-address");
    if (sameAsShipping) {
        hiddenAddress.value = shippingAddress;
        return shippingAddress;
    }

    const fields = checkoutBillingValues();
    const address = [
        ["Full name", fields.name],
        ["Phone number", fields.phone],
        ["Address Line 1", fields.line1],
        ["Address Line 2", fields.line2],
        ["City", fields.city],
        ["State / Province", fields.state],
        ["ZIP / Postal Code", fields.postalCode],
        ["Country", fields.country]
    ].filter(([, value]) => value)
        .map(([label, value]) => `${label}: ${value}`)
        .join("\n");
    hiddenAddress.value = address;
    return address;
}

function checkoutBillingDetails() {
    const sameAsShipping = document.getElementById("checkout-billing-same-as-shipping").checked;
    const fields = sameAsShipping ? shippingDetails() : checkoutBillingValues();
    const address = {line1: fields.line1};
    if (fields.line2) address.line2 = fields.line2;
    if (fields.city) address.city = fields.city;
    if (fields.state) address.state = fields.state;
    if (fields.postalCode) address.postal_code = fields.postalCode;
    if (fields.country) address.country = fields.country;
    return {
        email: shippingField("email").value.trim() || undefined,
        name: fields.name || document.getElementById("checkout-customer").value.trim(),
        phone: fields.phone || document.getElementById("checkout-phone").value.trim(),
        address
    };
}

function checkoutPostalRule(country) {
    const rules = {
        AU: {required: true, pattern: /^\d{4}$/},
        CA: {required: true, pattern: /^[A-Z]\d[A-Z][ -]?\d[A-Z]\d$/i},
        CN: {required: true, pattern: /^\d{6}$/},
        DE: {required: true, pattern: /^\d{5}$/},
        FR: {required: true, pattern: /^\d{5}$/},
        HK: {required: false, pattern: /^.{0,20}$/},
        GB: {required: true, pattern: /^(GIR 0AA|(?:[A-Z]{1,2}\d[A-Z\d]?) ?\d[A-Z]{2})$/i},
        ID: {required: true, pattern: /^\d{5}$/},
        IN: {required: true, pattern: /^\d{6}$/},
        IT: {required: true, pattern: /^\d{5}$/},
        JP: {required: true, pattern: /^\d{3}-?\d{4}$/},
        KR: {required: true, pattern: /^\d{5}$/},
        MY: {required: true, pattern: /^\d{5}$/},
        NL: {required: true, pattern: /^\d{4}\s?[A-Z]{2}$/i},
        NZ: {required: true, pattern: /^\d{4}$/},
        PH: {required: true, pattern: /^\d{4}$/},
        SG: {required: true, pattern: /^\d{6}$/},
        TH: {required: true, pattern: /^\d{5}$/},
        US: {required: true, pattern: /^\d{5}(?:-\d{4})?$/},
        VN: {required: true, pattern: /^\d{5,6}$/}
    };
    return rules[country] || null;
}

function checkoutStateRequired(country) {
    return ["AU", "CA", "CN", "ID", "IN", "JP", "KR", "MY", "TH", "US", "VN"].includes(country);
}

function validateCheckoutBilling() {
    const sameAsShipping = document.getElementById("checkout-billing-same-as-shipping").checked;
    const shippingAddress = document.getElementById("checkout-address");
    const address = shippingAddress.value.trim();
    if (sameAsShipping) {
        shippingAddress.setCustomValidity("");
        if (address.length >= 5 && address.length <= 1000) return true;
        shippingAddress.setCustomValidity("Vui lòng nhập địa chỉ giao hàng hợp lệ trước khi dùng làm địa chỉ thanh toán.");
        shippingAddress.reportValidity();
        shippingAddress.focus();
        return false;
    }

    const fields = checkoutBillingFields();
    const country = fields.country.value;
    const postalRule = checkoutPostalRule(country);
    const requiredMessages = {
        name: "Vui lòng nhập họ và tên.",
        phone: "Vui lòng nhập số điện thoại.",
        line1: "Vui lòng nhập địa chỉ dòng 1.",
        city: "Vui lòng nhập thành phố.",
        state: "Vui lòng nhập tỉnh hoặc thành phố.",
        country: "Vui lòng chọn quốc gia."
    };
    fields.state.required = checkoutStateRequired(country);
    fields.postalCode.required = Boolean(postalRule?.required);
    for (const [key, field] of Object.entries(fields)) {
        field.setCustomValidity("");
        if (field.required && !field.value.trim() && requiredMessages[key]) {
            field.setCustomValidity(requiredMessages[key]);
        }
    }
    if (postalRule && fields.postalCode.value &&
        !postalRule.pattern.test(fields.postalCode.value.trim())) {
        fields.postalCode.setCustomValidity("Vui lòng nhập mã bưu chính hợp lệ theo quốc gia đã chọn.");
    } else if (fields.postalCode.required && !fields.postalCode.value.trim()) {
        fields.postalCode.setCustomValidity("Vui lòng nhập mã bưu chính theo quốc gia đã chọn.");
    }

    for (const field of Object.values(fields)) shippingError(field,checkoutFieldMessage(field));
    const firstInvalid = Object.values(fields).find(field => !field.validity.valid);
    if (firstInvalid) {
        focusAddressError(firstInvalid);
        return false;
    }
    if (checkoutBillingAddress().length > 1000) {
        fields.line1.setCustomValidity("Địa chỉ thanh toán không được dài quá 1.000 ký tự.");
        fields.line1.reportValidity();
        fields.line1.focus();
        return false;
    }
    return true;
}

function updateCheckoutBillingFields() {
    const section = document.getElementById("checkout-billing-section");
    const sameAsShipping = document.getElementById("checkout-billing-same-as-shipping");
    const fields = checkoutBillingFields();
    const isCardPayment = document.getElementById("checkout-stripe-method").checked;
    const isResumingOrder = Boolean(resumedCheckoutOrder);

    section.hidden = !isCardPayment;
    section.querySelector(".checkout-billing-fields").hidden = sameAsShipping.checked;
    sameAsShipping.disabled = isResumingOrder;
    for (const field of Object.values(fields)) {
        field.readOnly = isResumingOrder;
        field.required = isCardPayment && checkoutStep === 2 &&
            !sameAsShipping.checked && ["name", "phone", "line1", "city", "country"]
                .some(key => fields[key] === field);
        field.disabled = !isCardPayment || sameAsShipping.checked || isResumingOrder;
    }
    fields.state.required = isCardPayment && checkoutStep === 2 &&
        !sameAsShipping.checked && checkoutStateRequired(fields.country.value);
    const postalRule = checkoutPostalRule(fields.country.value);
    fields.postalCode.required = isCardPayment && checkoutStep === 2 &&
        !sameAsShipping.checked && Boolean(postalRule?.required);
    document.getElementById("checkout-billing-city-required").hidden =
        !fields.city.required;
    document.getElementById("checkout-billing-country-required").hidden =
        !fields.country.required;
    document.getElementById("checkout-billing-state-required").hidden =
        !fields.state.required;
    document.getElementById("checkout-billing-postal-required").hidden =
        !fields.postalCode.required;
    fields.postalCode.setCustomValidity("");
    if (sameAsShipping.checked || !isCardPayment) clearAddressErrors(section);
    else for (const field of Object.values(fields)) {
        if (field.getAttribute("aria-invalid") === "true") {
            field.setCustomValidity("");
            shippingError(field,checkoutFieldMessage(field));
        }
    }
    checkoutBillingAddress();
}

function setCheckoutStep(step) {
    checkoutStep = step;
    for (const input of document.querySelectorAll("#checkout-recipient-step input,#checkout-recipient-step select")) {
        input.disabled = Boolean(resumedCheckoutOrder) || (input === wardInput && vietnamShipping() && !loadedProvince);
    }
    document.getElementById("checkout-recipient-step").hidden = step !== 1;
    document.getElementById("checkout-payment-step").hidden = step !== 2;
    document.getElementById("checkout-title").textContent = resumedCheckoutOrder
        ? `Đơn hàng #${resumedCheckoutOrder.id}`
        : step === 1 ? "Thông tin người nhận" : "Phương thức thanh toán";
    document.getElementById("checkout-back").hidden = step !== 2 || Boolean(resumedCheckoutOrder);
    if (step === 2) renderCheckoutOrderSummary();
    if (checkoutPageOpen) {
        document.getElementById("checkout-title").scrollIntoView({
            behavior: "smooth",
            block: "start"
        });
    }
}

function continueToCheckout() {
    const recipientError = document.getElementById("checkout-recipient-error");
    updateShippingRequirements();
    let firstInvalid = null;
    let count = 0;
    for (const field of document.getElementById("checkout-recipient-step").querySelectorAll(addressFields)) {
        if (field === wardInput && vietnamShipping() && !selectedProvince()) continue;
        if (recipientLimits.has(field.name)) field.setCustomValidity("");
        const message = field === wardInput && vietnamShipping() && !loadedProvince
            ? "Chưa tải được phường/xã. Vui lòng chọn lại tỉnh/thành phố." : checkoutFieldMessage(field);
        shippingError(field,message);
        if (!message) continue;
        firstInvalid ||= field.disabled ? provinceInput : field;
        count++;
    }
    recipientError.hidden = !count;
    if (count) {
        recipientError.textContent = `Còn ${count} mục cần kiểm tra trước khi tiếp tục.`;
        focusAddressError(firstInvalid);
        return false;
    }
    if (cart.length === 0 && !resumedCheckoutOrder) {
        showToast("Giỏ hàng đang trống!");
        return false;
    }
    saveCheckoutRecipient();
    setCheckoutStep(2);
    updateCheckoutBillingFields();
    return true;
}

function clearCheckoutRecipient() {
    const key = checkoutRecipientStorageKey();
    if (!key) return;
    try {
        sessionStorage.removeItem(key);
    } catch (error) {
        console.warn("Không thể xóa thông tin giao hàng khỏi phiên Checkout:", error);
    }
}

function separateCheckoutGate(order) {
    return order?.checkout_authentication_status === "required" && order.checkout_authentication_method !== "research_3ds";
}

function setCheckoutRiskStatus(message) {
    const status = document.getElementById("checkout-risk-status");
    document.getElementById("checkout-change-payment").hidden = !(
        resumedCheckoutOrder && !resumedCheckoutOrder.checkout_denied &&
        resumedCheckoutOrder.status === "pending" && resumedCheckoutOrder.payment_status === "unpaid" &&
        (!resumedCheckoutOrder.vnpay_transaction || resumedCheckoutOrder.vnpay_transaction.status === "FAILED" || Date.parse(resumedCheckoutOrder.vnpay_transaction.expires_at) <= Date.now())
    );
    const reviewing = resumedCheckoutOrder?.checkout_review_status === "pending";
    const verifying = !reviewing && separateCheckoutGate(resumedCheckoutOrder) && !resumedCheckoutOrder.checkout_denied;
    document.getElementById("checkout-payment-step").classList.toggle("checkout-awaiting-security", Boolean(reviewing || verifying));
    document.getElementById("checkout-security-step").hidden = !message;
    document.getElementById("checkout-security-heading").textContent = reviewing ? "Chờ cửa hàng xét duyệt" : verifying ? "Xác thực bảo mật" : "Trạng thái đơn hàng";
    document.getElementById("checkout-review-refresh").hidden = !reviewing;
    document.querySelector('#checkout-form button[type="submit"]').hidden = Boolean(reviewing || verifying || resumedCheckoutOrder?.checkout_denied);

    if ((reviewing || verifying || resumedCheckoutOrder?.checkout_denied) && stripeFields) resetStripeFields();
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
}

function checkoutPaymentStateMessage(order) {
    const state = order.vnpay_transaction?.payment_state;
    if (state === "PAYMENT_AUTH_FAILED") {
        return "Thẻ không được xác minh. Vui lòng kiểm tra lại thông tin hoặc sử dụng phương thức thanh toán khác. Sản phẩm của bạn vẫn được giữ trong giỏ hàng.";
    }
    if (state === "PAYMENT_CANCELLED" || order.vnpay_transaction?.failure_category === "customer_cancelled") {
        return "Bạn đã hủy thanh toán. Giỏ hàng và thông tin giao hàng vẫn được giữ.";
    }
    if (state === "PAYMENT_FAILED") {
        return "Giao dịch chưa hoàn tất. Hãy thử lại hoặc sử dụng phương thức thanh toán khác; giỏ hàng và thông tin giao hàng vẫn được giữ.";
    }
    if (state === "PAYMENT_PROCESSING") {
        return "VNPAY đang xử lý giao dịch. Không tạo lượt thanh toán mới; trạng thái sẽ được kiểm tra lại.";
    }
    if (order.vnpay_transaction?.status === "PENDING") {
        return "Thanh toán đang chờ VNPAY xác nhận. Không tạo lượt thanh toán mới.";
    }
    return "";
}

function receiptAvailable(order) {
    if (order?.payment_method === "cod") {
        return order.checkout_gate === "ready" && order.status !== "cancelled" && !order.checkout_denied &&
            order.checkout_review_status !== "pending" && order.checkout_authentication_status !== "required";
    }
    return order?.payment_status === "paid" || order?.research_payment === "completed";
}

function renderPaidReceipt(order) {
    if (!receiptAvailable(order)) return;
    if (currentUser && window.HOANGDZCheckoutIdempotency.getOrderId(currentUser.id) === Number(order.id)) {
        removePurchasedItemsFromCart(order.items);
        window.HOANGDZCheckoutIdempotency.clear(currentUser.id);
        clearCheckoutRecipient();
    }
    const items = Array.isArray(order.items) ? order.items : [];
    const paymentStatus = order.research_payment === "completed"
        ? "Thanh toán mô phỏng thành công · Không thu tiền"
        : order.payment_method === "cod" && order.payment_status !== "paid" ? "Đã nhận đơn · Thanh toán khi nhận hàng" : "Thanh toán đã được xác nhận";
    const receipt = document.getElementById("order-receipt-content");
    const estimate = getDemoShippingMethod(order.shipping_method)?.estimate;
    receipt.innerHTML = `<div class="receipt-heading">
            <span class="receipt-success-icon" aria-hidden="true"><i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#check"></use></svg></i></span>
            <div>
                <p class="receipt-eyebrow">${escapeHTML(order.recipient_name || currentUser?.full_name || "Khách hàng")}, đơn hàng của bạn đã được ghi nhận.</p>
                <h1>${order.payment_method === "cod" ? "Đặt hàng thành công" : "Cảm ơn bạn đã đặt hàng!"}</h1>
                <p class="receipt-number">${escapeHTML(formatPrice(order.total_amount))} · Đơn hàng #${Number(order.id)}</p>
            </div>
        </div>
        <div class="receipt-grid">
            <section class="receipt-items-section" aria-labelledby="receipt-items-heading">
                <h2 id="receipt-items-heading">Sản phẩm đã đặt</h2>
                <ul>${items.map(item => `<li><div class="receipt-thumbnail">${renderProductImage(item.product_id,item.product_name,"customer-order-image",item.product_image)}</div><span>${escapeHTML(item.product_name)} × ${Number(item.quantity)}</span>
                    <strong>${escapeHTML(formatPrice(item.subtotal ?? item.unit_price * item.quantity))}</strong></li>`).join("")}</ul>
            </section>
            <aside class="receipt-details">
                <section>
                    <h2>Thông tin giao hàng</h2>
                    ${estimate ? `<p>Thời gian dự kiến: ${escapeHTML(estimate)}</p>` : ""}
                    <p>${escapeHTML(order.recipient_name || "Chưa cung cấp")}</p>
                    <p>${escapeHTML(order.recipient_phone || "")}</p>
                    ${(order.shipping_details?.email || currentUser?.email) ? `<p>${escapeHTML(order.shipping_details?.email || currentUser.email)}</p>` : ""}
                    <p>${escapeHTML(order.shipping_address || "Chưa cung cấp")}</p>
                </section>
                <section>
                    <h2>Trạng thái thanh toán</h2>
                    <p class="receipt-payment-status">${escapeHTML(paymentStatus)}</p>
                </section>
                <p class="receipt-total"><span>Tổng thanh toán</span><strong>${escapeHTML(formatPrice(order.total_amount))}</strong></p>
            </aside>
        </div><button id="receipt-order-detail" type="button" class="secondary-button">Xem chi tiết đơn hàng</button>`;
    document.getElementById("receipt-order-detail").onclick = () => openCustomerOrder(order.id);
}

function openPaidReceipt(order) {
    if (!receiptAvailable(order)) return;
    resumedCheckoutOrder = null;
    history.replaceState(null, "", location.pathname + "#order-confirmation/" + Number(order.id));
    handleApplicationRoute(order);
    window.scrollTo({top: 0, behavior: "instant"});
}

// A reply belongs to one visit, even if the customer leaves and returns to the same hash.
function currentCheckoutGuard() {
    const routeId = customerRouteRequestId;
    const session = accessToken;
    return () => location.hash === "#checkout" && routeId === customerRouteRequestId && session === accessToken;
}

function checkoutErrorText(error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
        return "Chưa nhận được phản hồi kịp thời. Hãy kiểm tra lịch sử đơn hàng trước khi thử lại.";
    }
    if (error instanceof SyntaxError) {
        return "Phản hồi của cửa hàng không hợp lệ. Hãy kiểm tra lịch sử đơn hàng trước khi thử lại.";
    }
    if (error instanceof TypeError || !navigator.onLine) {
        return "Không thể kết nối để xác nhận đơn. Giỏ hàng vẫn được giữ. Hãy kiểm tra kết nối và lịch sử đơn hàng.";
    }
    if (error.status >= 500) return "Dịch vụ đang gián đoạn. Hãy kiểm tra lịch sử đơn hàng trước khi thử lại.";
    if (error.status === 403) return "Giao dịch không được phép tiếp tục. Giỏ hàng của bạn vẫn được giữ.";
    if (error.status === 404) return "Không tìm thấy đơn hàng hoặc sản phẩm. Hãy kiểm tra lại giỏ hàng.";
    if (error.status === 429) return "Bạn đang thao tác quá nhanh. Vui lòng đợi trước khi thử lại.";
    return error.message || "Không thể tiếp tục thanh toán. Giỏ hàng và thông tin giao hàng vẫn được giữ.";
}

async function continueCheckoutOrder(orderId, { startPayment = false } = {}) {
    const active = currentCheckoutGuard();
    const order = await customerApiRequest(`/api/orders/${orderId}`, {signal: AbortSignal.timeout(20000)});
    if (!active()) return;
    if (receiptAvailable(order)) return openPaidReceipt(order);
    resumedCheckoutOrder = order;
    offerExistingOrder(null);
    showCheckoutForm();
    for (const radio of document.querySelectorAll('input[name="payment_method"]')) {
        radio.checked = radio.value === order.payment_method;
        radio.disabled = !radio.checked || (radio.value === "vnpay" && !vnpayPaymentConfig.enabled);
    }
    updateDemoPaymentPanel();
    renderCheckoutOrderSummary();
    if (order.checkout_denied) {
        setCheckoutRiskStatus("Giao dịch không thể tiếp tục theo chính sách bảo mật.");
        return;
    }
    if (order.checkout_review_status === "pending") {
        setCheckoutRiskStatus("Đơn hàng đang chờ quản trị viên xét duyệt. Giỏ hàng và thông tin giao hàng vẫn được giữ.");
        return;
    }
    if (separateCheckoutGate(order)) {
        setCheckoutRiskStatus("Đơn cần được kiểm tra trước khi tiếp tục thanh toán.");
        return;
    }
    if (order.status === "cancelled") {
        setCheckoutRiskStatus("Đơn hàng đã hủy.");
        return;
    }
    if (order.payment_method === "stripe_card") {
        if (startPayment) await advanceStripeCheckout(order);
        else setCheckoutRiskStatus("Tiếp tục để kiểm tra hoặc thanh toán đơn bằng thẻ.");
        return;
    }
    if (order.payment_method !== "vnpay") {
        if (order.payment_method === "cod") {
            removePurchasedItemsFromCart(order.items);
            window.HOANGDZCheckoutIdempotency.clear(currentUser.id);
            clearCheckoutRecipient();
        }
        resumedCheckoutOrder = null;
        window.location.hash = "orders";
        await openCustomerOrder(orderId, { orderPlaced: true });
        return;
    }
    if (!order.vnpay_retryable) {
        setCheckoutRiskStatus(checkoutPaymentStateMessage(order) || "Thanh toán chưa thể tiếp tục. Đơn hàng vẫn được giữ trên trang thanh toán.");
        return;
    }
    const paymentMessage = checkoutPaymentStateMessage(order);
    if (paymentMessage && !startPayment) {
        setCheckoutRiskStatus(paymentMessage);
        return;
    }
    if (!startPayment) {
        setCheckoutRiskStatus("");
        return;
    }
    setCheckoutRiskStatus("");
    if (order.vnpay_transaction?.status === "FAILED" ||
        (order.vnpay_transaction?.status === "PENDING" && Date.parse(order.vnpay_transaction.expires_at) <= Date.now())) {
        window.HOANGDZCheckoutIdempotency.clearPaymentKey(currentUser.id, orderId);
    }
    try {
        await requestVnpayPayment(orderId);
    } catch (error) {
        try {
            if (!active()) return;
            const refreshedOrder = await customerApiRequest(`/api/orders/${orderId}`, {signal: AbortSignal.timeout(20000)});
            if (!active()) return;
            resumedCheckoutOrder = refreshedOrder;
            if (refreshedOrder.checkout_denied) {
                setCheckoutRiskStatus("Giao dịch không thể tiếp tục theo chính sách bảo mật.");
                return;
            }
            if (refreshedOrder.checkout_review_status === "pending") {
                setCheckoutRiskStatus("Đơn hàng đang chờ quản trị viên xét duyệt. Giỏ hàng và thông tin giao hàng vẫn được giữ.");
                return;
            }
            if (separateCheckoutGate(refreshedOrder)) {
                setCheckoutRiskStatus("Đơn cần được kiểm tra trước khi tiếp tục thanh toán.");
                return;
            }
        } catch (refreshError) {
            console.error("Không thể cập nhật trạng thái Checkout:", refreshError);
        }
        if (active()) setCheckoutRiskStatus(checkoutErrorText(error));
    }
}

function checkoutBasket() {
    return JSON.stringify(cart.map(item => ({product_id:Number(item.id), quantity:Number(item.quantity)})));
}

function offerExistingOrder(orderId) {
    const offer = document.getElementById("checkout-resume-offer");
    offer.hidden = !orderId;
    document.getElementById("checkout-resume-existing").dataset.orderId = orderId || "";
    document.getElementById("checkout-resume-message").textContent = orderId
        ? `Giỏ hàng này đã có đơn #${orderId} chưa thanh toán. Bạn có thể tiếp tục đơn hoặc hủy để đặt lại.`
        : "";
}
document.getElementById("checkout-resume-existing").addEventListener("click", async event => {
    const button = event.currentTarget;
    requestedCheckoutOrderId = Number(button.dataset.orderId);
    button.disabled = true;
    try { await enterCheckoutRoute(); }
    catch (error) { showToast(error.message); }
    finally { button.disabled = false; }
});

function checkoutDeviceId() {
    const key = "hoangdz_checkout_device";
    let id = localStorage.getItem(key);
    if (!id) {
        id = crypto.randomUUID();
        localStorage.setItem(key, id);
    }
    return id;
}

async function enterCheckoutRoute() {
    if (window.location.hash !== "#checkout") return;
    syncCartView();
    if (cart.length === 0 && !accessToken && !requestedCheckoutOrderId) {
        showToast("Giỏ hàng đang trống!");
        window.history.replaceState(null, "", routeUrl("cart"));
        handleApplicationRoute();
        return;
    }
    const loggedIn = await loginBeforeCheckout();
    if (!loggedIn) {
        if (window.location.hash === "#checkout") {
            window.history.replaceState(null, "", routeUrl("cart"));
            handleApplicationRoute();
        }
        return;
    }
    if (window.location.hash !== "#checkout") return;

    const active = currentCheckoutGuard();
    await Promise.all([loadDemoCheckoutConfig(), loadVnpayPaymentConfig()]);
    if (!active()) return;

    resetStripeFields();
    resumedCheckoutOrder = null;
    const resumeOrderId = requestedCheckoutOrderId;
    requestedCheckoutOrderId = null;
    let offeredId = null;
    if (resumeOrderId) {
        const order = await customerApiRequest(`/api/orders/${resumeOrderId}`, {signal: AbortSignal.timeout(20000)});
        if (!active()) return;
        if (receiptAvailable(order)) return openPaidReceipt(order);
        if (order.payment_status === "unpaid" && order.status === "pending") {
            resumedCheckoutOrder = order;
            window.HOANGDZCheckoutIdempotency.setOrderId(currentUser.id, order.id);
        } else {
            await openCustomerOrder(order.id);
        }
    } else if (cart.length) {
        try {
            const basket = checkoutBasket();
            const pending = await customerApiRequest("/api/orders/checkout/pending?items=" + encodeURIComponent(basket), {signal: AbortSignal.timeout(10000)});
            if (basket === checkoutBasket()) offeredId = pending.order_id;
        } catch (error) {
            console.warn("Không thể kiểm tra đơn chưa thanh toán.", error);
        }
    }
    if (!active()) return;
    offerExistingOrder(offeredId);
    if (cart.length === 0 && !resumedCheckoutOrder && !offeredId) {
        showToast("Giỏ hàng đang trống!");
        window.history.replaceState(null, "", routeUrl("cart"));
        handleApplicationRoute();
        return;
    }

    const checkoutForm = document.getElementById("checkout-form");
    checkoutForm.hidden = !resumedCheckoutOrder && !cart.length;
    if (currentUser) {
        const nameField = checkoutForm.elements.namedItem("customer");
        const phoneField = checkoutForm.elements.namedItem("phone");
        const addressField = checkoutForm.elements.namedItem("address");
        nameField.value = currentUser.full_name || "";
        phoneField.value = currentUser.phone || "";
        addressField.value = currentUser.address || "";
    }
    document.getElementById("checkout-email").value = currentUser?.email || "";
    for (const key of ["line2","city","state","postalCode","country"]) shippingField(key).value = "";
    if (!resumedCheckoutOrder) shippingField("country").value = "VN";
    clearAddressErrors(checkoutForm);
    document.getElementById("checkout-recipient-error").hidden = true;
    restoreCheckoutRecipient(resumedCheckoutOrder);
    configureProvinceField();
    updateShippingRequirements();

    updateDemoPaymentPanel();
    showCheckoutForm();
    if (resumedCheckoutOrder) {
        document.querySelectorAll('input[name="payment_method"]').forEach(radio => {
            radio.checked = radio.value === resumedCheckoutOrder.payment_method;
        });
        document.querySelector('#checkout-form button[type="submit"]').textContent = "TIẾP TỤC THANH TOÁN";
        document.querySelectorAll('input[name="payment_method"]').forEach(radio => {
            radio.disabled = radio.value !== resumedCheckoutOrder.payment_method || (radio.value === "vnpay" && !vnpayPaymentConfig.enabled);
        });
        setCheckoutRiskStatus(
            resumedCheckoutOrder.checkout_denied
                ? "Giao dịch không thể tiếp tục theo chính sách bảo mật."
                : resumedCheckoutOrder.checkout_review_status === "pending"
                    ? "Đơn hàng đang chờ quản trị viên xét duyệt. Giỏ hàng và thông tin giao hàng vẫn được giữ."
                    : separateCheckoutGate(resumedCheckoutOrder)
                        ? "Đơn cần được kiểm tra trước khi tiếp tục thanh toán."
                        : checkoutPaymentStateMessage(resumedCheckoutOrder)
        );
    } else {
        document.querySelector('#checkout-form button[type="submit"]').textContent = "XÁC NHẬN ĐẶT HÀNG";
        document.querySelectorAll('input[name="payment_method"]').forEach(radio => {
            radio.disabled = (radio.value === "stripe_card" && !stripeAvailable) || (radio.value === "vnpay" && !vnpayPaymentConfig.enabled);
        });
        if (!document.querySelector('input[name="payment_method"]:checked:not(:disabled)')) document.getElementById("checkout-payment-cod").checked = true;
        setCheckoutRiskStatus("");
        if (document.getElementById("checkout-stripe-method").checked) openStripePreview();
    }
    updateDemoPaymentPanel();
    renderCheckoutOrderSummary();
    checkoutPage.hidden = false;
    document.body.classList.add("checkout-route");
    checkoutPageOpen = true;
}

function openCheckoutRoute() {
    if (checkoutPageOpen) return Promise.resolve();
    if (checkoutRouteRequest) return checkoutRouteRequest;

    const request = appReady
        .then(enterCheckoutRoute)
        .catch(error => {
            console.error("Không thể mở trang thanh toán:", error);
            showToast("Không thể mở trang thanh toán. Giỏ hàng vẫn được giữ nguyên.");
            if (window.location.hash === "#checkout") {
                window.history.replaceState(null, "", routeUrl("cart"));
                handleApplicationRoute();
            }
        })
        .finally(() => {
            if (checkoutRouteRequest === request) checkoutRouteRequest = null;
            if (window.location.hash === "#checkout" && !checkoutPageOpen) {
                handleApplicationRoute();
            }
        });
    checkoutRouteRequest = request;
    return request;
}

function handleApplicationRoute(verifiedOrder) {
    const route = window.location.hash.slice(1);
    const receiptId = /^order-confirmation\/([1-9]\d*)$/.exec(route)?.[1];
    const trackingOrderId = /^tracking\/([1-9]\d*)$/.exec(route)?.[1];
    const detailOrderId = /^order-details\/([1-9]\d*)$/.exec(route)?.[1];
    const customerRoute = route === "history" || route === "tracking" ||
        Boolean(trackingOrderId || detailOrderId);

    customerRouteRequestId++;
    document.body.classList.toggle("customer-page-route", customerRoute);
    customerPages.hidden = !customerRoute;
    customerOrdersSection.hidden = true;
    orderTrackingSection.hidden = true;
    document.getElementById("customer-order-route-detail").hidden = true;

    if (customerRoute) {
        hideCheckoutPage();
        cartOverlay.classList.remove("open");
        customerOrderModal.classList.remove("open");
        window.scrollTo({top: 0, behavior: "instant"});
        const requestId = customerRouteRequestId;
        void renderCustomerRoute(route, requestId);
        return;
    }

    document.getElementById("order-receipt").hidden = !receiptId;
    document.body.classList.toggle("receipt-route", Boolean(receiptId));
    if (receiptId) {
        window.scrollTo({top: 0, behavior: "instant"});
        hideCheckoutPage();
        cartOverlay.classList.remove("open");
        const content = document.getElementById("order-receipt-content");
        content.textContent = "Đang kiểm tra trạng thái đơn hàng…";
        if (receiptAvailable(verifiedOrder) && String(verifiedOrder.id) === receiptId) {
            renderPaidReceipt(verifiedOrder);
        } else {
            customerApiRequest("/api/orders/" + receiptId).then(order => {
                if (location.hash !== "#" + route) return;
                if (receiptAvailable(order)) renderPaidReceipt(order);
                else if (order.checkout_gate === "review" || order.checkout_review_status === "pending") {
                    content.textContent = "Chờ duyệt · Đơn hàng #" + receiptId;
                }
                else content.textContent = "Đơn hàng chưa được xác nhận thanh toán.";
            }).catch(error => {
                if (location.hash === "#" + route) content.textContent = error.message || "Chưa thể kiểm tra đơn hàng.";
            });
        }
        return;
    }
    if (route === "checkout") {
        cartOverlay.classList.remove("open");
        openCheckoutRoute();
        return;
    }

    hideCheckoutPage();
    if (accountIntent === "checkout" && pendingCheckoutAuthResolver) {
        closeCustomerAccount();
    }
    cartOverlay.classList.toggle("open", route === "cart");
    if (route === "cart") focusCart();
}

cartOverlay.addEventListener("keydown", event => {
    if (!cartOverlay.classList.contains("open")) return;
    if (event.key === "Escape") {
        event.preventDefault();
        closeCartRoute();
        return;
    }
    if (event.key !== "Tab") return;
    const targets = [...cartOverlay.querySelectorAll("button:enabled, a[href]")].filter(el => el.getClientRects().length);
    const first = targets[0], last = targets.at(-1);
    if (event.shiftKey ? event.target === first : event.target === last) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
    }
});

document.getElementById("cart-toggle").addEventListener("click", showCartRoute);
document.getElementById("cart-close").addEventListener("click", closeCartRoute);
cartOverlay.addEventListener("click", event => {
    if (event.target === cartOverlay) closeCartRoute();
});


// ==========================================
// 15. DANG NHAP TAI KHOAN
// ==========================================

async function loginBeforeCheckout() {
    if (accessToken) {
        const access = await refreshCurrentUser({ notify: false });
        if (access === "authorized") {
            return true;
        }
        if (access === "error") {
            return false;
        }
    }

    return new Promise(resolve => {
        pendingCheckoutAuthResolver = resolve;
        openCustomerAccount("checkout", "login");
    });
}


// ==========================================
// 16. MO FORM THANH TOAN
// ==========================================

document.getElementById("checkout-button").addEventListener("click", () => {
    if (cart.length === 0) {
        showToast("Vui lòng thêm sản phẩm vào giỏ hàng!");
        return;
    }

    const unavailableItem = cart.find(item => {
        const product = products.find(entry => entry.id === item.id);
        return !product || item.quantity > getProductStock(product);
    });
    if (unavailableItem) {
        showToast("Số lượng trong giỏ vượt quá tồn kho hiện tại.");
        renderCart();
        return;
    }

    cartOverlay.classList.remove("open");
    if (window.location.hash !== "#cart") {
        window.history.pushState(null, "", routeUrl("cart"));
    }
    window.location.hash = "checkout";
});

function showCheckoutForm() {
    document.getElementById("checkout-shipping-method").disabled = Boolean(resumedCheckoutOrder);
    document.getElementById("checkout-shipping-update").hidden = Boolean(resumedCheckoutOrder);
    setCheckoutStep(resumedCheckoutOrder ? 2 : 1);
    updateCheckoutBillingFields();
}

document.getElementById("checkout-continue").addEventListener("click", continueToCheckout);
document.getElementById("checkout-back").addEventListener("click", () => setCheckoutStep(1));
document.getElementById("checkout-billing-same-as-shipping").addEventListener("change", () => {
    updateCheckoutBillingFields();
    saveCheckoutRecipient();
});
document.getElementById("checkout-billing-country").addEventListener("change", () => {
    if (document.getElementById("checkout-billing-same-as-shipping").checked) return;
    updateCheckoutBillingFields();
    saveCheckoutRecipient();
});

function getDemoShippingMethod(id) {
    return demoCheckoutConfig?.shipping_methods?.find(method => method.id === id) || null;
}

function getCartPricing() {
    return cart.reduce((summary, item) => {
        const product = products.find(entry => entry.id === item.id);
        if (!product) return summary;

        const quantity = Math.max(0, Number(item.quantity) || 0);
        const originalUnitPrice = Math.max(0, Number(product.price) || 0);
        const unitPrice = Math.max(0, getProductPrice(product));
        summary.originalSubtotal += originalUnitPrice * quantity;
        summary.discount += Math.max(0, originalUnitPrice - unitPrice) * quantity;
        summary.quantity += quantity;
        return summary;
    }, { originalSubtotal: 0, discount: 0, quantity: 0 });
}

function renderCheckoutOrderSummary() {
    const itemsElement = document.getElementById("checkout-order-items");
    const order = resumedCheckoutOrder;
    const pricing = order ? {
        quantity: order.items.reduce((total, item) => total + item.quantity, 0),
        originalSubtotal: order.total_amount - order.shipping_fee,
        discount: 0
    } : getCartPricing();
    const itemsMarkup = (order ? order.items : cart).map(item => {
        const product = order ? {
            id: item.product_id, name: item.product_name, image: item.product_image, price: item.unit_price
        } : products.find(entry => entry.id === item.id);
        if (!product) return "";

        const quantity = Math.max(0, Number(item.quantity) || 0);
        const originalUnitPrice = Math.max(0, Number(product.price) || 0);
        const unitPrice = Math.max(0, getProductPrice(product));
        return `
            <article class="checkout-order-item">
                <a href="product.html?id=${encodeURIComponent(product.id)}">
                    ${renderProductImage(product.id, product.name, "checkout-product-image", product.image)}
                </a>
                <div class="checkout-order-item-content">
                    <div class="checkout-order-item-heading">
                        <strong><a href="product.html?id=${encodeURIComponent(product.id)}">${escapeHTML(product.name)}</a></strong>
                        <strong>${escapeHTML(formatPrice(unitPrice * quantity))}</strong>
                    </div>
                    <div class="checkout-order-item-pricing">
                        <span>${quantity} × ${escapeHTML(formatPrice(unitPrice))}</span>
                        ${hasValidSalePrice(product)
                            ? `<del>${escapeHTML(formatPrice(originalUnitPrice))}</del>`
                            : ""}
                    </div>
                </div>
            </article>
        `;
    }).join("");
    itemsElement.innerHTML = itemsMarkup ||
        `<p class="checkout-order-empty">Chưa có sản phẩm trong đơn hàng.</p>`;
    document.getElementById("checkout-item-count").textContent =
        `${pricing.quantity} món`;
    document.getElementById("checkout-subtotal").textContent =
        formatPrice(pricing.originalSubtotal);
    document.getElementById("checkout-discount").textContent =
        pricing.discount > 0 ? `-${formatPrice(pricing.discount)}` : formatPrice(0);

    const shippingSelect = document.getElementById("checkout-shipping-method");
    const shippingMethod = demoCheckoutConfig
        ? getDemoShippingMethod(shippingSelect.value || selectedDemoShippingMethod)
        : null;
    const shippingRow = document.getElementById("checkout-shipping-summary-row");
    const shippingFee = order ? order.shipping_fee : shippingMethod ? Number(shippingMethod.fee) : 0;
    shippingRow.hidden = !shippingMethod;
    document.getElementById("checkout-shipping-fee").textContent = shippingMethod
        ? formatPrice(shippingFee)
        : "Chưa cập nhật";
    document.getElementById("checkout-total").textContent =
        formatPrice(pricing.originalSubtotal - pricing.discount + shippingFee);
}

function updateDemoShippingQuote() {
    const shippingSelect = document.getElementById("checkout-shipping-method");
    const method = getDemoShippingMethod(shippingSelect.value);
    if (!method) return;

    renderCheckoutOrderSummary();
    document.getElementById("checkout-shipping-estimate").textContent =
        `${method.estimate} · ${method.fee === 0 ? "Miễn phí" : `Phí ${formatPrice(method.fee)}`}`;
}

function updateDemoPaymentPanel() {
    const selectedMethod = document.querySelector('input[name="payment_method"]:checked')?.value || "cod";
    const isBankTransfer = selectedMethod === "bank_transfer";
    const isVnpay = selectedMethod === "vnpay";
    const notice = document.getElementById("checkout-demo-banner");
    notice.hidden = !(isVnpay && vnpayPaymentConfig.enabled);
    notice.textContent = notice.hidden ? "" : "VNPAY đang ở môi trường thử nghiệm; giao dịch không dùng tiền thật.";
    const submethod = document.getElementById("checkout-vnpay-channel");
    if (resumedCheckoutOrder?.vnpay_channel) submethod.value = resumedCheckoutOrder.vnpay_channel;
    submethod.disabled = !vnpayPaymentConfig.enabled || Boolean(resumedCheckoutOrder);
    document.getElementById("checkout-vnpay-channel-label").hidden = !isVnpay || !vnpayPaymentConfig.enabled || Boolean(resumedCheckoutOrder && !resumedCheckoutOrder.vnpay_channel);
    document.getElementById("checkout-cod-panel").hidden = selectedMethod !== "cod";
    document.getElementById("checkout-bank-transfer-panel").hidden = !isBankTransfer;
    document.getElementById("checkout-vnpay-panel").hidden = !isVnpay || !vnpayPaymentConfig.enabled;
    updateCheckoutBillingFields();
    if (checkoutSubmitting || checkoutRedirecting || Date.now() < checkoutRetryAt) return;
    document.querySelector('#checkout-form button[type="submit"]').textContent =
        selectedMethod === "stripe_card" ? "Tiếp tục thanh toán" : isVnpay ? "TIẾP TỤC THANH TOÁN" : "XÁC NHẬN ĐẶT HÀNG";
}

function removePurchasedItemsFromCart(orderItems) {
    refreshStoredCart();
    const remaining = new Map((orderItems || []).map(item => [
        Number(item.product_id),
        Math.max(0, Number(item.quantity) || 0)
    ]));
    cart = cart.flatMap(item => {
        const productId = Number(item.id);
        const purchased = remaining.get(productId) || 0;
        const quantity = Math.max(0, Number(item.quantity) || 0);
        const keepQuantity = Math.max(0, quantity - purchased);
        if (purchased > 0) remaining.set(productId, Math.max(0, purchased - quantity));
        return keepQuantity ? [{ ...item, quantity: keepQuantity }] : [];
    });
    saveCart();
    renderCart();
}

async function requestVnpayPayment(orderId) {
    const active = currentCheckoutGuard();
    if (!currentUser || !vnpayPaymentConfig.enabled) {
        throw new Error("Thanh toán VNPAY hiện chưa khả dụng.");
    }
    const idempotencyKey = window.HOANGDZCheckoutIdempotency.getPaymentKey(
        currentUser.id,
        orderId
    );
    const result = await customerApiRequest("/api/payments/vnpay/create", {
        method: "POST", signal: AbortSignal.timeout(20000),
        headers: { "Idempotency-Key": idempotencyKey, "X-Device-ID": checkoutDeviceId() },
        body: JSON.stringify({ order_id: orderId })
    });
    let paymentUrl;
    try {
        paymentUrl = new URL(result.payment_url);
    } catch {
        throw new Error("Cổng thanh toán trả về địa chỉ không hợp lệ.");
    }
    if (paymentUrl.origin !== "https://sandbox.vnpayment.vn" ||
        paymentUrl.pathname !== "/paymentv2/vpcpay.html") {
        throw new Error("Cổng thanh toán trả về địa chỉ không được phép.");
    }
    if (!active()) return;
    window.location.assign(paymentUrl.toString());
    checkoutRedirecting = true;
}

function vnpayReturnRouteUrl(route) {
    const url = new URL(window.location.href);
    for (const key of [...url.searchParams.keys()]) {
        if (key === "vnpay" || key === "order_id" || key.startsWith("vnp_")) {
            url.searchParams.delete(key);
        }
    }
    url.hash = route;
    return `${url.pathname}${url.search}${url.hash}`;
}

async function handleVnpayReturn() {
    const params = new URLSearchParams(window.location.search);
    if (params.get("vnpay") !== "return") return;
    const orderId = Number(params.get("order_id"));
    window.history.replaceState(null, "", vnpayReturnRouteUrl("checkout"));
    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
        showToast("Không xác định được đơn hàng cần kiểm tra. Giỏ hàng vẫn được giữ.");
        await openCheckoutRoute();
        return;
    }
    // Preserve repeated keys for server-side rejection. Only the IPN can confirm payment.
    if (params.has("vnp_SecureHash")) {
        const query = new URLSearchParams();
        for (const [key, value] of params) {
            if (key.startsWith("vnp_")) query.append(key, value);
        }
        void fetch(apiUrl("/api/payments/vnpay/return"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({order_id: orderId, query: query.toString()}),
            keepalive: true,
            redirect: "error"
        }).then(async response => {
            if (!response.ok || !(await response.json()).recorded) console.warn("Không ghi nhận được dữ liệu VNPAY Return.");
        }).catch(() => console.warn("Không kết nối được dịch vụ ghi nhận VNPAY Return."));
    }
    if (!currentUser) {
        requestedCheckoutOrderId = orderId;
        await openCheckoutRoute();
        return;
    }
    try {
        const order = await customerApiRequest(`/api/orders/${orderId}`);
        if (order.payment_method !== "vnpay") {
            throw new Error("Đơn hàng này không sử dụng VNPAY.");
        }
        if (order.payment_status === "paid") {
            openPaidReceipt(order);
            return;
        }
        window.HOANGDZCheckoutIdempotency.setOrderId(currentUser.id, orderId);
        requestedCheckoutOrderId = orderId;
        if (order.vnpay_transaction?.status === "FAILED") {
            window.HOANGDZCheckoutIdempotency.clearPaymentKey(currentUser.id, orderId);
        }
        await openCheckoutRoute();
    } catch (error) {
        console.error("Không thể khôi phục trạng thái thanh toán VNPAY:", error);
        setCheckoutRiskStatus(error.message || "Không thể kiểm tra trạng thái thanh toán. Giỏ hàng và thông tin giao hàng vẫn được giữ.");
    }
}

function initializeDemoCheckout() {
    const shippingSelect = document.getElementById("checkout-shipping-method");
    const shippingMethodLabels = {
        standard: "Giao tiêu chuẩn",
        express: "Giao nhanh",
        same_day: "Giao trong ngày"
    };
    shippingSelect.innerHTML = demoCheckoutConfig.shipping_methods.map(method => `
        <option value="${escapeHTML(method.id)}">
            ${escapeHTML(shippingMethodLabels[method.id] || method.name)}
        </option>
    `).join("");
    shippingSelect.value = selectedDemoShippingMethod;
    document.getElementById("checkout-shipping-panel").hidden = false;
    updateDemoShippingQuote();
    updateDemoPaymentPanel();

    shippingSelect.addEventListener("change", () => {
        demoShippingConfirmed = shippingSelect.value === selectedDemoShippingMethod;
        const button = document.getElementById("checkout-shipping-update");
        button.textContent = demoShippingConfirmed
            ? "Phương thức giao hàng đã cập nhật"
            : "Cập nhật phương thức giao hàng";
        updateDemoShippingQuote();
    });
    document.getElementById("checkout-shipping-update").addEventListener("click", () => {
        selectedDemoShippingMethod = shippingSelect.value;
        demoShippingConfirmed = true;
        document.getElementById("checkout-shipping-update").textContent =
            "Phương thức giao hàng đã cập nhật";
        updateDemoShippingQuote();
        saveCheckoutRecipient();
        showToast("Đã cập nhật phương thức giao hàng.");
    });
}

document.querySelectorAll('input[name="payment_method"]').forEach(radio => {
    radio.addEventListener("change", () => {
        updateDemoPaymentPanel();
        if (radio.value === "stripe_card") openStripePreview();
        else resetStripeFields();
    });
});

// ==========================================
// 18. DAT HANG THAT - LUU MYSQL
// ==========================================

document.getElementById("checkout-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (checkoutSubmitting || checkoutRedirecting || Date.now() < checkoutRetryAt) return;
    if (checkoutStep === 1 && !resumedCheckoutOrder) {
        continueToCheckout();
        return;
    }
    if (!validateVietnamShipping()) {
        setCheckoutStep(1);
        return;
    }
    if (!resumedCheckoutOrder) syncCartView();

    if (cart.length === 0 && !resumedCheckoutOrder) {
        showToast("Giỏ hàng đang trống!");
        return;
    }

    if (!accessToken) {
        showToast("Vui lòng đăng nhập lại!");
        return;
    }

    const formData = new FormData(event.target);
    const selection = String(formData.get("payment_method") || "");
    const paymentMethod = resumedCheckoutOrder?.payment_method || (selection === "vnpay" ? document.getElementById("checkout-vnpay-channel").value : selection);
    const isVnpay = paymentMethod === "vnpay" || vnpayPaymentConfig.channels.includes(paymentMethod);

    if (!isVnpay && !["cod", "bank_transfer", "stripe_card"].includes(paymentMethod)) {
        showToast("Vui lòng chọn một phương thức thanh toán hợp lệ.");
        return;
    }

    if (isVnpay && !vnpayPaymentConfig.enabled) {
        showToast("Thanh toán VNPAY hiện chưa khả dụng.");
        return;
    }

    if (demoCheckoutConfig && !demoShippingConfirmed) {
        showToast("Vui lòng nhấn Cập nhật phương thức giao hàng trước khi đặt hàng.");
        return;
    }
    if (paymentMethod === "stripe_card" && (!savedCards.canContinue() || !validateCheckoutBilling())) return;

    const orderData = {
        recipient_name: String(formData.get("customer") || "").trim(),
        recipient_phone: String(formData.get("phone") || "").trim(),
        shipping_address: shippingAddressText(shippingDetails()),
        shipping_details: shippingDetails(),
        payment_method: paymentMethod,
        note: "",
        items: cart.map(item => ({
            product_id: Number(item.id),
            quantity: Number(item.quantity)
        }))
    };
    if (paymentMethod === "stripe_card") {
        orderData.billing_same_as_shipping = document.getElementById("checkout-billing-same-as-shipping").checked;
        orderData.billing_address = checkoutBillingAddress();
    }
    if (demoCheckoutConfig) {
        orderData.demo_checkout = true;
        orderData.shipping_method = selectedDemoShippingMethod;
    }

    if (!resumedCheckoutOrder && (!orderData.recipient_name || !orderData.recipient_phone || !orderData.shipping_address)) {
        showToast("Vui lòng điền đầy đủ thông tin nhận hàng!");
        return;
    }

    const submitButton = event.target.querySelector(
        'button[type="submit"]'
    );

    const active = currentCheckoutGuard();
    const form = event.currentTarget;
    try {
        checkoutSubmitting = true;
        form.setAttribute("aria-busy", "true");
        if (submitButton) {
            submitButton.disabled = true;
            submitButton.textContent = "Đang xử lý...";
        }

        if (!currentUser) {
            throw new Error("Vui lòng đăng nhập lại trước khi đặt hàng.");
        }
        const savedOrderId = resumedCheckoutOrder?.id;
        if (savedOrderId) {
            await continueCheckoutOrder(savedOrderId, { startPayment: true });
            return;
        }
        const checkoutIdempotencyKey =
            await window.HOANGDZCheckoutIdempotency.getDraftKey(currentUser.id, orderData);
        if (!active()) return;
        const response = await fetch(
            apiUrl("/api/orders/"),
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${accessToken}`,
                    "X-Device-ID": checkoutDeviceId(),
                    "Idempotency-Key": checkoutIdempotencyKey
                },
                body: JSON.stringify(orderData),
                signal: AbortSignal.timeout(20000)
            }
        );

        if (!active()) return;
        if (response.status === 401) {
            resetStripeFields();
            clearAccessToken();
            setCheckoutRiskStatus("Phiên đăng nhập hết hạn. Hãy đăng nhập lại để tiếp tục.");
            showToast("Phiên đăng nhập hết hạn. Hãy đăng nhập lại!");
            return;
        }

        waitForCheckoutRetry(response);
        if (response.status >= 500 || [403,404,429].includes(response.status)) {
            throw Object.assign(new Error(), {status:response.status});
        }
        const result = await response.json();
        if (!active()) return;
        if (!result || typeof result !== "object") throw new SyntaxError();
        if (!response.ok) {
            if (response.status === 409 && result.resume_required && Number.isSafeInteger(result.order_id) && result.order_id > 0) {
                syncCartView();
                if (checkoutBasket() !== JSON.stringify(orderData.items)) return;
                offerExistingOrder(result.order_id);
                document.getElementById("checkout-resume-existing").focus();
                return;
            }
            const detail = typeof result.detail === "string" && /[À-ỹ]/.test(result.detail) && result.detail.length < 300
                ? result.detail : "Thông tin đơn hàng chưa hợp lệ. Vui lòng kiểm tra giỏ hàng và địa chỉ.";
            throw new Error(detail);
        }

        const orderId = result.order_id;
        if (!Number.isSafeInteger(orderId) || orderId <= 0) throw new SyntaxError();
        window.HOANGDZCheckoutIdempotency.finishDraft(currentUser.id, checkoutIdempotencyKey);
        window.HOANGDZCheckoutIdempotency.setOrderId(currentUser.id, orderId);
        trackAnalytics("order_created", { item_count: orderData.items.length });
        await continueCheckoutOrder(orderId, { startPayment: true });

    } catch (error) {
        if (active()) setCheckoutRiskStatus(checkoutErrorText(error));

    } finally {
        checkoutSubmitting = false;
        form.removeAttribute("aria-busy");
        if (submitButton && !checkoutRedirecting && Date.now() >= checkoutRetryAt) {
            submitButton.disabled = false;
            updateDemoPaymentPanel();
        }
    }
});

document.getElementById("checkout-review-refresh").addEventListener("click", async event => {
    const button = event.currentTarget;
    if (!resumedCheckoutOrder || button.disabled) return;
    const active = currentCheckoutGuard();
    button.disabled = true;
    try {
        await continueCheckoutOrder(resumedCheckoutOrder.id);
        if (!active()) return;
        if (resumedCheckoutOrder?.checkout_review_status === "approved" && resumedCheckoutOrder.vnpay_retryable) {
            setCheckoutRiskStatus("Đơn đã được duyệt. Bạn có thể tiếp tục thanh toán.");
        }
    } catch (error) {
        if (active()) setCheckoutRiskStatus(checkoutErrorText(error));
    } finally {
        button.disabled = false;
    }
});

async function cancelCheckoutOrder(event) {
    const order = resumedCheckoutOrder;
    const orderId = order?.id || Number(document.getElementById("checkout-resume-existing").dataset.orderId);
    if (!orderId || checkoutSubmitting || !window.confirm(`Hủy đơn chưa thanh toán #${orderId} và giữ giỏ hàng để đặt lại?`)) return;
    const button = event.currentTarget;
    button.disabled = true;
    checkoutSubmitting = true;
    const active = currentCheckoutGuard();
    try {
        await customerApiRequest(`/api/orders/${orderId}/cancel`, { method: "PATCH", body: JSON.stringify({ reason: "" }) });
        if (!active()) return;
        refreshStoredCart();
        for (const item of order?.items || []) {
            const existing = cart.find(entry => entry.id === item.product_id);
            if (existing) existing.quantity = Math.max(existing.quantity, item.quantity);
            else cart.push({ id: item.product_id, quantity: item.quantity });
        }
        saveCheckoutRecipient();
        window.HOANGDZCheckoutIdempotency.clear(currentUser.id);
        resumedCheckoutOrder = null;
        saveCart();
        renderCart();
        await enterCheckoutRoute();
    } catch (error) {
        if (active()) setCheckoutRiskStatus(checkoutErrorText(error));
    } finally {
        checkoutSubmitting = false;
        button.disabled = false;
    }
}
document.getElementById("checkout-change-payment").addEventListener("click", cancelCheckoutOrder);
document.getElementById("checkout-cancel-existing").addEventListener("click", cancelCheckoutOrder);

shippingPhone.addEventListener("blur", event => {
    // The Continue handler validates all fields. Avoid moving the button between pointerdown and click.
    if (event.relatedTarget?.id === "checkout-continue") return;
    if (checkoutStep === 1 && shippingPhone.value.trim()) {
        shippingError(shippingPhone, checkoutFieldMessage(shippingPhone));
    }
});

document.getElementById("checkout-form").addEventListener("input", event => {
    const field = event.target;
    if (field.matches(addressFields)) {
        field.setCustomValidity("");
        const recipient = field.closest("#checkout-recipient-step");
        if (recipient) {
            document.getElementById("checkout-recipient-error").hidden = true;
            if (field === shippingField("country")) {
                configureProvinceField(true);
                shippingError(shippingField("postalCode"),"");
            }
            updateShippingRequirements();
        }
        const picker = vietnamShipping() && (field === provinceInput || field === wardInput);
        if (!picker && field.getAttribute("aria-invalid") === "true") {
            shippingError(field,checkoutFieldMessage(field));
        }
    }
    saveCheckoutRecipient();
});
// 19. DANG XUAT
// ==========================================

async function logout() {
    let serverRevoked = !accessToken;
    if (accessToken) {
        try {
            await customerApiRequest("/api/auth/logout", { method: "POST" });
            serverRevoked = true;
        } catch (error) {
            console.error(
                "Không thể thu hồi phiên đăng nhập trên máy chủ:",
                error instanceof Error ? error.name : "UnknownError"
            );
        }
    }
    clearAccessToken();
    customerOrdersSection.hidden = true;
    if (document.body.classList.contains("customer-page-route")) {
        handleApplicationRoute();
    }
    if (adminOrdersSection) adminOrdersSection.hidden = true;
    customerOrderModal.classList.remove("open");
    adminOrderModal?.classList.remove("open");
    customerLoginModal.classList.remove("open");
    showToast(serverRevoked
        ? "Đã đăng xuất và thu hồi phiên đăng nhập."
        : "Đã đăng xuất khỏi thiết bị này; máy chủ chưa xác nhận thu hồi phiên.");
}


// ==========================================
// 20. THONG BAO
// ==========================================

let toastTimer;

function showToast(message) {
    const toast = document.getElementById("toast");

    if (!toast) {
        console.log(message);
        return;
    }

    toast.textContent = String(message);

    toast.classList.add("show");

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
        toast.classList.remove("show");
    }, 3500);
}

function canonicalChatbotRecommendations(recommendations) {
    if (!Array.isArray(recommendations)) return { products: [], mismatch: false };
    let mismatch = false;
    const safeProducts = recommendations.flatMap(candidate => {
        const product = products.find(item => Number(item.id) === Number(candidate.id));
        if (!product || product.name !== candidate.name || product.brand !== candidate.brand ||
            getProductPrice(product) !== Number(candidate.price)) {
            mismatch = true;
            return [];
        }
        return [{
            ...product,
            recommendationTier: String(candidate.tier || ""),
            recommendationReason: String(candidate.reason || "")
        }];
    });
    return { products: safeProducts, mismatch };
}

function renderChatbotProductCard(product) {
    const article = document.createElement("article");
    article.className = "chatbot-product-card";
    const link = document.createElement("a");
    link.href = `product.html?id=${encodeURIComponent(Number(product.id))}`;
    link.setAttribute("aria-label", `Xem ${product.name}`);
    const image = document.createElement("img");
    image.src = getProductImageRecord(product.id)?.imagePath || product.image || DEFAULT_IMAGE_FALLBACK;
    image.alt = product.name;
    image.loading = "lazy";
    link.appendChild(image);

    const copy = document.createElement("div");
    copy.className = "chatbot-product-copy";
    const nameLink = document.createElement("a");
    nameLink.href = link.href;
    nameLink.textContent = product.name;
    const price = document.createElement("span");
    price.textContent = formatPrice(getProductPrice(product));
    const stock = document.createElement("p");
    stock.textContent = getProductStock(product) > 0
        ? `Còn hàng · ${getProductStock(product)} sản phẩm`
        : "Tạm hết hàng";
    const reason = document.createElement("p");
    reason.textContent = product.recommendationReason || product.recommendationTier || "";
    const compareButton = document.createElement("button");
    compareButton.type = "button";
    compareButton.className = "chatbot-compare-button";
    compareButton.dataset.chatbotCompareId = String(product.id);
    compareButton.textContent = chatbotCompareProducts.has(Number(product.id))
        ? "Đã chọn so sánh"
        : "So sánh";
    compareButton.setAttribute("aria-pressed", String(chatbotCompareProducts.has(Number(product.id))));
    copy.append(nameLink, price, stock, reason, compareButton);
    article.append(link, copy);
    return article;
}

function renderChatbotComparison() {
    const section = document.getElementById("chatbot-comparison");
    const content = document.getElementById("chatbot-comparison-content");
    const selected = [...chatbotCompareProducts.values()];
    section.hidden = selected.length === 0;
    document.getElementById("chatbot-compare-count").textContent = String(selected.length);
    if (!selected.length) {
        content.replaceChildren();
        return;
    }

    const facts = [
        ["Thương hiệu", product => product.brand || "Chưa có dữ liệu"],
        ["Giá hiện tại", product => formatPrice(getProductPrice(product))],
        ["Tồn kho", product => getProductStock(product) > 0 ? `Còn ${getProductStock(product)}` : "Hết hàng"],
        ["Bộ xử lý / chip", product => product.specifications?.processor || product.specifications?.chip || "Chưa có dữ liệu"],
        ["Bộ nhớ", product => product.specifications?.memory || "Chưa có dữ liệu"],
        ["Màn hình", product => product.specifications?.display || product.specifications?.display_size || "Chưa có dữ liệu"],
        ["Pin / trọng lượng", product => product.specifications?.battery_life || product.specifications?.battery || product.specifications?.weight || "Chưa có dữ liệu"]
    ];
    const table = document.createElement("table");
    const header = document.createElement("tr");
    header.appendChild(document.createElement("th"));
    selected.forEach(product => {
        const cell = document.createElement("th");
        cell.textContent = product.name;
        header.appendChild(cell);
    });
    const head = document.createElement("thead");
    head.appendChild(header);
    const body = document.createElement("tbody");
    facts.forEach(([label, getValue]) => {
        const row = document.createElement("tr");
        const title = document.createElement("th");
        title.textContent = label;
        row.appendChild(title);
        selected.forEach(product => {
            const cell = document.createElement("td");
            cell.textContent = String(getValue(product));
            row.appendChild(cell);
        });
        body.appendChild(row);
    });
    table.append(head, body);
    content.replaceChildren(table);
}

function appendChatbotMessage(role, text, recommendations = []) {
    const message = document.createElement("p");
    message.className = `chatbot-message ${role}`;
    message.textContent = String(text);
    const messages = document.getElementById("chatbot-messages");
    messages.append(message);
    if (role === "assistant") {
        const safe = canonicalChatbotRecommendations(recommendations);
        if (safe.mismatch) {
            message.textContent = "Một số kết quả từ máy chủ không khớp catalog cửa hàng nên đã được ẩn. Chỉ sản phẩm đối chiếu được mới được hiển thị.";
        }
        safe.products.forEach(product => messages.appendChild(renderChatbotProductCard(product)));
    }
    messages.scrollTop = messages.scrollHeight;
}

async function loadChatbotStatus() {
    const statusElement = document.getElementById("chatbot-status");
    const input = document.getElementById("chatbot-input");
    const sendButton = document.getElementById("chatbot-send");
    if (!API_BASE_URL) {
        statusElement.textContent = "Chatbot AI chưa được cấu hình và hiện chưa khả dụng.";
        input.disabled = true;
        sendButton.disabled = true;
        document.querySelectorAll("[data-chatbot-prompt]").forEach(button => {
            button.disabled = true;
        });
        return;
    }
    try {
        const response = await fetch(apiUrl("/api/chatbot/status"));
        if (!response.ok) {
            throw new Error(`API trạng thái trả về HTTP ${response.status}`);
        }
        const result = await response.json();
        statusElement.textContent = result.message || "Chưa kết nối AI, đang dùng tìm kiếm và FAQ.";
        const chatAvailable = typeof result.chat_available === "boolean"
            ? result.chat_available
            : result.available === true;
        input.disabled = !chatAvailable;
        sendButton.disabled = !chatAvailable;
        document.querySelectorAll("[data-chatbot-prompt]").forEach(button => {
            button.disabled = !chatAvailable;
        });
    } catch (error) {
        console.error("Không thể kiểm tra trạng thái chatbot:", error);
        statusElement.textContent = "Không kết nối được chatbot. Vui lòng thử lại sau.";
        input.disabled = true;
        sendButton.disabled = true;
    }
}

async function postChatbotRequest(path, payload) {
    const headers = { "Content-Type": "application/json" };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const response = await fetch(apiUrl(path), {
        method: "POST",
        headers,
        body: JSON.stringify(payload)
    });

    let result;
    try {
        result = await response.json();
    } catch (error) {
        console.error("Phản hồi chatbot không phải JSON hợp lệ:", error);
        throw new Error("Máy chủ trả về phản hồi không hợp lệ.");
    }
    if (!response.ok) {
        throw new Error(getApiErrorMessage(result.detail));
    }
    return result;
}

function formatChatbotOrder(order) {
    const orderStatuses = {
        pending: "Chờ xác nhận",
        confirmed: "Đã xác nhận",
        preparing: "Đang chuẩn bị",
        shipping: "Đang giao",
        delivered: "Đã giao",
        cancelled: "Đã hủy"
    };
    const paymentStatuses = {
        unpaid: "Chưa thanh toán",
        paid: "Đã thanh toán",
        refunded: "Đã hoàn tiền"
    };
    const paymentMethods = {
        cod: "Thanh toán khi nhận hàng (COD)",
        bank_transfer: "Chuyển khoản ngân hàng",
        simulation: "Phương thức thanh toán cũ",
        stripe_card: "Credit / Debit Card",
        vnpay: "VNPAY"
    };
    const items = order.items.map(item =>
        `• ${item.product_name} × ${item.quantity}: ${formatPrice(item.subtotal)}`
    );
    return [
        `Đơn hàng #${order.order_id}`,
        `Trạng thái: ${orderStatuses[order.status] || order.status}`,
        `Thanh toán: ${paymentStatuses[order.payment_status] || order.payment_status} · ${paymentMethods[order.payment_method] || order.payment_method}`,
        `Tổng tiền: ${formatPrice(order.total_amount)}`,
        ...items
    ].join("\n");
}

document.getElementById("chatbot-toggle").addEventListener("click", async () => {
    const panel = document.getElementById("chatbot-panel");
    panel.hidden = !panel.hidden;
    document.getElementById("chatbot-toggle").setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) {
        await loadChatbotStatus();
        document.getElementById("chatbot-input").focus();
    }
});

document.getElementById("chatbot-close").addEventListener("click", () => {
    document.getElementById("chatbot-panel").hidden = true;
    document.getElementById("chatbot-toggle").setAttribute("aria-expanded", "false");
});

document.getElementById("chatbot-form").addEventListener("submit", async event => {
    event.preventDefault();
    const input = document.getElementById("chatbot-input");
    const sendButton = document.getElementById("chatbot-send");
    const message = input.value.trim();
    if (!message || sendButton.disabled) return;

    const history = chatbotConversation.slice(-6);
    appendChatbotMessage("user", message);
    chatbotConversation.push({ role: "user", content: message });
    input.value = "";
    sendButton.disabled = true;
    const typingMessage = document.createElement("p");
    typingMessage.className = "chatbot-message assistant chatbot-typing";
    typingMessage.textContent = "Đang tra cứu danh mục...";
    document.getElementById("chatbot-messages").appendChild(typingMessage);
    try {
        const result = await postChatbotRequest("/api/chatbot/chat", {
            message,
            history
        });
        trackAnalytics("chatbot_interaction", { interaction: "message" });
        typingMessage.remove();
        const safe = canonicalChatbotRecommendations(result.recommendations);
        const visibleReply = safe.mismatch
            ? "Một số kết quả từ máy chủ không khớp catalog cửa hàng nên đã được ẩn. Chỉ sản phẩm đối chiếu được mới được hiển thị."
            : result.reply;
        appendChatbotMessage("assistant", visibleReply, result.recommendations);
        chatbotConversation.push({ role: "assistant", content: visibleReply });
        chatbotConversation = chatbotConversation.slice(-10);
    } catch (error) {
        console.error("Lỗi gửi tin nhắn chatbot:", error);
        typingMessage.remove();
        appendChatbotMessage("assistant", error.message || "Không thể gửi tin nhắn.");
        chatbotConversation.push({ role: "assistant", content: error.message || "Không thể gửi tin nhắn." });
        chatbotConversation = chatbotConversation.slice(-10);
    } finally {
        sendButton.disabled = false;
        input.focus();
    }
});

document.querySelectorAll("[data-chatbot-prompt]").forEach(button => {
    button.addEventListener("click", () => {
        const input = document.getElementById("chatbot-input");
        input.value = button.dataset.chatbotPrompt || "";
        document.getElementById("chatbot-form").requestSubmit();
    });
});

document.getElementById("chatbot-messages").addEventListener("click", event => {
    const button = event.target.closest("[data-chatbot-compare-id]");
    if (!button) return;
    const productId = Number(button.dataset.chatbotCompareId);
    const product = products.find(item => Number(item.id) === productId);
    if (!product) return;
    if (chatbotCompareProducts.has(productId)) {
        chatbotCompareProducts.delete(productId);
    } else if (chatbotCompareProducts.size < 3) {
        chatbotCompareProducts.set(productId, product);
    } else {
        showToast("Bạn có thể so sánh tối đa 3 sản phẩm.");
        return;
    }
    renderChatbotComparison();
    document.querySelectorAll(`[data-chatbot-compare-id="${productId}"]`).forEach(control => {
        const selected = chatbotCompareProducts.has(productId);
        control.textContent = selected ? "Đã chọn so sánh" : "So sánh";
        control.setAttribute("aria-pressed", String(selected));
    });
});

document.getElementById("chatbot-compare-clear").addEventListener("click", () => {
    chatbotCompareProducts.clear();
    renderChatbotComparison();
    document.querySelectorAll("[data-chatbot-compare-id]").forEach(control => {
        control.textContent = "So sánh";
        control.setAttribute("aria-pressed", "false");
    });
});

document.getElementById("chatbot-order-toggle").addEventListener("click", () => {
    const form = document.getElementById("chatbot-order-form");
    form.hidden = !form.hidden;
    if (!form.hidden) document.getElementById("chatbot-order-id").focus();
});

document.getElementById("chatbot-order-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!accessToken) {
        appendChatbotMessage("assistant", "Vui lòng đăng nhập tài khoản của bạn trước khi tra cứu đơn hàng.");
        return;
    }

    const submitButton = event.currentTarget.querySelector('button[type="submit"]');
    const orderId = Number(document.getElementById("chatbot-order-id").value);
    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
        appendChatbotMessage("assistant", "Mã đơn hàng không hợp lệ.");
        return;
    }

    submitButton.disabled = true;
    try {
        const order = await postChatbotRequest("/api/chatbot/order-lookup", { order_id: orderId });
        trackAnalytics("chatbot_interaction", { interaction: "order_lookup" });
        appendChatbotMessage("assistant", formatChatbotOrder(order));
    } catch (error) {
        console.error("Lỗi tra cứu đơn hàng từ chatbot:", error);
        appendChatbotMessage("assistant", error.message || "Không thể tra cứu đơn hàng.");
    } finally {
        submitButton.disabled = false;
    }
});


function splitAccountName(fullName) {
    const parts = String(fullName || "").trim().split(/\s+/).filter(Boolean);
    const givenName = parts.pop() || "";
    return { namePrefix: parts.join(" "), givenName };
}

function populateAccountNameFields(form, fullName) {
    const originalFullName = String(fullName || "");
    const { namePrefix, givenName } = splitAccountName(originalFullName);
    form.elements.namedItem("name_prefix").value = namePrefix;
    form.elements.namedItem("given_name").value = givenName;
    form.dataset.originalFullName = originalFullName;
    form.dataset.initialNamePrefix = namePrefix;
    form.dataset.initialGivenName = givenName;
}

function accountFullNameFromFormData(formData, form) {
    const namePrefix = String(formData.get("name_prefix") || "").trim();
    const givenName = String(formData.get("given_name") || "").trim();
    if (form.dataset.originalFullName !== undefined &&
        namePrefix === form.dataset.initialNamePrefix &&
        givenName === form.dataset.initialGivenName) {
        return form.dataset.originalFullName;
    }

    const fullName = [namePrefix, givenName].filter(Boolean).join(" ");
    if (fullName.length < 2 || fullName.length > 150) {
        throw new Error("Vui lòng nhập họ tên đầy đủ, tối đa 150 ký tự.");
    }
    return fullName;
}

function updateAccountToggle() {
    const label = document.getElementById("account-toggle-label");
    const accountName = currentUser && currentUser.full_name
        ? splitAccountName(currentUser.full_name).givenName
        : "Đăng nhập";

    label.textContent = accountName;
    accountToggle.setAttribute("aria-label", currentUser
        ? `Tài khoản ${accountName}`
        : "Đăng nhập tài khoản");
}

async function refreshCurrentUser({ notify = true } = {}) {
    const session = accessToken;
    if (!session) {
        currentUser = null;
        updateAccountToggle();
        return "login";
    }

    try {
        const response = await fetch(apiUrl("/api/auth/me"), {
            signal: AbortSignal.timeout(12000),
            headers: { "Authorization": `Bearer ${accessToken}` }
        });

        if (session !== accessToken) return "error";
        if (response.status === 401) {
            clearAccessToken();
            return "login";
        }

        const result = await response.json();
        if (session !== accessToken) return "error";
        if (!response.ok) {
            throw new Error(getApiErrorMessage(result.detail));
        }

        currentUser = result;
        localStorage.setItem("hoangdz_user", JSON.stringify(result));
        updateAccountToggle();
        return "authorized";
    } catch (error) {
        console.error("Không thể kiểm tra phiên đăng nhập:", error);
        if (notify) {
            showToast(error.message || "Không thể kết nối Backend Worker.");
        }
        return "error";
    }
}

function setAccountAuthMode(mode) {
    const isRegister = mode === "register";
    document.getElementById("account-auth-title").textContent = isRegister
        ? "Tạo tài khoản FraudGuard AI"
        : "Đăng nhập tài khoản";
    document.getElementById("customer-login-form").hidden = isRegister;
    document.getElementById("customer-register-form").hidden = !isRegister;
    document.getElementById("customer-login-error").textContent = "";
    document.getElementById("customer-register-error").textContent = "";

    document.querySelectorAll(".account-tab").forEach(tab => {
        const selected = tab.dataset.authMode === mode;
        tab.classList.toggle("active", selected);
        tab.setAttribute("aria-selected", String(selected));
    });
}

function showAccountProfile() {
    savedCards.setAvailable();
    if (!currentUser) {
        setAccountAuthMode("login");
        document.getElementById("account-auth-view").hidden = false;
        document.getElementById("account-profile-view").hidden = true;
        return;
    }

    document.getElementById("account-auth-view").hidden = true;
    document.getElementById("account-profile-view").hidden = false;

    const profileForm = document.getElementById("account-profile-form");
    populateAccountNameFields(profileForm, currentUser.full_name || "");
    profileForm.elements.namedItem("phone").value = currentUser.phone || "";
    profileForm.elements.namedItem("address").value = currentUser.address || "";
    document.getElementById("account-email").value = currentUser.email || "";
    document.getElementById("account-profile-message").textContent = "";
    document.getElementById("account-profile-message").classList.remove("success");
    document.getElementById("account-password-message").textContent = "";
    document.getElementById("account-password-message").classList.remove("success");
    document.getElementById("account-role-label").textContent =
        currentUser.role === "admin" ? "Quản trị viên" : "Khách hàng";
}

function openCustomerAccount(intent = "profile", mode = "login") {
    accountIntent = intent;
    if (intent === "profile" && currentUser) {
        showAccountProfile();
    } else {
        document.getElementById("account-auth-view").hidden = false;
        document.getElementById("account-profile-view").hidden = true;
        setAccountAuthMode(mode);
    }
    customerLoginModal.classList.add("open");
}

function closeCustomerAccount() {
    customerLoginModal.classList.remove("open");

    if (pendingCheckoutAuthResolver) {
        pendingCheckoutAuthResolver(false);
        pendingCheckoutAuthResolver = null;
    }
}

async function finishCustomerAuthentication() {
    const access = await refreshCurrentUser();
    if (access !== "authorized") {
        throw new Error("Đăng nhập thành công nhưng không thể tải thông tin tài khoản.");
    }

    showToast("Đăng nhập thành công!");
    customerLoginModal.classList.remove("open");

    if (accountIntent === "checkout") {
        const resolveCheckout = pendingCheckoutAuthResolver;
        pendingCheckoutAuthResolver = null;
        if (resolveCheckout) {
            resolveCheckout(true);
        }
        return;
    }

    if (accountIntent === "orders") {
        const route = location.hash.slice(1);
        if (route === "history" || route === "tracking" ||
            route.startsWith("tracking/") || route.startsWith("order-details/")) {
            void renderCustomerRoute(route, ++customerRouteRequestId);
        } else {
            location.hash = "history";
        }
        return;
    }

    showAccountProfile();
    customerLoginModal.classList.add("open");
}

async function initializeAuth() {
    updateAccountToggle();
    if (accessToken) {
        await refreshCurrentUser({ notify: false });
    }
}


// ==========================================
// 21. LICH SU DON HANG (KHACH HANG)
// ==========================================

async function customerApiRequest(path, options = {}) {
    const walletRequest = path.startsWith("/api/account/cards");
    if (!options.signal) options = {...options, signal: AbortSignal.timeout(20000)};
    const requestSession = accessToken;
    const headers = {
        ...(options.headers || {}),
        "Authorization": `Bearer ${accessToken}`
    };

    if (options.body) {
        headers["Content-Type"] = "application/json";
    }

    const response = await fetch(apiUrl(path), {
        ...options,
        headers
    });

    let result = {};
    try {
        result = await response.json();
    } catch (error) {
        if (response.ok) {
            throw new Error("Backend trả về dữ liệu không hợp lệ.");
        }
    }

    if (requestSession !== accessToken) throw new DOMException("Phiên đã thay đổi.", "AbortError");
    if (walletRequest && (options.signal?.aborted ||
        requestSession !== localStorage.getItem("hoangdz_token"))) {
        throw new DOMException("Phiên ví đã thay đổi.", "AbortError");
    }
    if (response.status === 401) {
        clearAccessToken();
        customerOrdersSection.hidden = true;
        if (walletRequest) showToast("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
        throw new Error("Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.");
    }

    if (!response.ok) {
        if (location.hash === "#checkout") waitForCheckoutRetry(response);
        const error = new Error(getApiErrorMessage(result.detail));
        error.code = result.code;
        error.field = result.field;
        error.status = response.status;
        throw error;
    }

    return result;
}

async function checkCustomerAccess() {
    return refreshCurrentUser();
}

async function loadCustomerOrders() {
    customerOrdersList.innerHTML = `
        <p class="customer-orders-message">Đang tải đơn hàng...</p>
    `;

    const params = new URLSearchParams({
        page: String(customerOrdersPage),
        page_size: "10"
    });
    const search = document.getElementById("customer-order-search").value.trim();
    const statusFilter = document.getElementById("customer-status-filter").value;

    if (search) params.set("search", search);
    if (statusFilter) params.set("status_filter", statusFilter);

    const result = await customerApiRequest(
        `/api/orders/?${params.toString()}`
    );

    if (result.orders.length === 0) {
        customerOrdersList.innerHTML = `
            <p class="customer-orders-message">Chưa tìm thấy đơn hàng phù hợp.</p>
        `;
    } else {
        customerOrdersList.innerHTML = result.orders.map(order => {
            const statusLabel = adminStatusLabels[order.status] || order.status;
            const statusValue = order.status;
            const paymentLabel = order.research_payment === "completed" ? "Đã thanh toán mô phỏng" : adminPaymentLabels[order.payment_status] || order.payment_status;
            const deliveryLabel = customerDeliveryStatus(order);

            return `
                <article class="customer-order-card">
                    <div class="customer-order-card-header">
                        <div>
                            <strong>Đơn hàng #${Number(order.id)}</strong>
                            <time>${escapeHTML(formatOrderDate(order.created_at))}</time>
                            ${order.virtual_tracking_code
                                ? `<span class="virtual-tracking-code">Mã theo dõi · ${escapeHTML(order.virtual_tracking_code)}</span>`
                                : ""}
                        </div>
                        <span class="admin-status-badge" data-status="${escapeHTML(statusValue)}">
                            ${escapeHTML(statusLabel)}
                        </span>
                    </div>
                    <div class="customer-order-status-grid">
                        <div><span>Thanh toán</span><strong>${escapeHTML(paymentLabel)}</strong></div>
                        <div><span>Giao hàng</span><strong>${escapeHTML(deliveryLabel)}</strong></div>
                    </div>
                    ${buyerProgress(order)}
                    <p class="buyer-item-count">${order.items.reduce((n,item)=>n+Number(item.quantity),0)} sản phẩm</p>
                    <div class="customer-order-items">
                        ${order.items.map(item => `
                            <div class="customer-order-item">
                                ${renderProductImage(item.product_id, item.product_name, "customer-order-image",item.product_image)}
                                <div class="customer-order-item-info">
                                    <strong>${escapeHTML(item.product_name)}</strong>
                                    <span>${Number(item.quantity)} × ${escapeHTML(formatPrice(item.unit_price))}</span>
                                </div>
                            </div>
                        `).join("")}
                    </div>
                    <div class="customer-order-card-footer">
                        <div>
                            <strong class="customer-order-card-total">${escapeHTML(formatPrice(order.total_amount))}</strong>
                        </div>
                        <div class="customer-order-actions">
                            <button type="button" data-customer-order-detail="${Number(order.id)}">
                                Chi tiết đơn hàng
                            </button>
                            <button type="button" data-customer-order-track="${Number(order.id)}">
                                Theo dõi đơn hàng
                            </button>
                        </div>
                    </div>
                </article>
            `;
        }).join("");
    }

    const totalPages = Number(result.total_pages || 0);
    const start = result.total === 0 ? 0 : (result.page - 1) * result.page_size + 1;
    const end = Math.min(result.page * result.page_size, result.total);
    document.getElementById("customer-page-summary").textContent =
        `${start}–${end} / ${Number(result.total).toLocaleString("vi-VN")} đơn hàng`;
    document.getElementById("customer-page-prev").disabled = result.page <= 1;
    document.getElementById("customer-page-next").disabled =
        totalPages === 0 || result.page >= totalPages;
}

async function refreshCustomerOrders() {
    try {
        await loadCustomerOrders();
    } catch (error) {
        console.error("Lỗi tải lịch sử đơn hàng:", error);
        customerOrdersList.innerHTML = `
            <p class="customer-orders-message">
                ${escapeHTML(error.message || "Không thể tải lịch sử đơn hàng.")}
            </p>
        `;
        showToast(error.message || "Không thể tải lịch sử đơn hàng.");
    }
}

const virtualTrackingSteps = [
    { key: "pending", label: "Đã đặt hàng", description: "Đơn hàng đã được ghi nhận", trackingKey: "PLACE_ORDER" },
    { key: "confirmed", label: "Đang chuẩn bị", description: "Đơn hàng đang được chuẩn bị", trackingKey: "PREPARING" },
    { key: "shipping", label: "Đang giao hàng", description: "Trạng thái được cập nhật từ hệ thống đơn hàng", trackingKey: "SHIPPED" },
    { key: "delivered", label: "Đã giao hàng", description: "Đơn hàng đã được giao", trackingKey: "DELIVERED" }
];

function customerDeliveryStatus(order) {
    if (order.status === "cancelled") return "Đã hủy";
    if (order.checkout_denied || order.checkout_gate === "denied") return "Bị từ chối";
    if (order.checkout_gate === "review" || order.checkout_review_status === "pending") return "Đang xét duyệt";
    if (order.checkout_gate === "challenge" || order.checkout_authentication_status === "required") return "Chờ xác thực";
    if (!canProcessOrder(order)) return "Chờ thanh toán";
    return ({
        pending: "Đã đặt hàng",
        confirmed: "Đang chuẩn bị",
        preparing: "Đang chuẩn bị",
        shipping: "Đang giao hàng",
        delivered: "Đã giao hàng"
    })[order.status] || "Chưa cập nhật";
}

function customerAuthenticationStatus(order) {
    if (order.checkout_denied || order.checkout_gate === "denied") return "Giao dịch bị từ chối";
    if (order.checkout_gate === "review" || order.checkout_review_status === "pending") {
        return "Đang chờ Admin xét duyệt";
    }
    if (order.checkout_review_status === "approved" || order.checkout_authentication_method === "manual_review") {
        return "Admin đã duyệt";
    }
    if (order.checkout_gate === "challenge" || order.checkout_authentication_status === "required") {
        return order.checkout_authentication_method === "research_3ds"
            ? "Chờ 3DS mô phỏng"
            : "Chờ xác thực bổ sung";
    }
    if (order.checkout_authentication_method === "research_3ds") {
        return order.research_payment === "completed"
            ? "3DS mô phỏng đã hoàn tất"
            : "Chờ 3DS mô phỏng";
    }
    if (order.checkout_authentication_status === "verified") return "Đã xác thực";
    return order.checkout_authentication_method && order.checkout_authentication_method !== "none"
        ? "Đã xác thực"
        : "Không yêu cầu xác thực bổ sung";
}

function renderTrackingOrder(order, { guest = false } = {}) {
    const normalizedOrder = {
        ...order,
        id: order.id ?? order.order_id,
        status: order.status ?? order.order_status
    };
    const blocked = normalizedOrder.status !== "cancelled" &&
        (["challenge", "review", "denied"].includes(normalizedOrder.checkout_gate) ||
            !canProcessOrder(normalizedOrder));
    const paymentLabel = normalizedOrder.research_payment === "completed"
        ? "Đã thanh toán mô phỏng"
        : adminPaymentLabels[normalizedOrder.payment_status] || normalizedOrder.payment_status || "Chưa cập nhật";
    const statusMessage = normalizedOrder.status === "cancelled"
        ? "Đơn hàng đã được hủy."
        : normalizedOrder.checkout_denied
            ? "Giao dịch bị từ chối; đơn hàng không tiếp tục xử lý."
            : normalizedOrder.checkout_gate === "denied"
                ? "Giao dịch bị từ chối; đơn hàng không tiếp tục xử lý."
            : normalizedOrder.checkout_gate === "review" || normalizedOrder.checkout_review_status === "pending"
                ? "Đơn hàng đang chờ Admin xét duyệt trước khi tiếp tục."
            : normalizedOrder.checkout_gate === "challenge" || normalizedOrder.checkout_authentication_status === "required"
                    ? "Đơn hàng đang chờ xác thực giao dịch."
                    : blocked
                        ? "Đơn hàng đang chờ thanh toán; tiến trình giao hàng chưa bắt đầu."
                        : "";
    return `
        <article class="tracking-result-card">
            <div class="tracking-result-heading">
                <div>
                    <span class="eyebrow">Theo dõi đơn hàng</span>
                    <h2>Đơn hàng #${Number(normalizedOrder.id)}</h2>
                </div>
                ${normalizedOrder.virtual_tracking_code
                    ? `<strong>${escapeHTML(normalizedOrder.virtual_tracking_code)}</strong>`
                    : ""}
            </div>
            <dl class="tracking-order-summary">
                <div><dt>Ngày đặt</dt><dd>${escapeHTML(formatOrderDate(normalizedOrder.created_at))}</dd></div>
                <div><dt>Trạng thái đơn</dt><dd>${escapeHTML(adminStatusLabels[normalizedOrder.status] || normalizedOrder.status || "Chưa cập nhật")}</dd></div>
                <div><dt>Thanh toán</dt><dd>${escapeHTML(paymentLabel)}</dd></div>
                <div><dt>Xác thực giao dịch</dt><dd>${escapeHTML(customerAuthenticationStatus(normalizedOrder))}</dd></div>
                <div><dt>Giao hàng</dt><dd>${escapeHTML(customerDeliveryStatus(normalizedOrder))}</dd></div>
                ${normalizedOrder.total_amount !== undefined
                    ? `<div><dt>Tổng tiền</dt><dd>${escapeHTML(formatPrice(normalizedOrder.total_amount))}</dd></div>`
                    : ""}
            </dl>
            ${statusMessage ? `<p class="customer-tracking-notice" role="status">${escapeHTML(statusMessage)}</p>` : ""}
            ${!blocked || normalizedOrder.status === "cancelled"
                ? renderVirtualTrackingTimeline(normalizedOrder)
                : ""}
            ${!guest && normalizedOrder.status_history?.length
                ? `<div class="order-status-history"><h3>Lịch sử cập nhật</h3>${renderOrderStatusHistory(normalizedOrder)}</div>`
                : ""}
        </article>
    `;
}

async function renderCustomerRoute(route, requestId) {
    const trackingOrderId = /^tracking\/([1-9]\d*)$/.exec(route)?.[1];
    const detailOrderId = /^order-details\/([1-9]\d*)$/.exec(route)?.[1];
    const trackingForm = document.getElementById("tracking-lookup-form");
    const activeRoute = route === "history" || route.startsWith("order-details/")
        ? "history"
        : "tracking";
    document.querySelectorAll("[data-customer-route-link]").forEach(link => {
        if (link.dataset.customerRouteLink === activeRoute) {
            link.setAttribute("aria-current", "page");
        } else {
            link.removeAttribute("aria-current");
        }
    });

    customerOrdersSection.hidden = route !== "history";
    orderTrackingSection.hidden = activeRoute !== "tracking";
    document.getElementById("customer-order-route-detail").hidden = !detailOrderId;
    trackingForm.hidden = Boolean(trackingOrderId);
    document.getElementById("tracking-intro").textContent = trackingOrderId
        ? "Trạng thái và tiến trình được lấy từ thông tin đã lưu cho đơn hàng."
        : "Nhập email đặt hàng và mã đơn để xem trạng thái hiện tại.";

    await appReady;
    if (requestId !== customerRouteRequestId || location.hash !== `#${route}`) return;
    const access = await checkCustomerAccess();
    if (requestId !== customerRouteRequestId || location.hash !== `#${route}`) return;
    customerGuestAuth.hidden = access === "authorized";
    document.getElementById("customer-guest-auth-message").textContent = activeRoute === "tracking"
        ? "Tra cứu bằng email và mã đơn; đăng nhập hoặc tạo tài khoản để xem lịch sử."
        : "Đăng nhập hoặc tạo tài khoản để xem lịch sử đơn hàng của bạn.";

    if (route === "history") {
        const filters = document.getElementById("customer-orders-filters");
        const refreshButton = document.getElementById("customer-orders-refresh");
        const pagination = customerOrdersSection.querySelector(".admin-pagination");
        filters.hidden = access !== "authorized";
        refreshButton.hidden = access !== "authorized";
        pagination.hidden = access !== "authorized";
        if (access === "authorized") {
            await refreshCustomerOrders();
        } else {
            customerOrdersList.innerHTML = `
                <p class="customer-orders-message">
                    ${access === "error"
                        ? "Không thể kiểm tra phiên đăng nhập. Vui lòng thử lại."
                        : "Đăng nhập để xem lịch sử đơn hàng thuộc tài khoản của bạn."}
                </p>
            `;
            document.getElementById("customer-page-summary").textContent = "Đăng nhập để xem đơn hàng";
        }
        return;
    }

    if (route === "tracking") {
        trackingLookupResult.innerHTML = `
            <p class="customer-orders-message">Nhập email và mã đơn hàng để bắt đầu tra cứu.</p>
        `;
        return;
    }

    const targetId = trackingOrderId || detailOrderId;
    const target = trackingOrderId ? trackingLookupResult : customerOrderRouteDetail;
    target.innerHTML = `<p class="customer-orders-message" role="status">Đang tải đơn hàng...</p>`;
    if (access !== "authorized") {
        target.innerHTML = `
            <p class="customer-orders-message" role="status">
                Đăng nhập vào tài khoản đã đặt đơn để xem thông tin chi tiết.
            </p>
        `;
        return;
    }

    try {
        const order = await customerApiRequest(`/api/orders/${targetId}`);
        if (requestId !== customerRouteRequestId || location.hash !== `#${route}`) return;
        if (trackingOrderId) {
            target.innerHTML = renderTrackingOrder(order);
        } else {
            target.innerHTML = `
                ${renderOrderInformation(order, { showEstimatedDelivery: false })}
                <p class="customer-tracking-notice">
                    Xác thực giao dịch: ${escapeHTML(customerAuthenticationStatus(order))}
                </p>
                <div class="customer-order-route-actions">
                    <button type="button" class="primary-button" data-customer-order-track="${Number(order.id)}">
                        Theo dõi đơn hàng
                    </button>
                    <button type="button" class="secondary-button" data-customer-route-back="history">
                        Quay lại lịch sử đơn hàng
                    </button>
                </div>
            `;
        }
    } catch (error) {
        if (requestId !== customerRouteRequestId || location.hash !== `#${route}`) return;
        target.innerHTML = `
            <p class="customer-orders-message tracking-error" role="alert">
                ${escapeHTML(error.message || "Không thể tải thông tin đơn hàng.")}
            </p>
        `;
    }
}

function buyerProgress(order) {
    const hold = order.status === "cancelled" ? "Đơn đã hủy" : order.checkout_denied ? "Giao dịch bị từ chối"
        : order.checkout_review_status === "pending" ? "Chờ xét duyệt" : separateCheckoutGate(order)
        ? "Chờ xác thực" : !canProcessOrder(order) ? "Chờ thanh toán" : "";
    if (hold) return `<p class="buyer-order-state">${hold}</p>`;
    const step = {pending:0,confirmed:1,preparing:1,shipping:2,delivered:3}[order.status];
    if (step === undefined) return "";
    return `<ol class="buyer-progress" aria-label="Tiến trình giao hàng">${["Đã đặt hàng","Đang chuẩn bị","Đang giao hàng","Đã giao hàng"].map((label,index) =>
        `<li class="${index <= step ? "reached" : ""}" ${index === step ? 'aria-current="step"' : ""}>${label}</li>`).join("")}</ol>`;
}

function renderVirtualTrackingTimeline(order) {
    const history = Array.isArray(order.status_history) ? order.status_history : [];
    const timestamps = order.tracking_timestamps || {};
    const rawStatus = order.order_status || order.status;
    const lastActiveEvent = [...history].reverse().find(event => event.to_status !== "cancelled");
    const status = rawStatus === "cancelled"
        ? lastActiveEvent?.to_status || ({
            PLACE_ORDER: "pending",
            PREPARING: "confirmed",
            SHIPPED: "shipping",
            DELIVERED: "delivered"
        }[order.tracking_status] || "")
        : rawStatus;
    const currentStep = virtualTrackingSteps.findIndex(step =>
        step.key === status || (step.key === "confirmed" && status === "preparing")
    );
    return `
        <ol class="customer-order-progress virtual-tracking-timeline" aria-label="Lịch sử tiến trình đơn hàng">
            ${virtualTrackingSteps.map((step, index) => {
                const event = history.find(item =>
                    step.key === item.to_status ||
                    (step.key === "confirmed" && item.to_status === "preparing")
                );
                const legacyTimestamp = timestamps[step.trackingKey];
                const timestamp = event?.changed_at ||
                    (typeof legacyTimestamp === "string" ? legacyTimestamp : "");
                const reached = index <= currentStep || Boolean(event);
                const isComplete = reached && (
                    index < currentStep ||
                    rawStatus === "cancelled" ||
                    (rawStatus === "delivered" && index === currentStep)
                );
                const isCurrent = index === currentStep && rawStatus !== "cancelled";
                return `
                <li class="customer-progress-step ${
                    isComplete ? "is-complete" : ""
                } ${isCurrent ? "is-current" : ""}">
                    <span class="tracking-step-marker" aria-hidden="true">
                        ${isComplete ? '<i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#check"></use></svg></i>' : index + 1}
                    </span>
                    <span class="tracking-step-content">
                        <strong>${step.label}</strong>
                        <time datetime="${escapeHTML(timestamp)}">
                            ${timestamp
                                ? escapeHTML(formatOrderDateCompact(timestamp))
                                : isComplete || isCurrent
                                    ? "Thời gian chưa được ghi nhận"
                                    : "Chưa hoàn thành"}
                        </time>
                        <span>${step.description}</span>
                    </span>
                </li>
            `;
            }).join("")}
        </ol>
    `;
}

function renderOrderStatusHistory(order) {
    const history = Array.isArray(order.status_history) ? order.status_history : [];
    if (!history.length) {
        return `
            <p class="order-status-history-empty">
                Lịch sử cập nhật trạng thái chưa được lưu cho đơn hàng này. Ngày đặt hàng vẫn được lấy từ thời điểm tạo đơn.
            </p>
        `;
    }

    const hasInitialEvent = history.some(event => event.from_status === null && event.to_status === "pending");
    const statusLabels = {
        pending: "Chờ xác nhận",
        confirmed: "Đã xác nhận",
        preparing: "Đang chuẩn bị",
        shipping: "Đang giao",
        delivered: "Đã giao",
        cancelled: "Đã hủy"
    };
    return `
        ${hasInitialEvent ? "" : `
            <p class="order-status-history-notice">
                Lịch sử chỉ gồm các lần cập nhật được ghi từ thời điểm tính năng này được bật; các mốc trước đó không thể khôi phục.
            </p>
        `}
        <ol class="order-status-history-list" aria-label="Lịch sử cập nhật trạng thái">
            ${history.map(event => `
                <li class="order-status-history-item">
                    <span class="order-status-history-marker" aria-hidden="true"></span>
                    <div class="order-status-history-content">
                        <strong>${escapeHTML(statusLabels[event.to_status] || event.to_status)}</strong>
                        <p>${escapeHTML(event.event_description || "")}</p>
                        <span>${escapeHTML(event.actor_name || (event.actor_role === "admin" ? "Quản trị viên" : "Khách hàng"))}</span>
                        <time datetime="${escapeHTML(event.changed_at || "")}">
                            ${event.changed_at
                                ? escapeHTML(formatOrderHistoryDateTime(event.changed_at))
                                : "Chưa ghi nhận thời gian"}
                        </time>
                    </div>
                </li>
            `).join("")}
        </ol>
    `;
}

function formatOrderDateOnly(value) {
    if (!value) return "Chưa cập nhật";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Chưa cập nhật";
    return new Intl.DateTimeFormat("vi-VN", { dateStyle: "long" }).format(date);
}

function formatOrderTimeOnly(value) {
    if (!value) return "Chưa cập nhật";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Chưa cập nhật";
    return new Intl.DateTimeFormat("vi-VN", {
        hour: "2-digit",
        minute: "2-digit"
    }).format(date);
}

function formatOrderDateCompact(value) {
    if (!value) return "Chưa cập nhật";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Chưa cập nhật";
    return new Intl.DateTimeFormat("vi-VN", {
        dateStyle: "short",
        timeStyle: "short"
    }).format(date);
}

function formatOrderHistoryDateTime(value) {
    if (!value) return "Chưa ghi nhận thời gian";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Chưa ghi nhận thời gian";
    return new Intl.DateTimeFormat("vi-VN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
    }).format(date);
}

function latestSavedOrderUpdate(order) {
    const history = Array.isArray(order.status_history) ? order.status_history : [];
    if (history.length) {
        const latestEvent = history[history.length - 1];
        if (typeof latestEvent.changed_at === "string") return latestEvent.changed_at;
    }
    const timestamps = Object.values(order.tracking_timestamps || {})
        .filter(value => typeof value === "string" && !Number.isNaN(new Date(value).getTime()));
    return timestamps.sort((left, right) => new Date(right).getTime() - new Date(left).getTime())[0] || "";
}

function renderOrderInfoField(label, value, className = "") {
    return `
        <div class="order-info-field ${escapeHTML(className)}">
            <dt>${escapeHTML(label)}</dt>
            <dd>${escapeHTML(value || "Chưa cập nhật")}</dd>
        </div>
    `;
}

function renderOrderInformation(order, {
    isAdmin = false,
    adminActions = "",
    showEstimatedDelivery = true
} = {}) {
    const items = Array.isArray(order.items) ? order.items : [];
    const totalQuantity = items.reduce((total, item) => total + Math.max(0, Number(item.quantity) || 0), 0);
    const productTotal = items.reduce((total, item) => {
        const quantity = Math.max(0, Number(item.quantity) || 0);
        const unitPrice = Math.max(0, Number(item.unit_price) || 0);
        const lineTotal = Number(item.subtotal);
        const hasLineTotal = item.subtotal !== null && item.subtotal !== undefined && item.subtotal !== "";
        return total + (hasLineTotal && Number.isFinite(lineTotal) && lineTotal >= 0
            ? lineTotal
            : unitPrice * quantity);
    }, 0);
    const shippingFeeValue = Number(order.shipping_fee);
    const hasShippingFee = Boolean(order.demo_checkout) &&
        order.shipping_fee !== null && order.shipping_fee !== undefined && order.shipping_fee !== "" &&
        Number.isFinite(shippingFeeValue) && shippingFeeValue >= 0;
    const shippingFee = hasShippingFee ? shippingFeeValue : 0;
    const totalAmountValue = Number(order.total_amount);
    const hasTotalAmount = order.total_amount !== null &&
        order.total_amount !== undefined && order.total_amount !== "";
    const totalAmount = hasTotalAmount && Number.isFinite(totalAmountValue) && totalAmountValue >= 0
        ? totalAmountValue
        : productTotal + shippingFee;
    const actualPaid = order.demo_payment_result
        ? 0
        : order.payment_status === "paid"
            ? totalAmount
            : 0;
    const remainingAmount = Math.max(0, totalAmount - actualPaid);
    const currentStatus = adminStatusLabels[order.status] || order.status;
    const paymentLabel = order.research_payment === "completed" ? "Đã thanh toán mô phỏng" : adminPaymentLabels[order.payment_status] || order.payment_status;
    const paymentAttemptStatusLabels = {
        PAYMENT_PENDING: "Đang chờ xử lý",
        PAYMENT_AUTH_FAILED: "Xác thực ngân hàng chưa thành công",
        PAYMENT_FAILED: "Thanh toán không thành công",
        PAYMENT_CANCELLED: "Khách hàng đã hủy",
        PAYMENT_EXPIRED: "Đã hết hạn",
        PAYMENT_PROCESSING: "Đang xử lý",
        PAYMENT_SUCCEEDED: "Đã xác nhận",
        UNDER_REVIEW: "Đang được cửa hàng kiểm tra",
        UNKNOWN: "Chưa xác định"
    };
    const paymentMethod = order.payment_method === "simulation" ||
        order.payment_method === "credit_card_demo"
        ? "Phương thức thanh toán cũ"
        : order.payment_method === "stripe_card" ? "Credit / Debit Card"
        : order.payment_method === "vnpay"
            ? "Thanh toán qua VNPAY"
        : order.payment_method === "bank_transfer"
            ? "Chuyển khoản ngân hàng thủ công"
            : order.payment_method === "cod"
                ? "Thanh toán khi nhận hàng (COD)"
                : "Chưa cập nhật";
    const shippingMethod = order.demo_checkout
        ? getDemoShippingMethod(order.shipping_method)
        : null;
    const shippingName = shippingMethod?.name || "Chưa cập nhật";
    const shippingEstimate = showEstimatedDelivery
        ? shippingMethod?.estimate || "Chưa cập nhật"
        : "";
    const latestUpdate = latestSavedOrderUpdate(order);
    const customerEmail = order.shipping_details?.email || order.user_email || (!isAdmin ? currentUser?.email : "");
    const orderCode = order.id !== null && order.id !== undefined &&
        Number.isSafeInteger(Number(order.id))
        ? `#${Number(order.id)}`
        : "Chưa cập nhật";

    return `
        <div class="order-information">
            <header class="order-information-hero">
                <div>
                    <span class="eyebrow">Thông tin đơn hàng</span>
                    <h2>Đơn hàng ${escapeHTML(orderCode)}</h2>
                </div>
                <div class="order-information-hero-total">
                    <span>Tổng thanh toán</span>
                    <strong>${escapeHTML(formatPrice(totalAmount))}</strong>
                </div>
            </header>

            ${order.payment_method === "bank_transfer" && order.checkout_gate === "ready" &&
                order.status !== "cancelled" && order.payment_status === "unpaid"
                ? '<p class="checkout-security-notice" role="status">Đã nhận đơn chuyển khoản. Đơn vẫn chưa thanh toán cho đến khi cửa hàng đối soát và xác nhận nhận tiền.</p>'
                : ""}
            <section class="order-info-card order-overview-card">
                <h3><i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#receipt"></use></svg></i> Tổng quan đơn hàng</h3>
                <dl class="order-overview-grid">
                    ${renderOrderInfoField("Ngày đặt hàng", formatOrderDateOnly(order.created_at))}
                    ${renderOrderInfoField("Giờ đặt hàng", formatOrderTimeOnly(order.created_at))}
                    ${renderOrderInfoField(
                        "Ngày cập nhật gần nhất",
                        latestUpdate ? formatOrderDate(latestUpdate) : "Chưa cập nhật"
                    )}
                    ${renderOrderInfoField("Trạng thái hiện tại", currentStatus, "order-info-status")}
                    ${renderOrderInfoField("Tổng số sản phẩm", `${totalQuantity} sản phẩm`)}
                </dl>
            </section>

            ${order.status && (!isAdmin || canProcessOrder(order))
                ? `<section class="order-info-card order-tracking-card">
                    <div class="order-info-card-heading">
                        <h3><i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#truck"></use></svg></i> Tiến trình giao hàng</h3>
                        ${order.demo_checkout
                            ? '<span class="virtual-tracking-label">Theo dõi đơn hàng</span>'
                            : ""}
                    </div>
                    ${order.virtual_tracking_code
                        ? `<p class="order-tracking-code">${escapeHTML(order.virtual_tracking_code)}</p>`
                        : ""}
                    ${isAdmin ? renderVirtualTrackingTimeline(order) : buyerProgress(order)}
                    ${order.status === "cancelled"
                        ? `<p class="customer-cancelled-message">Đơn hàng đã được hủy.</p>`
                        : ""}
                    <div class="order-status-history">
                        <h4>Lịch sử cập nhật</h4>
                        ${renderOrderStatusHistory(order)}
                    </div>
                </section>`
                : ""}

            <div class="order-information-grid">
                <div class="order-information-column">
                    <section class="order-info-card">
                        <h3><i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#user"></use></svg></i> Thông tin người nhận</h3>
                        <dl class="order-info-fields">
                            ${renderOrderInfoField("Họ tên người nhận", order.recipient_name)}
                            ${renderOrderInfoField("Số điện thoại", order.recipient_phone)}
                            ${renderOrderInfoField("Email", customerEmail)}
                            ${renderOrderInfoField("Tỉnh / thành phố", "")}
                            ${renderOrderInfoField("Quận / huyện", "")}
                            ${renderOrderInfoField("Phường / xã", "")}
                            ${renderOrderInfoField("Địa chỉ cụ thể", order.shipping_address, "order-info-field-wide")}
                            ${renderOrderInfoField("Ghi chú giao hàng", order.note, "order-info-field-wide")}
                        </dl>
                    </section>

                    <section class="order-info-card order-products-card">
                        <h3><i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#box"></use></svg></i> Sản phẩm trong đơn</h3>
                        ${items.length
                            ? items.map(item => {
                                const quantity = Math.max(0, Number(item.quantity) || 0);
                                const unitPrice = Math.max(0, Number(item.unit_price) || 0);
                                const lineTotalValue = Number(item.subtotal);
                                const hasLineTotal = item.subtotal !== null &&
                                    item.subtotal !== undefined && item.subtotal !== "";
                                const lineTotal = hasLineTotal &&
                                    Number.isFinite(lineTotalValue) && lineTotalValue >= 0
                                    ? lineTotalValue
                                    : unitPrice * quantity;
                                return `
                                    <article class="order-product-row">
                                        ${renderProductImage(
                                            item.product_id,
                                            item.product_name,
                                            "order-product-image",
                                            item.product_image || ""
                                        )}
                                        <div class="order-product-content">
                                            <div class="order-product-heading">
                                                <div>
                                                    <h4>${item.product_id
                                                        ? `<a href="product.html?id=${encodeURIComponent(Number(item.product_id))}">${escapeHTML(item.product_name || "Sản phẩm")}</a>`
                                                        : escapeHTML(item.product_name || "Sản phẩm")}</h4>
                                                    <p>Mã sản phẩm: ${item.product_id
                                                        ? `#${Number(item.product_id)}`
                                                        : "Chưa cập nhật"}</p>
                                                </div>
                                                <strong>${escapeHTML(formatPrice(lineTotal))}</strong>
                                            </div>
                                            <dl class="order-product-facts">
                                                ${renderOrderInfoField("Phân loại", "")}
                                                ${renderOrderInfoField("Đơn giá", formatPrice(unitPrice))}
                                                ${renderOrderInfoField("Số lượng", String(quantity))}
                                                ${renderOrderInfoField("Giảm giá", "")}
                                            </dl>
                                        </div>
                                    </article>
                                `;
                            }).join("")
                            : `<p class="order-info-empty">Chưa cập nhật sản phẩm.</p>`}
                    </section>
                </div>

                <div class="order-information-column">
                    <section class="order-info-card">
                        <h3><i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#card"></use></svg></i> Thông tin thanh toán</h3>
                        <dl class="order-info-fields">
                            ${renderOrderInfoField("Phương thức thanh toán", paymentMethod)}
                            ${renderOrderInfoField("Trạng thái thanh toán", paymentLabel)}
                            ${order.vnpay_transaction
                                ? renderOrderInfoField(
                                    "Trạng thái giao dịch",
                                    paymentAttemptStatusLabels[order.vnpay_transaction.payment_state] ||
                                        "Chưa cập nhật"
                                )
                                : ""}
                            ${renderOrderInfoField("Thời gian thanh toán", "")}
                            ${renderOrderInfoField("Số tiền thanh toán", formatPrice(totalAmount))}
                            ${renderOrderInfoField("Số tiền đã thanh toán thực tế", formatPrice(actualPaid))}
                        </dl>
                        ${isAdmin && order.demo_payment_result
                            ? `<p class="demo-payment-badge">Đơn lịch sử không ghi nhận khoản thanh toán thật.</p>`
                            : ""}
                        <p class="order-info-security-note">Thông tin thanh toán không được thu thập hoặc lưu trong đơn hàng.</p>
                    </section>

                    <section class="order-info-card">
                        <h3><i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#truck"></use></svg></i> Thông tin giao hàng</h3>
                        <dl class="order-info-fields">
                            ${renderOrderInfoField("Phương thức giao hàng", shippingName)}
                            ${renderOrderInfoField(
                                "Phí vận chuyển",
                                hasShippingFee ? formatPrice(shippingFee) : "Chưa cập nhật"
                            )}
                            ${renderOrderInfoField("Đơn vị vận chuyển", "")}
                            ${renderOrderInfoField(
                                "Mã theo dõi đơn hàng",
                                order.virtual_tracking_code || ""
                            )}
                            ${renderOrderInfoField("Địa chỉ giao hàng", order.shipping_address, "order-info-field-wide")}
                            ${showEstimatedDelivery
                                ? renderOrderInfoField("Thời gian dự kiến", shippingEstimate, "order-info-field-wide")
                                : ""}
                        </dl>
                    </section>

                    <section class="order-info-card order-price-summary">
                        <h3><i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#receipt"></use></svg></i> Tổng kết chi phí</h3>
                        <dl class="order-price-lines">
                            ${renderOrderInfoField("Tổng tiền sản phẩm", formatPrice(productTotal))}
                            ${renderOrderInfoField("Tổng số lượng", `${totalQuantity} sản phẩm`)}
                            ${renderOrderInfoField("Giảm giá sản phẩm", "")}
                            ${renderOrderInfoField("Mã giảm giá", "")}
                            ${renderOrderInfoField("Số tiền giảm", "")}
                            ${renderOrderInfoField(
                                "Phí vận chuyển",
                                hasShippingFee ? formatPrice(shippingFee) : "Chưa cập nhật"
                            )}
                            ${renderOrderInfoField("Phụ phí", "")}
                            ${renderOrderInfoField("Tổng thanh toán", formatPrice(totalAmount), "order-price-final")}
                            ${renderOrderInfoField("Số tiền đã thanh toán thực tế", formatPrice(actualPaid))}
                            ${!isAdmin && order.research_payment === "completed" ? "" : renderOrderInfoField("Số tiền còn lại", formatPrice(remainingAmount), "order-price-remaining")}
                        </dl>
                    </section>
                </div>
            </div>

            ${adminActions
                ? `<section class="order-info-card order-admin-actions">
                    <h3><i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#shield"></use></svg></i> Thao tác quản trị</h3>
                    ${adminActions}
                </section>`
                : ""}
        </div>
    `;
}

function canProcessOrder(order) {
    return !order.checkout_denied && order.checkout_review_status !== "pending" &&
        order.checkout_authentication_status !== "required" &&
        (!["vnpay","stripe_card","bank_transfer"].includes(order.payment_method) || receiptAvailable(order));
}

function renderCustomerOrderDetail(order, { orderPlaced = false } = {}) {
    const vnpayTransaction = order.vnpay_transaction;
    const confirmationBanner = orderPlaced && canProcessOrder(order) &&
        (!["vnpay","stripe_card"].includes(order.payment_method) || order.payment_status === "paid")
        ? `<div class="order-confirmation-banner" role="status">
            <i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#check"></use></svg></i>
            <div>
                <strong>Đặt hàng thành công · Mã đơn #${Number(order.id)}</strong>
                <span>${order.payment_method === "vnpay" && order.payment_status === "paid"
                    ? vnpayTransaction?.payment_state === "UNDER_REVIEW"
                        ? order.checkout_review_status === "approved"
                            ? "Thanh toán đã được VNPAY xác nhận và cửa hàng đã hoàn tất kiểm tra."
                            : "Thanh toán đã được VNPAY xác nhận và đang chờ cửa hàng kiểm tra."
                        : "Thanh toán đã được VNPAY xác nhận."
                    : order.payment_method === "vnpay"
                        ? "Đơn hàng và giỏ hàng được giữ trong khi chờ xác nhận thanh toán."
                    : separateCheckoutGate(order)
                    ? "Đơn hàng đang chờ xác thực giao dịch trước khi tiếp tục thanh toán."
                    : order.checkout_review_status === "pending"
                        ? "Đơn hàng đang chờ cửa hàng kiểm duyệt trước khi tiếp tục."
                        : order.demo_payment_result === "DEMO_SUCCESS"
                        ? "Đơn lịch sử này không ghi nhận khoản thanh toán thật."
                    : "Thông tin người nhận, sản phẩm và tổng thanh toán được hiển thị bên dưới."}</span>
                ${order.virtual_tracking_code
                    ? `<span>Mã theo dõi · ${escapeHTML(order.virtual_tracking_code)}</span>`
                    : ""}
            </div>
        </div>`
        : "";
    const checkoutSecurityNotice = separateCheckoutGate(order)
        ? `<section class="checkout-security-notice" aria-labelledby="checkout-security-title">
            <h3 id="checkout-security-title">Xác thực bảo mật</h3>
            <p>Đơn hàng chưa thể thanh toán trước khi xác thực giao dịch hoàn tất.</p>
        </section>`
        : order.checkout_review_status === "pending"
            ? `<p class="checkout-security-notice" role="status">Đơn hàng đang chờ Admin kiểm duyệt. Bạn sẽ thấy cập nhật tại mục đơn hàng của tôi.</p>`
            : order.checkout_denied
                ? `<p class="checkout-security-notice" role="status">Đơn hàng không thể tiếp tục thanh toán theo chính sách bảo mật. Vui lòng liên hệ cửa hàng để được hỗ trợ.</p>`
            : "";
    const paymentStateNotice = order.payment_method !== "vnpay" || !vnpayTransaction
        ? ""
        : vnpayTransaction.failure_category === "authentication_failed"
            ? `<p class="checkout-security-notice" role="status">Thẻ không được xác minh. Vui lòng kiểm tra lại thông tin hoặc sử dụng phương thức thanh toán khác. Sản phẩm của bạn vẫn được giữ trong giỏ hàng.</p>`
            : vnpayTransaction.failure_category === "customer_cancelled"
                ? `<p class="checkout-security-notice" role="status">Bạn đã hủy thanh toán. Sản phẩm của bạn vẫn được giữ trong giỏ hàng.</p>`
                : vnpayTransaction.failure_category === "payment_declined"
                    ? `<p class="checkout-security-notice" role="status">Giao dịch chưa hoàn tất. Hãy thử phương thức thanh toán khác; sản phẩm vẫn được giữ trong giỏ hàng.</p>`
                    : vnpayTransaction.payment_state === "PAYMENT_PROCESSING"
                        ? `<p class="checkout-security-notice" role="status">VNPAY đang xử lý giao dịch. Không tạo lượt thanh toán mới; hãy làm mới trạng thái đơn hàng sau ít phút.</p>`
                        : vnpayTransaction.payment_state === "UNDER_REVIEW" &&
                            order.checkout_review_status === "pending"
                            ? `<p class="checkout-security-notice" role="status">Thanh toán đang được cửa hàng kiểm tra. Đơn hàng chưa được xử lý tiếp.</p>`
                            : "";
    document.getElementById("customer-order-detail").innerHTML = `
        ${confirmationBanner}
        ${checkoutSecurityNotice}
        ${paymentStateNotice}
        ${renderOrderInformation(order)}
        <div class="customer-invoice-actions">
            ${!receiptAvailable(order) && order.status !== "cancelled" && order.payment_status === "unpaid" &&
                (["vnpay","stripe_card"].includes(order.payment_method) || separateCheckoutGate(order)) &&
                !order.checkout_denied && order.checkout_review_status !== "pending" &&
                vnpayTransaction?.payment_state !== "PAYMENT_PROCESSING"
                ? `<button type="button" class="secondary-button" data-resume-checkout="${Number(order.id)}">
                    Tiếp tục Checkout
                </button>`
                : ""}
            ${order.payment_method === "vnpay" && order.payment_status === "unpaid" &&
                vnpayTransaction?.status === "PENDING"
                ? `<button type="button" class="secondary-button" data-refresh-customer-order="${Number(order.id)}">Kiểm tra trạng thái thanh toán</button>`
                : ""}
            ${order.status === "pending" && order.research_payment !== "completed" &&
                !(order.payment_method === "vnpay" && order.payment_status !== "unpaid")
                && !(order.payment_method === "vnpay" && vnpayTransaction?.status === "PENDING")
                ? `<button type="button" class="customer-cancel-order" data-cancel-order="${Number(order.id)}">
                    Hủy đơn hàng
                </button>`
                : ""}
            <button type="button" class="secondary-button" data-customer-order-track="${Number(order.id)}">
                Theo dõi đơn hàng
            </button>
            <button type="button" class="customer-print-invoice">
                <i class="shop-icon" aria-hidden="true"><svg focusable="false"><use href="assets/images/store-icons.svg#print"></use></svg></i> In hóa đơn
            </button>
        </div>
    `;
}

async function openCustomerOrder(orderId, { orderPlaced = false } = {}) {
    try {
        const order = await customerApiRequest(`/api/orders/${orderId}`);
        currentCustomerOrder = order;
        if (currentUser &&
            window.HOANGDZCheckoutIdempotency.getOrderId(currentUser.id) === Number(order.id) &&
            order.payment_status === "paid") {
            removePurchasedItemsFromCart(order.items);
            window.HOANGDZCheckoutIdempotency.clear(currentUser.id);
        } else if (currentUser && order.payment_method === "vnpay" &&
            (order.vnpay_transaction?.status === "FAILED" ||
                (order.vnpay_transaction?.status === "PENDING" &&
                    Date.parse(order.vnpay_transaction.expires_at) <= Date.now()))) {
            window.HOANGDZCheckoutIdempotency.clearPaymentKey(currentUser.id, Number(order.id));
        }
        renderCustomerOrderDetail(order, { orderPlaced });
        customerOrderModal.classList.add("open");
        return order;
    } catch (error) {
        console.error("Lỗi tải chi tiết đơn hàng:", error);
        showToast(orderPlaced
            ? `Đơn #${Number(orderId)} đã được tạo nhưng không thể tải chi tiết: ${error.message || "lỗi không xác định"}`
            : error.message || "Không thể tải chi tiết đơn hàng.");
        return null;
    }
}

document.getElementById("tracking-lookup-form").addEventListener("submit", async event => {
    event.preventDefault();
    const email = document.getElementById("tracking-email-input").value.trim();
    const trackingCode = document.getElementById("tracking-code-input").value.trim().toUpperCase();
    const lookupError = "Không tìm thấy đơn hàng. Kiểm tra email và mã đơn hàng.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        !/^HDZ-[A-F0-9]{32}$/.test(trackingCode)) {
        trackingLookupResult.innerHTML = `
            <p class="customer-orders-message tracking-error">${lookupError}</p>
        `;
        return;
    }

    const submitButton = event.target.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    trackingLookupResult.innerHTML = `
        <p class="customer-orders-message" role="status">Đang tra cứu đơn hàng...</p>
    `;
    try {
        const response = await fetch(apiUrl("/api/orders/tracking/lookup"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, tracking_code: trackingCode })
        });
        const result = await response.json();
        if (!response.ok) {
            if (response.status === 404) throw new Error(lookupError);
            throw new Error(getApiErrorMessage(result.detail));
        }
        trackingLookupResult.innerHTML = renderTrackingOrder(result, { guest: true });
    } catch (error) {
        trackingLookupResult.innerHTML = `
            <p class="customer-orders-message tracking-error">
                ${escapeHTML(error.message || "Không thể tra cứu đơn hàng.")}
            </p>
        `;
    } finally {
        submitButton.disabled = false;
    }
});

const customerOrdersToggle = document.getElementById("customer-orders-toggle");
const customerOrdersMenu = document.getElementById("customer-orders-menu");

function setCustomerOrdersMenuOpen(open) {
    customerOrdersToggle.setAttribute("aria-expanded", String(open));
    customerOrdersMenu.hidden = !open;
}

customerOrdersToggle.addEventListener("click", () => {
    setCustomerOrdersMenuOpen(customerOrdersMenu.hidden);
});

customerOrdersMenu.querySelectorAll("a").forEach(link => {
    link.addEventListener("click", () => setCustomerOrdersMenuOpen(false));
});

document.addEventListener("click", event => {
    if (!customerOrdersMenu.contains(event.target) &&
        !customerOrdersToggle.contains(event.target)) {
        setCustomerOrdersMenuOpen(false);
    }
});

document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !customerOrdersMenu.hidden) {
        setCustomerOrdersMenuOpen(false);
        customerOrdersToggle.focus();
    }
});

document.getElementById("customer-route-login").addEventListener("click", () => {
    openCustomerAccount("orders", "login");
});

document.getElementById("customer-route-register").addEventListener("click", () => {
    openCustomerAccount("orders", "register");
});

accountToggle.addEventListener("click", async () => {
    const access = await refreshCurrentUser();

    if (access === "authorized") {
        openCustomerAccount("profile");
    } else if (access === "login") {
        openCustomerAccount("profile", "login");
    }
});

document.getElementById("customer-login-close").addEventListener("click", () => {
    closeCustomerAccount();
});

customerLoginModal.addEventListener("click", event => {
    if (event.target === customerLoginModal) {
        closeCustomerAccount();
        return;
    }

    const passwordToggle = event.target.closest("[data-password-target]");
    if (passwordToggle) {
        const passwordInput = document.getElementById(
            passwordToggle.dataset.passwordTarget
        );
        const showPassword = passwordInput.type === "password";
        passwordInput.type = showPassword ? "text" : "password";
        passwordToggle.textContent = showPassword ? "Ẩn" : "Hiện";
        passwordToggle.setAttribute(
            "aria-label",
            showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"
        );
    }
});

document.querySelectorAll(".account-tab").forEach(tab => {
    tab.addEventListener("click", () => {
        setAccountAuthMode(tab.dataset.authMode);
    });
});

document.getElementById("customer-login-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.target;
    const submitButton = form.querySelector('button[type="submit"]');
    const errorElement = document.getElementById("customer-login-error");
    errorElement.textContent = "";
    errorElement.classList.remove("success");
    submitButton.disabled = true;

    try {
        const formData = new FormData(form);
        const response = await fetch(apiUrl("/api/auth/login"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: String(formData.get("email") || "").trim(),
                password: String(formData.get("password") || "")
            })
        });
        const result = await response.json();

        if (!response.ok) {
            throw new Error(getApiErrorMessage(result.detail));
        }

        if (!result.access_token || !result.user) {
            throw new Error("Backend không trả về thông tin đăng nhập hợp lệ.");
        }

        accessToken = result.access_token;
        localStorage.setItem("hoangdz_token", accessToken);
        localStorage.setItem("hoangdz_user", JSON.stringify(result.user));
        form.reset();
        await finishCustomerAuthentication();
    } catch (error) {
        console.error("Lỗi đăng nhập tài khoản:", error);
        errorElement.textContent = error.message || "Không thể đăng nhập.";
    } finally {
        submitButton.disabled = false;
    }
});

document.getElementById("customer-register-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.target;
    const submitButton = form.querySelector('button[type="submit"]');
    const errorElement = document.getElementById("customer-register-error");
    errorElement.textContent = "";
    errorElement.classList.remove("success");
    submitButton.disabled = true;

    try {
        const formData = new FormData(form);
        const password = String(formData.get("password") || "");
        const confirmPassword = String(formData.get("confirm_password") || "");

        if (password !== confirmPassword) {
            throw new Error("Mật khẩu xác nhận không khớp.");
        }

        const email = String(formData.get("email") || "").trim();
        const fullName = accountFullNameFromFormData(formData, form);
        const response = await fetch(apiUrl("/api/auth/register"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                full_name: fullName,
                email,
                phone: String(formData.get("phone") || "").trim() || null,
                password
            })
        });
        const result = await response.json();

        if (!response.ok) {
            throw new Error(getApiErrorMessage(result.detail));
        }

        form.reset();
        document.querySelector('#customer-login-form [name="email"]').value = email;
        setAccountAuthMode("login");
        const loginMessage = document.getElementById("customer-login-error");
        loginMessage.textContent = "Tạo tài khoản thành công. Vui lòng đăng nhập.";
        loginMessage.classList.add("success");
    } catch (error) {
        console.error("Lỗi tạo tài khoản:", error);
        errorElement.textContent = error.message || "Không thể tạo tài khoản.";
    } finally {
        submitButton.disabled = false;
    }
});

document.getElementById("account-profile-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.target;
    const submitButton = form.querySelector('button[type="submit"]');
    const message = document.getElementById("account-profile-message");
    message.textContent = "";
    message.classList.remove("success");
    submitButton.disabled = true;

    try {
        const formData = new FormData(form);
        const result = await customerApiRequest("/api/auth/me", {
            method: "PUT",
            body: JSON.stringify({
                full_name: accountFullNameFromFormData(formData, form),
                phone: String(formData.get("phone") || "").trim() || null,
                address: String(formData.get("address") || "").trim() || null
            })
        });
        currentUser = result;
        localStorage.setItem("hoangdz_user", JSON.stringify(result));
        updateAccountToggle();
        showAccountProfile();
        const successMessage = document.getElementById("account-profile-message");
        successMessage.textContent = "Đã cập nhật thông tin tài khoản.";
        successMessage.classList.add("success");
    } catch (error) {
        console.error("Lỗi cập nhật thông tin tài khoản:", error);
        message.textContent = error.message || "Không thể cập nhật thông tin.";
    } finally {
        submitButton.disabled = false;
    }
});

document.getElementById("account-password-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.target;
    const submitButton = form.querySelector('button[type="submit"]');
    const message = document.getElementById("account-password-message");
    message.textContent = "";
    message.classList.remove("success");
    submitButton.disabled = true;

    try {
        const formData = new FormData(form);
        const newPassword = String(formData.get("new_password") || "");
        const confirmPassword = String(formData.get("confirm_password") || "");

        if (newPassword !== confirmPassword) {
            throw new Error("Mật khẩu mới xác nhận không khớp.");
        }

        await customerApiRequest("/api/auth/password", {
            method: "PATCH",
            body: JSON.stringify({
                current_password: String(formData.get("current_password") || ""),
                new_password: newPassword
            })
        });
        form.reset();
        clearAccessToken();
        document.getElementById("account-profile-view").hidden = true;
        document.getElementById("account-auth-view").hidden = false;
        setAccountAuthMode("login");
        closeCustomerAccount();
        showToast("Đổi mật khẩu thành công. Vui lòng đăng nhập lại.");
    } catch (error) {
        console.error("Lỗi đổi mật khẩu:", error);
        message.textContent = error.message || "Không thể đổi mật khẩu.";
    } finally {
        submitButton.disabled = false;
    }
});

document.getElementById("account-logout").addEventListener("click", logout);

document.getElementById("customer-orders-refresh").addEventListener("click", refreshCustomerOrders);

document.getElementById("customer-orders-filters").addEventListener("submit", event => {
    event.preventDefault();
    customerOrdersPage = 1;
    refreshCustomerOrders();
});

document.getElementById("customer-status-filter").addEventListener("change", () => {
    customerOrdersPage = 1;
    refreshCustomerOrders();
});

document.getElementById("customer-page-prev").addEventListener("click", () => {
    if (customerOrdersPage > 1) {
        customerOrdersPage--;
        refreshCustomerOrders();
    }
});

document.getElementById("customer-page-next").addEventListener("click", () => {
    customerOrdersPage++;
    refreshCustomerOrders();
});

customerOrdersList.addEventListener("click", event => {
    const detailButton = event.target.closest("[data-customer-order-detail]");
    const trackingButton = event.target.closest("[data-customer-order-track]");
    if (detailButton) {
        location.hash = `order-details/${Number(detailButton.dataset.customerOrderDetail)}`;
    } else if (trackingButton) {
        location.hash = `tracking/${Number(trackingButton.dataset.customerOrderTrack)}`;
    }
});

document.getElementById("customer-page-content").addEventListener("click", event => {
    const trackingButton = event.target.closest("[data-customer-order-track]");
    const backButton = event.target.closest("[data-customer-route-back]");
    if (trackingButton) {
        location.hash = `tracking/${Number(trackingButton.dataset.customerOrderTrack)}`;
    } else if (backButton?.dataset.customerRouteBack === "history") {
        location.hash = "history";
    }
});

document.getElementById("customer-order-close").addEventListener("click", () => {
    customerOrderModal.classList.remove("open");
});

customerOrderModal.addEventListener("click", event => {
    if (event.target === customerOrderModal) {
        customerOrderModal.classList.remove("open");
    }
});

document.getElementById("customer-order-detail").addEventListener("click", async event => {
    const trackingButton = event.target.closest("[data-customer-order-track]");
    if (trackingButton) {
        customerOrderModal.classList.remove("open");
        location.hash = `tracking/${Number(trackingButton.dataset.customerOrderTrack)}`;
        return;
    }

    const resumeCheckoutButton = event.target.closest("[data-resume-checkout]");
    if (resumeCheckoutButton) {
        const orderId = Number(resumeCheckoutButton.dataset.resumeCheckout);
        if (!currentUser || !Number.isSafeInteger(orderId) || orderId <= 0) return;
        window.HOANGDZCheckoutIdempotency.setOrderId(currentUser.id, orderId);
        requestedCheckoutOrderId = orderId;
        customerOrderModal.classList.remove("open");
        if (window.location.hash === "#checkout") {
            await enterCheckoutRoute();
        } else {
            window.location.hash = "checkout";
        }
        return;
    }

    const refreshPaymentButton = event.target.closest("[data-refresh-customer-order]");
    if (refreshPaymentButton) {
        refreshPaymentButton.disabled = true;
        await openCustomerOrder(Number(refreshPaymentButton.dataset.refreshCustomerOrder));
        return;
    }

    const printButton = event.target.closest(".customer-print-invoice");
    if (printButton) {
        window.print();
        return;
    }

    const cancelButton = event.target.closest("[data-cancel-order]");
    if (!cancelButton || !currentCustomerOrder) {
        return;
    }

    if (!window.confirm(`Bạn có chắc muốn hủy đơn hàng #${currentCustomerOrder.id}?`)) {
        return;
    }

    cancelButton.disabled = true;
    try {
        await customerApiRequest(
            `/api/orders/${currentCustomerOrder.id}/cancel`,
            {
                method: "PATCH",
                body: JSON.stringify({ reason: "" })
            }
        );
        showToast("Đã hủy đơn hàng.");
        await Promise.all([
            openCustomerOrder(currentCustomerOrder.id),
            refreshCustomerOrders()
        ]);
    } catch (error) {
        console.error("Lỗi hủy đơn hàng:", error);
        showToast(error.message || "Không thể hủy đơn hàng.");
        cancelButton.disabled = false;
    }
});


// ==========================================
// 22. QUAN LY DON HANG (ADMIN)
// ==========================================

const adminStatusLabels = {
    pending: "Chờ xác nhận",
    confirmed: "Đã xác nhận",
    preparing: "Đang chuẩn bị hàng",
    shipping: "Đang giao",
    delivered: "Đã giao",
    cancelled: "Đã hủy"
};

const adminPaymentLabels = {
    unpaid: "Chưa thanh toán",
    paid: "Đã thanh toán",
    refunded: "Đã hoàn tiền"
};

const adminStatusTransitions = {
    pending: ["confirmed", "cancelled"],
    confirmed: ["preparing", "cancelled"],
    preparing: ["shipping", "cancelled"],
    shipping: ["delivered", "cancelled"],
    delivered: [],
    cancelled: []
};

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[character]);
}

function getProductImageRecord(productId) {
    const records = IMAGE_MANIFEST.products || {};
    return records[String(Number(productId))] || null;
}

function renderProductImage(productId, productName, className = "", productImagePath = "") {
    const numericId = Number(productId);
    const entry = getProductImageRecord(numericId);
    const imagePath = entry
        ? entry.imagePath
        : productImagePath || DEFAULT_IMAGE_FALLBACK;
    const altSuffix = entry && entry.imageType === "placeholder"
        ? " - ảnh minh họa"
        : "";
    const classAttribute = className
        ? ` class="${escapeHTML(className)}"`
        : "";
    const idAttribute = Number.isInteger(numericId) && numericId > 0
        ? String(numericId)
        : "";

    return `
        <img${classAttribute}
            data-product-image="true"
            data-product-image-id="${idAttribute}"
            src="${escapeHTML(imagePath)}"
            alt="${escapeHTML(`${productName || "Sản phẩm"}${altSuffix}`)}"
            loading="lazy"
        >
    `;
}

function renderBrandLabel(brand) {
    const label = brand || "Chưa xác định";
    const logo = (IMAGE_MANIFEST.brands || {})[label];
    const logoImage = logo
        ? `<img class="product-brand-logo" data-brand-logo="true" src="${escapeHTML(logo.path)}" alt="" aria-hidden="true">`
        : "";

    return `${logoImage}${escapeHTML(label)}`;
}

function renderImageCredits() {
    const creditsContainer = document.getElementById("image-credits");
    const records = Object.values(IMAGE_MANIFEST.products || {})
        .filter(record => record.attributionRequired && record.attributionText);

    if (!creditsContainer || records.length === 0) return;

    creditsContainer.innerHTML = records.map(record => `
        <p>
            Ảnh ${escapeHTML(record.productName)} (${escapeHTML(record.imageVariant || "model")}) —
            <a href="${escapeHTML(record.sourcePageUrl)}" target="_blank" rel="noopener noreferrer">
                ${escapeHTML(record.attributionName || record.imageOwner || "Tác giả")} / Wikimedia Commons
            </a>,
            <a href="${escapeHTML(record.licenseUrl)}" target="_blank" rel="noopener noreferrer">
                ${escapeHTML(record.license)}
            </a>.
            Đã chuyển sang WebP; ảnh PNG nguồn được lưu nội bộ.
        </p>
    `).join("");
    creditsContainer.hidden = false;
}

renderImageCredits();

document.addEventListener("error", event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement)) return;

    if (image.dataset.brandLogo) {
        image.hidden = true;
        return;
    }

    if (image.dataset.productImage !== "true" || image.dataset.imageFallback === "true") {
        return;
    }

    const entry = getProductImageRecord(image.dataset.productImageId);
    image.dataset.imageFallback = "true";
    image.src = entry ? entry.fallbackPath : DEFAULT_IMAGE_FALLBACK;
}, true);

function formatOrderDate(value) {
    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
        return "—";
    }

    return new Intl.DateTimeFormat("vi-VN", {
        dateStyle: "medium",
        timeStyle: "short"
    }).format(date);
}

function clearAccessToken() {
    savedCards.signOut();
    localStorage.removeItem("hoangdz_token");
    localStorage.removeItem("hoangdz_user");
    accessToken = null;
    currentUser = null;
    resumedCheckoutOrder = null;
    updateAccountToggle();
}

async function checkAdminAccess() {
    if (!accessToken) {
        return "login";
    }

    try {
        const response = await fetch(apiUrl("/api/auth/me"), {
            headers: {
                "Authorization": `Bearer ${accessToken}`
            }
        });

        if (response.status === 401) {
            clearAccessToken();
            return "login";
        }

        const result = await response.json();

        if (!response.ok) {
            throw new Error(getApiErrorMessage(result.detail));
        }

        currentUser = result;
        localStorage.setItem("hoangdz_user", JSON.stringify(result));
        updateAccountToggle();

        if (result.role !== "admin") {
            return "denied";
        }

        return "authorized";
    } catch (error) {
        console.error("Không thể xác thực quyền quản trị:", error);
        showToast(error.message || "Không thể kết nối Backend!");
        return "error";
    }
}

async function adminApiRequest(path, options = {}) {
    const headers = {
        ...(options.headers || {}),
        "Authorization": `Bearer ${accessToken}`
    };

    if (options.body) {
        headers["Content-Type"] = "application/json";
    }

    const response = await fetch(apiUrl(path), {
        ...options,
        headers
    });

    let result = {};
    try {
        result = await response.json();
    } catch (error) {
        if (response.ok) {
            throw new Error("Backend trả về dữ liệu không hợp lệ.");
        }
    }

    if (response.status === 401) {
        clearAccessToken();
        adminOrdersSection.hidden = true;
        throw new Error("Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.");
    }

    if (!response.ok) {
        throw new Error(getApiErrorMessage(result.detail));
    }

    return result;
}

async function loadAdminSummary() {
    const summary = await adminApiRequest("/api/orders/admin/summary");

    document.getElementById("admin-stat-total").textContent =
        Number(summary.total_orders || 0).toLocaleString("vi-VN");
    document.getElementById("admin-stat-pending").textContent =
        Number(summary.pending_orders || 0).toLocaleString("vi-VN");
    document.getElementById("admin-stat-active").textContent =
        Number(summary.active_orders || 0).toLocaleString("vi-VN");
    document.getElementById("admin-stat-delivered").textContent =
        Number(summary.delivered_orders || 0).toLocaleString("vi-VN");
    document.getElementById("admin-stat-revenue").textContent =
        formatPrice(summary.revenue_total || 0);
}

async function loadAdminOrders() {
    adminOrdersBody.innerHTML = `
        <tr><td colspan="7" class="admin-table-message">Đang tải đơn hàng...</td></tr>
    `;

    const params = new URLSearchParams({
        page: String(adminOrdersPage),
        page_size: String(adminOrdersPageSize)
    });
    const search = document.getElementById("admin-order-search").value.trim();
    const statusFilter = document.getElementById("admin-status-filter").value;
    const paymentFilter = document.getElementById("admin-payment-filter").value;

    if (search) params.set("search", search);
    if (statusFilter) params.set("status_filter", statusFilter);
    if (paymentFilter) params.set("payment_status_filter", paymentFilter);

    const result = await adminApiRequest(
        `/api/orders/admin/all?${params.toString()}`
    );

    if (result.orders.length === 0) {
        adminOrdersBody.innerHTML = `
            <tr><td colspan="7" class="admin-table-message">
                Không tìm thấy đơn hàng phù hợp.
            </td></tr>
        `;
    } else {
        adminOrdersBody.innerHTML = result.orders.map(order => {
            const statusLabel = adminStatusLabels[order.status] || order.status;
            const statusValue = order.status;
            const paymentLabel = adminPaymentLabels[order.payment_status] || order.payment_status;

            return `
                <tr>
                    <td><span class="admin-order-id">#${Number(order.id)}</span></td>
                    <td>
                        <span class="admin-customer-name">${escapeHTML(order.recipient_name)}</span>
                        <span class="admin-customer-email">${escapeHTML(order.user_email)}</span>
                    </td>
                    <td>${escapeHTML(formatOrderDate(order.created_at))}</td>
                    <td>
                        <span class="admin-status-badge" data-status="${escapeHTML(order.payment_status)}">
                            ${escapeHTML(paymentLabel)}
                        </span>
                    </td>
                    <td>
                        <span class="admin-status-badge" data-status="${escapeHTML(statusValue)}">
                            ${escapeHTML(statusLabel)}
                        </span>
                    </td>
                    <td class="numeric-cell">${escapeHTML(formatPrice(order.total_amount))}</td>
                    <td>
                        <button class="admin-open-order" type="button" data-order-id="${Number(order.id)}">
                            Chi tiết
                        </button>
                    </td>
                </tr>
            `;
        }).join("");
    }

    const totalPages = Number(result.total_pages || 0);
    const start = result.total === 0 ? 0 : (result.page - 1) * result.page_size + 1;
    const end = Math.min(result.page * result.page_size, result.total);

    document.getElementById("admin-page-summary").textContent =
        `${start}–${end} / ${Number(result.total).toLocaleString("vi-VN")} đơn hàng`;
    document.getElementById("admin-page-prev").disabled = result.page <= 1;
    document.getElementById("admin-page-next").disabled =
        totalPages === 0 || result.page >= totalPages;
}

async function loadAdminProducts() {
    adminProductsBody.innerHTML = `
        <tr><td colspan="7" class="admin-table-message">Đang tải sản phẩm...</td></tr>
    `;

    const params = new URLSearchParams({
        page: String(adminProductsPage),
        page_size: "20"
    });
    const search = document.getElementById("admin-product-search").value.trim();
    const active = document.getElementById("admin-product-active-filter").value;
    if (search) params.set("search", search);
    if (active) params.set("active", active);

    try {
        const result = await adminApiRequest(`/api/admin/products?${params.toString()}`);
        adminProductsTotalPages = Number(result.total_pages || 0);
        adminProductCache.clear();
        result.items.forEach(product => adminProductCache.set(Number(product.id), product));

        if (result.items.length === 0) {
            adminProductsBody.innerHTML = `
                <tr><td colspan="7" class="admin-table-message">Không tìm thấy sản phẩm.</td></tr>
            `;
        } else {
            adminProductsBody.innerHTML = result.items.map(product => `
                <tr>
                    <td>${Number(product.id)}</td>
                    <td>${escapeHTML(product.name)}</td>
                    <td>${escapeHTML(product.brand)}</td>
                    <td class="numeric-cell">${escapeHTML(formatPrice(product.sale_price || product.price))}</td>
                    <td class="numeric-cell">${Number(product.stock)}</td>
                    <td>
                        <span class="admin-status-badge" data-status="${product.is_active ? "delivered" : "cancelled"}">
                            ${product.is_active ? "Đang hiển thị" : "Đang ẩn"}
                        </span>
                    </td>
                    <td class="admin-management-row-actions">
                        <button class="admin-open-order" type="button" data-admin-product-edit="${Number(product.id)}">Sửa</button>
                        <button class="admin-open-order" type="button" data-admin-product-visibility="${Number(product.id)}" data-active="${Boolean(product.is_active)}">
                            ${product.is_active ? "Ẩn" : "Hiện"}
                        </button>
                    </td>
                </tr>
            `).join("");
        }

        const start = result.total === 0 ? 0 : (result.page - 1) * result.page_size + 1;
        const end = Math.min(result.page * result.page_size, result.total);
        document.getElementById("admin-products-page-summary").textContent =
            `${start}–${end} / ${Number(result.total).toLocaleString("vi-VN")} sản phẩm`;
        document.getElementById("admin-products-page-prev").disabled = result.page <= 1;
        document.getElementById("admin-products-page-next").disabled =
            adminProductsTotalPages === 0 || result.page >= adminProductsTotalPages;
    } catch (error) {
        adminProductsBody.innerHTML = `
            <tr><td colspan="7" class="admin-table-message">${escapeHTML(error.message || "Không thể tải sản phẩm.")}</td></tr>
        `;
        throw error;
    }
}

async function loadAdminCustomers() {
    adminCustomersBody.innerHTML = `
        <tr><td colspan="6" class="admin-table-message">Đang tải khách hàng...</td></tr>
    `;

    const params = new URLSearchParams({
        page: String(adminCustomersPage),
        page_size: "20"
    });
    const search = document.getElementById("admin-customer-search").value.trim();
    if (search) params.set("search", search);

    try {
        const result = await adminApiRequest(`/api/admin/customers?${params.toString()}`);
        adminCustomersTotalPages = Number(result.total_pages || 0);

        if (result.items.length === 0) {
            adminCustomersBody.innerHTML = `
                <tr><td colspan="6" class="admin-table-message">Không tìm thấy khách hàng.</td></tr>
            `;
        } else {
            adminCustomersBody.innerHTML = result.items.map(customer => `
                <tr>
                    <td>${Number(customer.id)}</td>
                    <td>${escapeHTML(customer.full_name)}</td>
                    <td>${escapeHTML(customer.email)}</td>
                    <td>${escapeHTML(customer.phone || "—")}</td>
                    <td class="numeric-cell">${Number(customer.order_count)}</td>
                    <td class="admin-management-row-actions">
                        <button class="admin-open-order" type="button" data-admin-customer-edit="${Number(customer.id)}">Chi tiết / sửa</button>
                    </td>
                </tr>
            `).join("");
        }

        const start = result.total === 0 ? 0 : (result.page - 1) * result.page_size + 1;
        const end = Math.min(result.page * result.page_size, result.total);
        document.getElementById("admin-customers-page-summary").textContent =
            `${start}–${end} / ${Number(result.total).toLocaleString("vi-VN")} khách hàng`;
        document.getElementById("admin-customers-page-prev").disabled = result.page <= 1;
        document.getElementById("admin-customers-page-next").disabled =
            adminCustomersTotalPages === 0 || result.page >= adminCustomersTotalPages;
    } catch (error) {
        adminCustomersBody.innerHTML = `
            <tr><td colspan="6" class="admin-table-message">${escapeHTML(error.message || "Không thể tải khách hàng.")}</td></tr>
        `;
        throw error;
    }
}

function getAnalyticsBucket(timestamp, range) {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Ho_Chi_Minh",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        hourCycle: "h23"
    }).formatToParts(new Date(timestamp));
    const value = type => parts.find(part => part.type === type)?.value || "00";
    const date = `${value("year")}-${value("month")}-${value("day")}`;
    return range === "24h" ? `${date} ${value("hour")}:00` : date;
}

function renderAnalyticsChart(events, range, ordersByPeriod, rangeStart, rangeEnd) {
    const container = document.getElementById("admin-analytics-chart");
    const groups = new Map();
    const emptyGroup = () => ({
        views: 0,
        users: new Set(),
        products: 0,
        searches: 0,
        carts: 0,
        checkouts: 0,
        orders: 0,
        chatbot: 0
    });
    const start = Date.parse(rangeStart);
    const end = Date.parse(rangeEnd);
    const step = range === "24h" ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        for (let timestamp = start; timestamp <= end; timestamp += step) {
            groups.set(getAnalyticsBucket(timestamp, range), emptyGroup());
        }
        groups.set(getAnalyticsBucket(end, range), groups.get(getAnalyticsBucket(end, range)) || emptyGroup());
    }

    events.forEach(event => {
        const key = getAnalyticsBucket(event.timestamp_epoch_ms, range);
        const item = groups.get(key) || emptyGroup();
        item.users.add(event.anonymous_id);
        if (event.event_type === "page_view") item.views++;
        if (event.event_type === "product_view") item.products++;
        if (event.event_type === "search") item.searches++;
        if (event.event_type === "add_to_cart") item.carts++;
        if (event.event_type === "checkout_started") item.checkouts++;
        if (event.event_type === "order_created") item.orders++;
        if (event.event_type === "chatbot_interaction") item.chatbot++;
        groups.set(key, item);
    });

    Object.entries(ordersByPeriod).forEach(([period, count]) => {
        const item = groups.get(period) || emptyGroup();
        item.orders = Number(count);
        groups.set(period, item);
    });

    const entries = [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
    container.replaceChildren();
    if (!entries.length) {
        const empty = document.createElement("p");
        empty.textContent = "Không có hoạt động ghi nhận: 0.";
        container.appendChild(empty);
        return;
    }

    if (!entries.some(([, value]) =>
        value.views || value.users.size || value.products || value.searches ||
        value.carts || value.checkouts || value.orders || value.chatbot
    )) {
        const empty = document.createElement("p");
        empty.textContent = "Không có hoạt động ghi nhận: 0.";
        container.appendChild(empty);
    }

    const namespace = "http://www.w3.org/2000/svg";
    const width = 720;
    const height = 220;
    const padding = { top: 16, right: 12, bottom: 34, left: 28 };
    const plotHeight = height - padding.top - padding.bottom;
    const plotWidth = width - padding.left - padding.right;
    const maxValue = Math.max(1, ...entries.flatMap(([, value]) =>
        [value.views, value.users.size, value.products, value.searches, value.carts,
            value.checkouts, value.orders, value.chatbot]
    ));
    const slot = plotWidth / entries.length;
    const series = [
        ["views", "#2563eb", "Truy cập"],
        ["users", "#0891b2", "Người dùng"],
        ["products", "#7c3aed", "Xem sản phẩm"],
        ["searches", "#4f46e5", "Tìm kiếm"],
        ["carts", "#16a34a", "Thêm giỏ"],
        ["checkouts", "#0f766e", "Checkout"],
        ["orders", "#f97316", "Đơn hàng"],
        ["chatbot", "#db2777", "Chatbot"]
    ];
    const gap = Math.min(1, slot / (series.length * 3));
    const barWidth = Math.max(0.25, Math.min(7, (slot * 0.9 - gap * (series.length - 1)) / series.length));
    const groupWidth = series.length * barWidth + (series.length - 1) * gap;
    const svg = document.createElementNS(namespace, "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Lượt truy cập, người dùng, lượt xem sản phẩm, tìm kiếm, thêm giỏ, checkout, đơn hàng và chatbot theo thời gian");

    entries.forEach(([key, values], index) => {
        const group = document.createElementNS(namespace, "g");
        const x = padding.left + index * slot + (slot - groupWidth) / 2;
        const title = document.createElementNS(namespace, "title");
        title.textContent = `${key}: ${values.views} truy cập, ${values.users.size} người hoạt động, ${values.products} lượt xem sản phẩm, ${values.searches} tìm kiếm, ${values.carts} thêm giỏ, ${values.checkouts} checkout, ${values.orders} đơn, ${values.chatbot} chatbot`;
        group.appendChild(title);
        series.forEach(([property, color], seriesIndex) => {
            const value = property === "users" ? values.users.size : values[property];
            const barHeight = value / maxValue * plotHeight;
            const rect = document.createElementNS(namespace, "rect");
            rect.setAttribute("x", String(x + seriesIndex * (barWidth + gap)));
            rect.setAttribute("y", String(padding.top + plotHeight - barHeight));
            rect.setAttribute("width", String(Math.max(0.25, barWidth)));
            rect.setAttribute("height", String(Math.max(0, barHeight)));
            rect.setAttribute("fill", color);
            group.appendChild(rect);
        });
        if (index % Math.max(1, Math.ceil(entries.length / 8)) === 0) {
            const label = document.createElementNS(namespace, "text");
            label.setAttribute("x", String(x + groupWidth / 2));
            label.setAttribute("text-anchor", "middle");
            label.setAttribute("y", String(height - 8));
            label.textContent = range === "24h" ? key.slice(-5) : key.slice(5);
            svg.appendChild(label);
        }
        svg.appendChild(group);
    });
    container.appendChild(svg);
    const legend = document.createElement("ul");
    legend.className = "admin-analytics-legend";
    series.forEach(([, color, label]) => {
        const item = document.createElement("li");
        const swatch = document.createElement("span");
        swatch.setAttribute("aria-hidden", "true");
        swatch.style.backgroundColor = color;
        item.append(swatch, document.createTextNode(label));
        legend.appendChild(item);
    });
    container.appendChild(legend);
}

function renderAdminAnalytics(range) {
    const count = eventType => analyticsEvents.filter(event => event.event_type === eventType).length;
    const pageViews = count("page_view");
    const productViews = count("product_view");
    const cartAdds = count("add_to_cart");
    const checkouts = count("checkout_started");
    const trackedOrders = count("order_created");
    const visitors = new Set(analyticsEvents.map(event => event.anonymous_id));
    const number = value => Number(value).toLocaleString("vi-VN");
    document.getElementById("analytics-page-views").textContent = number(pageViews);
    document.getElementById("analytics-active-users").textContent = number(visitors.size);
    document.getElementById("analytics-product-views").textContent = number(productViews);
    document.getElementById("analytics-searches").textContent = number(count("search"));
    document.getElementById("analytics-cart-adds").textContent = number(cartAdds);
    document.getElementById("analytics-checkouts").textContent = number(checkouts);
    document.getElementById("analytics-orders").textContent = number(analyticsOrdersTotal);
    document.getElementById("analytics-chatbot").textContent = number(count("chatbot_interaction"));
    document.getElementById("analytics-view-cart-rate").textContent =
        `${productViews ? Math.round(cartAdds / productViews * 100) : 0}%`;
    document.getElementById("analytics-cart-order-rate").textContent =
        `${cartAdds ? Math.round(checkouts / cartAdds * 100) : 0}%`;
    document.getElementById("analytics-checkout-order-rate").textContent =
        `${checkouts ? Math.round(analyticsOrdersTotal / checkouts * 100) : 0}%`;

    const productCounts = new Map();
    const searchCounts = new Map();
    analyticsEvents.forEach(event => {
        if (event.event_type === "product_view" && event.product_id) {
            productCounts.set(event.product_id, (productCounts.get(event.product_id) || 0) + 1);
        }
        if (event.event_type === "search" && event.search_term) {
            searchCounts.set(event.search_term, (searchCounts.get(event.search_term) || 0) + 1);
        }
    });
    const productById = new Map(products.map(product => [Number(product.id), product.name]));
    const productList = document.getElementById("admin-analytics-products");
    const searchList = document.getElementById("admin-analytics-search-terms");
    productList.replaceChildren();
    searchList.replaceChildren();
    const appendRanked = (list, rows, label) => {
        if (!rows.length) {
            const item = document.createElement("li");
            item.textContent = "0 lượt";
            list.appendChild(item);
            return;
        }
        rows.slice(0, 5).forEach(([name, value]) => {
            const item = document.createElement("li");
            item.textContent = `${label(name)} · ${number(value)} lượt`;
            list.appendChild(item);
        });
    };
    appendRanked(
        productList,
        [...productCounts.entries()].sort((left, right) => right[1] - left[1]),
        id => analyticsDataMode === "demo"
            ? `Sản phẩm Demo ${String(Number(id)).padStart(2, "0")}`
            : productById.get(Number(id)) || `Sản phẩm #${Number(id)}`
    );
    appendRanked(
        searchList,
        [...searchCounts.entries()].sort((left, right) => right[1] - left[1]),
        term => term
    );
    document.getElementById("admin-analytics-chart-title").textContent =
        range === "24h" ? "Hoạt động theo giờ (GMT+7)" : "Hoạt động theo ngày (GMT+7)";
    renderAnalyticsChart(
        analyticsEvents,
        range,
        analyticsOrdersByPeriod,
        analyticsRangeStart,
        analyticsRangeEnd
    );
}

async function loadAdminAnalytics({ append = false } = {}) {
    const status = document.getElementById("admin-analytics-status");
    const range = document.getElementById("admin-analytics-range").value;
    const moreButton = document.getElementById("admin-analytics-more");
    if (!append) {
        analyticsEvents = [];
        analyticsCursor = null;
        analyticsOrdersByPeriod = {};
        analyticsOrdersTotal = 0;
        analyticsRangeStart = null;
        analyticsRangeEnd = null;
        analyticsOrdersTruncated = false;
        analyticsDataMode = "production";
        moreButton.hidden = true;
        status.textContent = "Đang tải dữ liệu phân tích…";
        const source = document.getElementById("admin-analytics-source");
        source.textContent = "Đang xác định nguồn dữ liệu…";
        source.hidden = false;
        source.dataset.mode = "loading";
        renderAdminAnalytics(range);
    }
    moreButton.disabled = true;
    try {
        const params = new URLSearchParams({ range });
        if (analyticsCursor) params.set("cursor", analyticsCursor);
        const report = await adminApiRequest(`/api/admin/analytics?${params.toString()}`);
        analyticsEvents = analyticsEvents.concat(report.events || []);
        analyticsCursor = report.next_cursor || null;
        analyticsOrdersTotal = Number(report.orders_total || 0);
        analyticsOrdersByPeriod = report.orders_by_period || {};
        analyticsRangeStart = report.range_start;
        analyticsRangeEnd = report.range_end;
        analyticsOrdersTruncated = Boolean(report.orders_truncated);
        analyticsDataMode = report.data_mode || "production";
        const source = document.getElementById("admin-analytics-source");
        source.hidden = false;
        source.dataset.mode = analyticsDataMode;
        source.textContent = analyticsDataMode === "demo"
            ? "SYNTHETIC DEMO DATA — dữ liệu giả lập, không phải dữ liệu khách hàng."
            : analyticsDataMode === "local"
                ? "LOCAL — dữ liệu R2 cục bộ dùng cho kiểm thử."
                : "PRODUCTION — dữ liệu sự kiện R2 và đơn hàng D1.";
        renderAdminAnalytics(range);
        const statusText = analyticsCursor
            ? `Đã đọc ${numberOfAnalyticsEvents()} sự kiện; còn dữ liệu để tải tiếp.`
            : analyticsDataMode === "demo"
                ? `Đã đọc ${numberOfAnalyticsEvents()} sự kiện tổng hợp và ${analyticsOrdersTotal.toLocaleString("vi-VN")} đơn hàng Demo.`
                : analyticsEvents.length || analyticsOrdersTotal
                ? `Đã đọc ${numberOfAnalyticsEvents()} sự kiện analytics và ${analyticsOrdersTotal.toLocaleString("vi-VN")} đơn hàng từ D1.`
                : "Không có hoạt động ghi nhận: 0.";
        status.textContent = analyticsOrdersTruncated
            ? `${statusText} Biểu đồ đơn hàng bị giới hạn ở 1.000 dòng.`
            : statusText;
        moreButton.hidden = !analyticsCursor;
    } catch (error) {
        status.textContent = error.message || "Không thể tải dữ liệu phân tích.";
        throw error;
    } finally {
        moreButton.disabled = false;
    }
}

function numberOfAnalyticsEvents() {
    return analyticsEvents.length.toLocaleString("vi-VN");
}

function setAdminView(view) {
    const views = {
        orders: {
            panel: document.getElementById("admin-orders-panel"),
            title: "Quản lý đơn hàng",
            description: "Theo dõi, xử lý và cập nhật đơn hàng tại một nơi."
        },
        products: {
            panel: document.getElementById("admin-products-panel"),
            title: "Quản lý sản phẩm & tồn kho",
            description: "Cập nhật danh mục và số lượng tồn kho mà không xóa dữ liệu sản phẩm."
        },
        customers: {
            panel: document.getElementById("admin-customers-panel"),
            title: "Quản lý khách hàng",
            description: "Tra cứu hồ sơ và đơn hàng; chỉ chỉnh sửa thông tin liên hệ."
        },
        analytics: {
            panel: document.getElementById("admin-analytics-panel"),
            title: "Analytics / Thống kê",
            description: "Xem truy cập, tương tác sản phẩm, checkout và chuyển đổi theo thời gian."
        }
    };
    const selected = views[view] ? view : "orders";
    adminCurrentView = selected;

    for (const [viewName, details] of Object.entries(views)) {
        details.panel.hidden = viewName !== selected;
    }
    document.getElementById("admin-view-title").textContent = views[selected].title;
    document.getElementById("admin-view-description").textContent = views[selected].description;
    document.querySelectorAll("[data-admin-view]").forEach(button => {
        const active = button.dataset.adminView === selected;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
    });

    if (selected === "orders") {
        refreshAdminDashboard();
    } else if (selected === "analytics") {
        loadAdminAnalytics().catch(error => {
            console.error("Lỗi tải phân tích quản trị:", error);
        });
    } else {
        const loadView = selected === "products" ? loadAdminProducts : loadAdminCustomers;
        loadView().catch(error => {
            console.error(`Lỗi tải khu vực quản trị ${selected}:`, error);
            showToast(error.message || "Không thể tải dữ liệu quản trị.");
        });
    }
}

async function refreshCurrentAdminView() {
    if (adminCurrentView === "products") {
        await loadAdminProducts();
    } else if (adminCurrentView === "customers") {
        await loadAdminCustomers();
    } else if (adminCurrentView === "analytics") {
        await loadAdminAnalytics();
    } else {
        await refreshAdminDashboard();
    }
}

async function refreshAdminDashboard() {
    try {
        await Promise.all([loadAdminSummary(), loadAdminOrders()]);
    } catch (error) {
        console.error("Lỗi tải dữ liệu quản trị đơn hàng:", error);
        showToast(error.message || "Không thể tải dữ liệu đơn hàng.");
        if (!adminOrdersBody.querySelector(".admin-table-message")) {
            adminOrdersBody.innerHTML = `
                <tr><td colspan="7" class="admin-table-message">
                    Không thể tải đơn hàng. Vui lòng thử làm mới.
                </td></tr>
            `;
        }
    }
}

async function openAdminOrder(orderId) {
    const detail = document.getElementById("admin-order-detail");
    currentAdminOrder = null;
    detail.innerHTML = '<p class="customer-orders-message" role="status">Đang tải chi tiết đơn hàng...</p>';
    adminOrderModal.classList.add("open");
    try {
        const order = await adminApiRequest(`/api/orders/admin/${orderId}`);
        currentAdminOrder = order;
        const isSimulationPayment = Boolean(order.demo_payment_result || order.demo_payment_brand);
        const isVnpayPayment = order.payment_method === "vnpay";
        const allowedStatuses = adminStatusTransitions[order.status] || [];
        const selectableStatuses = [...new Set([order.status, ...allowedStatuses])];
        const allowedDemoPaymentStatuses = {
            unpaid: ["paid"],
            paid: ["refunded"],
            refunded: []
        }[order.payment_status] || [];
        const statusOptions = selectableStatuses.map(value => `
            <option value="${escapeHTML(value)}"
                ${order.status === value ? "selected" : ""}>
                ${escapeHTML(adminStatusLabels[value] || value)}${order.status === value ? " (hiện tại)" : ""}
            </option>
        `).join("");
        const paymentOptions = Object.entries(adminPaymentLabels).map(([value, label]) =>
            `<option value="${value}" ${order.payment_status === value ? "selected" : ""}
                ${isSimulationPayment && order.payment_status !== value ? "disabled" : ""}
                ${isVnpayPayment && order.payment_status !== value ? "disabled" : ""}
                ${order.demo_checkout && !isSimulationPayment && order.payment_status !== value &&
                    !allowedDemoPaymentStatuses.includes(value) ? "disabled" : ""}>
                ${escapeHTML(label)}
            </option>`
        ).join("");
        const adminActions = `
            <div class="admin-order-controls">
                <label>
                    Trạng thái đơn hàng
                    <select id="admin-detail-status">${statusOptions}</select>
                    <button type="button" data-admin-update="status" ${allowedStatuses.length ? "" : "disabled"}>
                        Cập nhật trạng thái
                    </button>
                </label>
                <label>
                    Trạng thái thanh toán
                    <select id="admin-detail-payment">${paymentOptions}</select>
                    <button type="button" data-admin-update="payment"
                        ${isDemoCardPayment || isVnpayPayment ||
                            (order.demo_checkout && !allowedDemoPaymentStatuses.length) ? "disabled" : ""}>
                        Cập nhật thanh toán
                    </button>
                </label>
                ${isVnpayPayment
                    ? '<p class="product-data-note" role="note">Trạng thái VNPAY chỉ được cập nhật bởi IPN đã xác minh.</p>'
                    : ""}
                ${order.status === "shipping" && allowedStatuses.includes("cancelled")
                    ? '<p class="admin-order-cancel-warning" role="note">Hủy đơn đang giao không tự động hoàn tồn kho. Chỉ tiếp tục theo quy trình xử lý đã được xác nhận.</p>'
                    : ""}
                ${isDemoCardPayment
                    ? '<p class="admin-payment-note">Thanh toán thẻ đã mô phỏng; không ghi nhận thu tiền thật.</p>'
                    : ""}
            </div>`;

        detail.innerHTML = renderOrderInformation(order, { isAdmin: true, adminActions });
    } catch (error) {
        console.error("Lỗi tải chi tiết đơn hàng:", error);
        detail.innerHTML = `
            <p class="customer-orders-message tracking-error" role="alert">
                ${escapeHTML(error.message || "Không thể tải chi tiết đơn hàng.")}
            </p>
        `;
        showToast(error.message || "Không thể tải chi tiết đơn hàng.");
    }
}

function openAdminProductForm(product = null) {
    const form = document.getElementById("admin-product-form");
    const editor = document.getElementById("admin-product-editor");
    form.reset();
    document.getElementById("admin-product-error").textContent = "";
    document.getElementById("admin-product-id").value = product ? String(product.id) : "";
    document.getElementById("admin-product-form-title").textContent =
        product ? `Sửa sản phẩm #${product.id}` : "Thêm sản phẩm";

    if (product) {
        document.getElementById("admin-product-name").value = product.name || "";
        document.getElementById("admin-product-brand").value = product.brand || "";
        document.getElementById("admin-product-category").value = product.category || "";
        document.getElementById("admin-product-price").value = String(product.price);
        document.getElementById("admin-product-sale-price").value = product.sale_price ?? "";
        document.getElementById("admin-product-stock").value = String(product.stock);
        document.getElementById("admin-product-is-active").value = String(Boolean(product.is_active));
        document.getElementById("admin-product-badge").value = product.badge || "";
        document.getElementById("admin-product-image").value = product.image || "";
        document.getElementById("admin-product-description").value = product.description || "";
        document.getElementById("admin-product-specifications").value =
            product.specifications ? JSON.stringify(product.specifications, null, 2) : "";
    }

    editor.hidden = false;
    editor.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function openAdminCustomer(customerId) {
    const editor = document.getElementById("admin-customer-editor");
    const errorElement = document.getElementById("admin-customer-error");
    errorElement.textContent = "";

    try {
        const customer = await adminApiRequest(`/api/admin/customers/${customerId}`);
        document.getElementById("admin-customer-id").value = String(customer.id);
        document.getElementById("admin-customer-name").value = customer.full_name || "";
        document.getElementById("admin-customer-phone").value = customer.phone || "";
        document.getElementById("admin-customer-address").value = customer.address || "";

        const orderSummary = document.getElementById("admin-customer-order-summary");
        orderSummary.textContent = customer.orders.length
            ? `Đơn hàng gần đây: ${customer.orders.map(order =>
                `#${order.id} (${order.status}, ${formatPrice(order.total_amount)})`
            ).join(" · ")}`
            : "Khách hàng chưa có đơn hàng.";

        editor.hidden = false;
        editor.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (error) {
        errorElement.textContent = error.message || "Không thể tải thông tin khách hàng.";
        throw error;
    }
}

if (adminOrdersSection && adminLoginModal && adminOrderModal &&
    document.getElementById("admin-orders-toggle")) {
document.getElementById("admin-orders-toggle").addEventListener("click", async () => {
    if (!adminOrdersSection.hidden) {
        adminOrdersSection.hidden = true;
        return;
    }

    const access = await checkAdminAccess();

    if (access === "login") {
        adminLoginModal.classList.add("open");
        return;
    }

    if (access === "denied") {
        showToast("Tài khoản hiện tại không có quyền quản trị.");
        return;
    }

    if (access !== "authorized") {
        return;
    }

    adminOrdersSection.hidden = false;
    adminOrdersSection.scrollIntoView({ behavior: "smooth" });
    setAdminView("orders");
});

document.getElementById("admin-login-close").addEventListener("click", () => {
    adminLoginModal.classList.remove("open");
});

adminLoginModal.addEventListener("click", event => {
    if (event.target === adminLoginModal) {
        adminLoginModal.classList.remove("open");
    }
});

document.getElementById("admin-login-form").addEventListener("submit", async event => {
    event.preventDefault();

    const form = event.target;
    const submitButton = form.querySelector('button[type="submit"]');
    const errorElement = document.getElementById("admin-login-error");
    errorElement.textContent = "";
    submitButton.disabled = true;

    try {
        const formData = new FormData(form);
        const response = await fetch(apiUrl("/api/auth/login"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: String(formData.get("email") || "").trim(),
                password: String(formData.get("password") || "")
            })
        });
        const result = await response.json();

        if (!response.ok) {
            throw new Error(getApiErrorMessage(result.detail));
        }

        if (!result.user || result.user.role !== "admin") {
            throw new Error("Tài khoản này không có quyền quản trị.");
        }

        accessToken = result.access_token;
        localStorage.setItem("hoangdz_token", accessToken);
        localStorage.setItem("hoangdz_user", JSON.stringify(result.user));
        currentUser = result.user;
        updateAccountToggle();
        form.reset();
        adminLoginModal.classList.remove("open");
        adminOrdersSection.hidden = false;
        adminOrdersSection.scrollIntoView({ behavior: "smooth" });
        setAdminView("orders");
    } catch (error) {
        console.error("Lỗi đăng nhập quản trị:", error);
        errorElement.textContent = error.message || "Không thể đăng nhập.";
    } finally {
        submitButton.disabled = false;
    }
});

document.querySelectorAll("[data-admin-view]").forEach(button => {
    button.addEventListener("click", () => setAdminView(button.dataset.adminView));
});

document.getElementById("admin-analytics-range").addEventListener("change", () => {
    loadAdminAnalytics().catch(error => {
        console.error("Lỗi tải phân tích quản trị:", error);
    });
});

document.getElementById("admin-analytics-more").addEventListener("click", () => {
    loadAdminAnalytics({ append: true }).catch(error => {
        console.error("Lỗi tải thêm dữ liệu phân tích:", error);
    });
});

document.getElementById("admin-orders-refresh").addEventListener("click", () => {
    refreshCurrentAdminView().catch(error => {
        console.error("Lỗi làm mới khu vực quản trị:", error);
        showToast(error.message || "Không thể làm mới dữ liệu.");
    });
});

document.getElementById("admin-product-create").addEventListener("click", () => {
    openAdminProductForm();
});

document.getElementById("admin-product-cancel").addEventListener("click", () => {
    document.getElementById("admin-product-editor").hidden = true;
});

document.getElementById("admin-products-filters").addEventListener("submit", event => {
    event.preventDefault();
    adminProductsPage = 1;
    loadAdminProducts().catch(error => {
        console.error("Lỗi tìm sản phẩm quản trị:", error);
        showToast(error.message || "Không thể tìm sản phẩm.");
    });
});

document.getElementById("admin-product-active-filter").addEventListener("change", () => {
    adminProductsPage = 1;
    loadAdminProducts().catch(error => showToast(error.message || "Không thể lọc sản phẩm."));
});

document.getElementById("admin-products-page-prev").addEventListener("click", () => {
    if (adminProductsPage > 1) {
        adminProductsPage--;
        loadAdminProducts().catch(error => showToast(error.message || "Không thể tải trang."));
    }
});

document.getElementById("admin-products-page-next").addEventListener("click", () => {
    if (adminProductsPage < adminProductsTotalPages) {
        adminProductsPage++;
        loadAdminProducts().catch(error => showToast(error.message || "Không thể tải trang."));
    }
});

adminProductsBody.addEventListener("click", async event => {
    const editButton = event.target.closest("[data-admin-product-edit]");
    if (editButton) {
        const product = adminProductCache.get(Number(editButton.dataset.adminProductEdit));
        if (product) {
            openAdminProductForm(product);
        } else {
            showToast("Không tìm thấy sản phẩm trong danh sách hiện tại. Hãy tải lại.");
        }
        return;
    }

    const visibilityButton = event.target.closest("[data-admin-product-visibility]");
    if (!visibilityButton) return;

    visibilityButton.disabled = true;
    try {
        await adminApiRequest(
            `/api/admin/products/${Number(visibilityButton.dataset.adminProductVisibility)}/visibility`,
            {
                method: "PATCH",
                body: JSON.stringify({ is_active: visibilityButton.dataset.active !== "true" })
            }
        );
        await loadAdminProducts();
        await loadProducts();
        showToast("Đã cập nhật trạng thái hiển thị sản phẩm.");
    } catch (error) {
        console.error("Lỗi cập nhật trạng thái sản phẩm:", error);
        showToast(error.message || "Không thể cập nhật sản phẩm.");
    } finally {
        visibilityButton.disabled = false;
    }
});

document.getElementById("admin-product-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitButton = form.querySelector('button[type="submit"]');
    const errorElement = document.getElementById("admin-product-error");
    const productId = document.getElementById("admin-product-id").value;
    errorElement.textContent = "";
    submitButton.disabled = true;

    try {
        const price = Number(document.getElementById("admin-product-price").value);
        const salePriceInput = document.getElementById("admin-product-sale-price").value;
        const stock = Number(document.getElementById("admin-product-stock").value);
        if (!Number.isSafeInteger(price) || price <= 0 ||
            !Number.isSafeInteger(stock) || stock < 0) {
            throw new Error("Giá và tồn kho phải là số nguyên hợp lệ.");
        }
        const salePrice = salePriceInput === "" ? null : Number(salePriceInput);
        if (salePrice !== null && (!Number.isSafeInteger(salePrice) || salePrice <= 0)) {
            throw new Error("Giá khuyến mãi phải là số nguyên dương.");
        }

        const specificationsInput = document.getElementById("admin-product-specifications").value.trim();
        let specifications = null;
        if (specificationsInput) {
            specifications = JSON.parse(specificationsInput);
            if (!specifications || typeof specifications !== "object" || Array.isArray(specifications)) {
                throw new Error("Thông số kỹ thuật phải là một JSON object.");
            }
        }

        const payload = {
            name: document.getElementById("admin-product-name").value.trim(),
            brand: document.getElementById("admin-product-brand").value.trim(),
            category: document.getElementById("admin-product-category").value.trim(),
            price,
            sale_price: salePrice,
            stock,
            is_active: document.getElementById("admin-product-is-active").value === "true",
            badge: document.getElementById("admin-product-badge").value.trim() || null,
            image: document.getElementById("admin-product-image").value.trim() || null,
            description: document.getElementById("admin-product-description").value.trim() || null,
            specifications
        };
        await adminApiRequest(
            productId ? `/api/admin/products/${Number(productId)}` : "/api/admin/products",
            {
                method: productId ? "PUT" : "POST",
                body: JSON.stringify(payload)
            }
        );
        document.getElementById("admin-product-editor").hidden = true;
        await loadAdminProducts();
        await loadProducts();
        showToast(productId ? "Đã cập nhật sản phẩm." : "Đã thêm sản phẩm.");
    } catch (error) {
        console.error("Lỗi lưu sản phẩm:", error);
        errorElement.textContent = error.message || "Không thể lưu sản phẩm.";
    } finally {
        submitButton.disabled = false;
    }
});

document.getElementById("admin-customers-filters").addEventListener("submit", event => {
    event.preventDefault();
    adminCustomersPage = 1;
    loadAdminCustomers().catch(error => {
        console.error("Lỗi tìm khách hàng:", error);
        showToast(error.message || "Không thể tìm khách hàng.");
    });
});

document.getElementById("admin-customers-page-prev").addEventListener("click", () => {
    if (adminCustomersPage > 1) {
        adminCustomersPage--;
        loadAdminCustomers().catch(error => showToast(error.message || "Không thể tải trang."));
    }
});

document.getElementById("admin-customers-page-next").addEventListener("click", () => {
    if (adminCustomersPage < adminCustomersTotalPages) {
        adminCustomersPage++;
        loadAdminCustomers().catch(error => showToast(error.message || "Không thể tải trang."));
    }
});

adminCustomersBody.addEventListener("click", event => {
    const button = event.target.closest("[data-admin-customer-edit]");
    if (button) {
        openAdminCustomer(Number(button.dataset.adminCustomerEdit)).catch(error => {
            console.error("Lỗi mở hồ sơ khách hàng:", error);
        });
    }
});

document.getElementById("admin-customer-cancel").addEventListener("click", () => {
    document.getElementById("admin-customer-editor").hidden = true;
});

document.getElementById("admin-customer-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitButton = form.querySelector('button[type="submit"]');
    const errorElement = document.getElementById("admin-customer-error");
    const customerId = Number(document.getElementById("admin-customer-id").value);
    errorElement.textContent = "";
    submitButton.disabled = true;

    try {
        const updatedCustomer = await adminApiRequest(`/api/admin/customers/${customerId}`, {
            method: "PATCH",
            body: JSON.stringify({
                full_name: document.getElementById("admin-customer-name").value.trim(),
                phone: document.getElementById("admin-customer-phone").value.trim() || null,
                address: document.getElementById("admin-customer-address").value.trim() || null
            })
        });
        document.getElementById("admin-customer-name").value = updatedCustomer.full_name;
        document.getElementById("admin-customer-phone").value = updatedCustomer.phone || "";
        document.getElementById("admin-customer-address").value = updatedCustomer.address || "";
        await loadAdminCustomers();
        showToast("Đã cập nhật thông tin liên hệ khách hàng.");
    } catch (error) {
        console.error("Lỗi cập nhật khách hàng:", error);
        errorElement.textContent = error.message || "Không thể cập nhật khách hàng.";
    } finally {
        submitButton.disabled = false;
    }
});

document.getElementById("admin-orders-filters").addEventListener("submit", event => {
    event.preventDefault();
    adminOrdersPage = 1;
    loadAdminOrders().catch(error => {
        console.error("Lỗi tìm kiếm đơn hàng:", error);
        showToast(error.message || "Không thể tìm đơn hàng.");
    });
});

document.getElementById("admin-status-filter").addEventListener("change", () => {
    adminOrdersPage = 1;
    loadAdminOrders().catch(error => showToast(error.message));
});

document.getElementById("admin-payment-filter").addEventListener("change", () => {
    adminOrdersPage = 1;
    loadAdminOrders().catch(error => showToast(error.message));
});

document.getElementById("admin-page-prev").addEventListener("click", () => {
    if (adminOrdersPage > 1) {
        adminOrdersPage--;
        loadAdminOrders().catch(error => showToast(error.message));
    }
});

document.getElementById("admin-page-next").addEventListener("click", () => {
    adminOrdersPage++;
    loadAdminOrders().catch(error => showToast(error.message));
});

adminOrdersBody.addEventListener("click", event => {
    const button = event.target.closest("[data-order-id]");

    if (button) {
        openAdminOrder(Number(button.dataset.orderId));
    }
});

document.getElementById("admin-order-close").addEventListener("click", () => {
    adminOrderModal.classList.remove("open");
});

adminOrderModal.addEventListener("click", event => {
    if (event.target === adminOrderModal) {
        adminOrderModal.classList.remove("open");
    }
});

document.getElementById("admin-order-detail").addEventListener("click", async event => {
    const button = event.target.closest("[data-admin-update]");

    if (!button || !currentAdminOrder) {
        return;
    }

    const field = button.dataset.adminUpdate;
    const orderId = currentAdminOrder.id;
    const isStatus = field === "status";
    const selectedValue = isStatus
        ? document.getElementById("admin-detail-status").value
        : document.getElementById("admin-detail-payment").value;
    const value = selectedValue;
    const currentValue = isStatus
        ? currentAdminOrder.status
        : currentAdminOrder.payment_status;

    if (!value || value === currentValue) {
        showToast("Trạng thái không thay đổi.");
        return;
    }
    if (isStatus && !window.confirm(
        `Xác nhận chuyển đơn hàng #${orderId} từ "${adminStatusLabels[currentValue] || currentValue}" sang "${adminStatusLabels[value] || value}"?`
    )) {
        return;
    }

    button.disabled = true;

    try {
        await adminApiRequest(
            `/api/orders/admin/${orderId}/${isStatus ? "status" : "payment"}`,
            {
                method: "PATCH",
                body: JSON.stringify(
                    isStatus
                        ? { status: value }
                        : { payment_status: value }
                )
            }
        );

        showToast("Cập nhật đơn hàng thành công.");
        await Promise.all([
            openAdminOrder(orderId),
            loadAdminOrders(),
            loadAdminSummary()
        ]);
    } catch (error) {
        console.error("Lỗi cập nhật đơn hàng:", error);
        showToast(error.message || "Không thể cập nhật đơn hàng.");
        button.disabled = false;
    }
});
}


// ==========================================
// 23. MENU MOBILE
// ==========================================

document.getElementById("menu-toggle").addEventListener("click", () => {
    document.querySelector(".nav-links").classList.toggle("show");
});

document.querySelectorAll(".nav-links a").forEach(link => {
    link.addEventListener("click", () => {
        document.querySelector(".nav-links").classList.remove("show");
    });
});


// ==========================================
// 24. KHOI CHAY WEBSITE
// ==========================================

initializeAnalyticsConsent();
window.addEventListener("hashchange", () => {
    handleApplicationRoute();
    const route = location.hash.slice(1);
    const page = ["home", "products", "orders", "history", "tracking"].includes(route)
        ? route
        : route.startsWith("tracking/") ? "tracking"
            : route.startsWith("order-details/") ? "order-details"
                : "home";
    trackAnalytics("page_view", { page });
});
appReady = Promise.all([
    initializeAuth(),
    loadDemoCheckoutConfig(),
    loadVnpayPaymentConfig(),
    loadProducts(),
    loadStripeAvailability()
]);
appReady.then(async () => {
    if (new URLSearchParams(location.search).has("card_return")) {
        await handleStripeReturn();
    } else if (new URLSearchParams(window.location.search).get("vnpay") === "return") {
        await handleVnpayReturn();
    } else {
        handleApplicationRoute();
    }
}).catch(error => {
    console.error("Không thể khởi tạo ứng dụng:", error);
});

console.log("FraudGuard AI đã khởi chạy.");
