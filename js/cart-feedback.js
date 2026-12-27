// Serialize read-modify-write across tabs on the same storefront origin.
window.updateStoreCart = function (operation) {
    return navigator.locks
        ? navigator.locks.request("hoangdz_cart", operation)
        : operation();
};

// A second click can arrive while this tab is still waiting for the cart lock.
let storeAddPending = false;
window.addStoreCartItem = async function (operation) {
    if (storeAddPending || document.querySelector(".cart-added[open]")) return;
    storeAddPending = true;
    try {
        await window.updateStoreCart(operation);
    } finally {
        storeAddPending = false;
    }
};

document.addEventListener("error", event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) ||
        !image.matches(".cart-added img, #product-main-image, #product-zoomed-image, .product-related-card img")) return;
    const fallback = window.HOANGDZ_IMAGE_MANIFEST?.defaultFallbackPath;
    if (!fallback || image.getAttribute("src") === fallback) image.hidden = true;
    else image.src = fallback;
}, true);
window.showAddedToCart = function (product, quantity, openCart) {
    if (document.querySelector(".cart-added[open]")) return;
    const dialog = document.createElement("dialog");
    dialog.className = "cart-added";
    dialog.setAttribute("aria-labelledby", "cart-added-title");
    dialog.setAttribute("aria-describedby", "cart-added-description");
    dialog.innerHTML = `
        <div class="cart-added-heading">
            <span aria-hidden="true">✓</span>
            <h2 id="cart-added-title">Đã thêm vào giỏ hàng</h2>
            <button type="button" aria-label="Đóng">×</button>
        </div>
        <div id="cart-added-description">
            <img width="76" height="76" alt="">
            <div><p></p><span></span></div>
        </div>
        <div class="cart-added-actions">
            <button type="button" autofocus>Xem giỏ hàng</button>
            <button type="button">Tiếp tục mua sắm</button>
        </div>`;
    const image = dialog.querySelector("img");
    const manifest = window.HOANGDZ_IMAGE_MANIFEST;
    const src = manifest?.products?.[product.id]?.imagePath || manifest?.defaultFallbackPath;
    if (src) image.src = src;
    else image.hidden = true;
    const item = dialog.querySelector("#cart-added-description");
    item.querySelector("p").textContent = product.name;
    const price = Number(product.sale_price || product.price);
    item.querySelector("span").textContent = quantity + " × " + price.toLocaleString("vi-VN") + " ₫";
    const [dismiss, view, shop] = dialog.querySelectorAll("button");
    dismiss.onclick = shop.onclick = () => dialog.close();
    view.onclick = () => {
        dialog.close();
        openCart();
    };
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
};
