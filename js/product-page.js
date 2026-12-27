(function () {
    "use strict";

    const state = document.getElementById("product-page-state");
    const detail = document.getElementById("product-detail-page");
    const formatPrice = value => `${new Intl.NumberFormat("vi-VN").format(value)}₫`;
    const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[character]);
    const categories = {
        phone: "Điện thoại / Máy tính bảng",
        laptop: "Laptop",
        audio: "Âm thanh",
        accessory: "Phụ kiện"
    };

    function productImage(product) {
        const manifest = window.HOANGDZ_IMAGE_MANIFEST || {};
        const record = (manifest.products || {})[String(product.id)];
        return record ? record.imagePath : product.image || manifest.defaultFallbackPath || "";
    }

    function specificationsMarkup(specifications) {
        if (!specifications || typeof specifications !== "object" || Array.isArray(specifications)) {
            return "<p>Thông số kỹ thuật đang được cập nhật.</p>";
        }
        const entries = Object.entries(specifications);
        if (!entries.length) return "<p>Thông số kỹ thuật đang được cập nhật.</p>";
        return entries.map(([name, value]) => `
            <div class="product-specification-row">
                <dt>${escapeHTML(name.replace(/_/g, " "))}</dt>
                <dd>${escapeHTML(value)}</dd>
            </div>
        `).join("");
    }

    function renderRelatedCard(product) {
        const price = product.sale_price && product.sale_price > 0 && product.sale_price < product.price
            ? product.sale_price
            : product.price;
        return `
            <a class="product-related-card" href="product.html?id=${encodeURIComponent(product.id)}">
                <img src="${escapeHTML(productImage(product))}" alt="${escapeHTML(product.name)}" loading="lazy">
                <span>${escapeHTML(product.brand || "Chưa xác định")}</span>
                <strong>${escapeHTML(product.name)}</strong>
                <b>${escapeHTML(formatPrice(price))}</b>
            </a>
        `;
    }

    function updateCart(product, buyNow) {
        const input = document.getElementById("product-quantity");
        const quantity = input.valueAsNumber;
        const status = document.getElementById("product-cart-status");
        function invalid(message) {
            status.textContent = message;
            input.setAttribute("aria-invalid", "true");
            input.focus();
        }
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > Number(input.max)) {
            return invalid(`Vui lòng nhập số lượng từ 1 đến ${input.max}.`);
        }
        let cart;
        try {
            cart = JSON.parse(localStorage.getItem("hoangdz_cart") || "[]");
        } catch {
            document.getElementById("product-cart-status").textContent =
                "Không thể đọc giỏ hàng hiện có. Hãy tải lại trang trước khi tiếp tục.";
            return;
        }
        if (!Array.isArray(cart)) {
            document.getElementById("product-cart-status").textContent =
                "Dữ liệu giỏ hàng không hợp lệ. Hãy tải lại trang trước khi tiếp tục.";
            return;
        }
        const existing = cart.find(item => Number(item.id) === product.id);
        const count = Number(existing?.quantity || 0);
        if (count + quantity > Number(input.max)) {
            return invalid(`Giỏ đã có ${count} sản phẩm. Mỗi đơn được mua tối đa ${input.max} sản phẩm này.`);
        }
        if (existing) {
            existing.quantity = count + quantity;
        } else {
            cart.push({ id: product.id, quantity });
        }
        try {
            localStorage.setItem("hoangdz_cart", JSON.stringify(cart));
        } catch {
            status.textContent = "Không lưu được giỏ hàng. Hãy kiểm tra quyền lưu trữ trên trình duyệt.";
            return;
        }
        input.removeAttribute("aria-invalid");
        status.textContent = "";
        if (buyNow) {
            window.location.assign(`index.html#checkout`);
            return;
        }
        window.showAddedToCart(product, quantity, () => window.location.assign("index.html#cart"));
    }

    async function readCatalogProduct(canonicalProduct) {
        const apiBase = window.HOANGDZ_API_BASE_URL || "";
        if (!apiBase) return canonicalProduct;
        try {
            const response = await fetch(`${apiBase}/api/products`, { cache: "no-store", signal: AbortSignal.timeout(10000) });
            if (!response.ok) return canonicalProduct;
            const liveProducts = await response.json();
            if (!Array.isArray(liveProducts)) return canonicalProduct;
            const live = liveProducts.find(item => Number(item.id) === canonicalProduct.id);
            if (!live || live.name !== canonicalProduct.name || live.brand !== canonicalProduct.brand ||
                Number(live.price) !== Number(canonicalProduct.price)) {
                return canonicalProduct;
            }
            return { ...canonicalProduct, stock: Number(live.stock) };
        } catch {
            return canonicalProduct;
        }
    }

    function showNotFound() {
        state.textContent = "Không tìm thấy sản phẩm trong catalog FraudGuard AI.";
        state.classList.add("is-error");
        document.title = "Không tìm thấy sản phẩm | FraudGuard AI";
    }

    function renderProduct(product, catalog) {
        const imagePath = productImage(product);
        const salePrice = Number(product.sale_price);
        const hasSale = Number.isFinite(salePrice) && salePrice > 0 && salePrice < Number(product.price);
        const displayPrice = hasSale ? salePrice : Number(product.price);
        const stock = Number.isFinite(Number(product.stock)) ? Math.max(0, Number(product.stock)) : 0;
        const title = String(product.name);
        document.title = `${title} | FraudGuard AI`;
        state.hidden = true;
        detail.hidden = false;
        document.getElementById("product-breadcrumb").innerHTML = `
            <a href="index.html">Trang chủ</a>
            <span aria-hidden="true">/</span>
            <a href="index.html#products">${escapeHTML(categories[product.category] || "Sản phẩm")}</a>
            <span aria-hidden="true">/</span>
            <span aria-current="page">${escapeHTML(title)}</span>
        `;
        document.getElementById("product-category").textContent = categories[product.category] || "Sản phẩm";
        document.getElementById("product-brand").textContent = product.brand || "Chưa xác định";
        document.getElementById("product-name").textContent = title;
        document.getElementById("product-code").textContent = `Mã sản phẩm #${product.id}`;
        document.getElementById("product-price").textContent = formatPrice(displayPrice);
        const originalPrice = document.getElementById("product-original-price");
        originalPrice.hidden = !hasSale;
        originalPrice.textContent = hasSale ? formatPrice(Number(product.price)) : "";
        const badge = document.getElementById("product-sale-badge");
        badge.hidden = !hasSale;
        badge.textContent = hasSale
            ? `Giảm ${Math.round((1 - salePrice / Number(product.price)) * 100)}%`
            : "";
        const stockLabel = document.getElementById("product-stock");
        stockLabel.textContent = stock > 0 ? `Còn hàng · ${stock} sản phẩm` : "Tạm hết hàng";
        stockLabel.classList.toggle("out-of-stock", stock === 0);
        document.getElementById("product-description").textContent =
            product.description || "Thông tin sản phẩm đang được cập nhật.";
        document.getElementById("product-full-description").textContent =
            product.description || "Thông tin sản phẩm đang được cập nhật.";

        const mainImage = document.getElementById("product-main-image");
        mainImage.src = imagePath;
        mainImage.alt = title;
        document.getElementById("product-zoomed-image").src = imagePath;
        document.getElementById("product-zoomed-image").alt = title;
        document.getElementById("product-specifications").innerHTML =
            specificationsMarkup(product.specifications);

        const quantityInput = document.getElementById("product-quantity");
        quantityInput.max = String(Math.max(1, Math.min(100, stock)));
        quantityInput.disabled = stock === 0;
        const addButton = document.getElementById("product-add-to-cart");
        const buyButton = document.getElementById("product-buy-now");
        addButton.disabled = stock === 0;
        buyButton.disabled = stock === 0;
        quantityInput.addEventListener("input", () => {
            quantityInput.removeAttribute("aria-invalid");
            document.getElementById("product-cart-status").textContent = "";
        });
        const add = buyNow => window.addStoreCartItem(() => updateCart(product, buyNow));
        addButton.addEventListener("click", () => add(false));
        buyButton.addEventListener("click", () => add(true));

        const relatedByBrand = catalog.filter(item =>
            item.id !== product.id && item.brand === product.brand).slice(0, 4);
        const relatedSimilar = catalog.filter(item =>
            item.id !== product.id && item.category === product.category).slice(0, 4);
        for (const [sectionId, listId, items] of [
            ["product-same-brand-section", "product-same-brand", relatedByBrand],
            ["product-similar-section", "product-similar", relatedSimilar]
        ]) {
            const section = document.getElementById(sectionId);
            section.hidden = items.length === 0;
            document.getElementById(listId).innerHTML = items.map(renderRelatedCard).join("");
        }
    }

    async function initialize() {
        const productId = Number(new URLSearchParams(window.location.search).get("id"));
        if (!Number.isSafeInteger(productId) || productId <= 0) {
            showNotFound();
            return;
        }
        try {
            const response = await fetch("data/products.json", { cache: "no-cache", signal: AbortSignal.timeout(10000) });
            if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
            const catalog = await response.json();
            if (!Array.isArray(catalog)) throw new Error("Catalog format is invalid.");
            const canonicalProduct = catalog.find(item => Number(item.id) === productId);
            if (!canonicalProduct) {
                showNotFound();
                return;
            }
            const product = await readCatalogProduct(canonicalProduct);
            if (!Number.isFinite(Number(product.stock)) || Number(product.stock) < 0) {
                product.stock = Number(canonicalProduct.stock) || 0;
            }
            renderProduct(product, catalog);
        } catch (error) {
            console.error("Could not load product catalog.", error);
            state.textContent = "Không thể tải dữ liệu sản phẩm. Vui lòng thử tải lại trang.";
            state.classList.add("is-error");
        }
    }

    document.getElementById("product-image-zoom").addEventListener("click", () => {
        const dialog = document.getElementById("product-image-dialog");
        if (!dialog.open) dialog.showModal();
    });

    initialize();
})();
