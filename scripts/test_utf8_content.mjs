import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mojibakeMarkers = [
    String.fromCharCode(0x43, 0xc3, 0xa1),
    String.fromCharCode(0xc3, 0xa0),
    String.fromCharCode(0xc3, 0xa9),
    String.fromCharCode(0xc3, 0xad),
    String.fromCharCode(0xc3, 0xb3),
    String.fromCharCode(0xc3, 0xba),
    String.fromCharCode(0x74, 0x69, 0xe1, 0xba),
    String.fromCharCode(0xc4, 0x91),
    String.fromCharCode(0xc6, 0xb0),
    String.fromCharCode(0xe1, 0xbb),
    String.fromCharCode(0xc3, 0xb4),
    String.fromCharCode(0xc3, 0xaa),
    String.fromCharCode(0xef, 0xbf, 0xbd),
];
const sourceFiles = [
    "index.html", "product.html", "admin.html", "_headers",
    "js/app.js", "js/product-page.js", "js/admin.js",
    "js/stripe-card.js", "js/saved-cards.js",
    "css/style.css", "css/admin.css", "data/products.json",
    "workers/worker.ts", "workers/chatbot-faq.ts", "functions/_middleware.js",
    "workers/migrations/0008_fraud_assessments.sql",
    "js/cart-feedback.js", "workers/saved-cards.ts", "workers/migrations/0021_saved_cards.sql",
];
const htmlFiles = ["index.html", "product.html", "admin.html"];
const files = [
    ...sourceFiles,
    ...sourceFiles.map(file => resolve("dist", file)),
];
let checked = 0;

for (const file of files) {
    const absolute = resolve(root, file);
    if (!existsSync(absolute)) {
        if (file.startsWith(resolve("dist"))) continue;
        throw new Error(`Missing UTF-8 regression input: ${file}`);
    }

    const bytes = readFileSync(absolute);
    const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (mojibakeMarkers.some(marker => content.includes(marker))) {
        throw new Error(`Mojibake marker found in ${file}`);
    }
    if (htmlFiles.some(name => file === name || file === resolve("dist", name)) &&
        !/<meta\s+charset=["']UTF-8["']/i.test(content)) {
        throw new Error(`${file} must declare UTF-8.`);
    }
    checked += 1;
}

const storefront = readFileSync(resolve(root, "index.html"), "utf8");
for (const label of ["Trang chủ", "Danh mục", "Thương hiệu", "Sản phẩm", "Giới thiệu", "Đơn hàng"]) {
    if (!storefront.includes(label)) throw new Error(`Vietnamese storefront label is missing: ${label}`);
}
for (const removedCheckoutId of [
    "checkout-payment-card",
    "checkout-card-choice",
    "checkout-card-panel"
]) {
    if (storefront.includes(`id="${removedCheckoutId}"`)) {
        throw new Error(`Removed payment control is still present in the checkout: ${removedCheckoutId}`);
    }
}
if (!["VNPAYQR", "VNBANK", "INTCARD"].every(code => storefront.includes(`value="${code}" hidden`)) ||
    !storefront.includes("Thanh toán qua VNPAY") ||
    storefront.includes('value="simulation"')) {
    throw new Error("Checkout must expose hosted VNPAY conditionally and must not expose payment simulation.");
}
const storefrontScript = readFileSync(resolve(root, "js", "app.js"), "utf8");
const cardScript = readFileSync(resolve(root, "js", "stripe-card.js"), "utf8");
if (storefront.includes("research-card-choice") ||
    storefront.includes("research-card-fields") ||
    cardScript.includes("DEMO-VISA") ||
    cardScript.includes("DEMO-MC") ||
    cardScript.includes("00000")) {
    throw new Error("Research 3DS selectors and fixed demo code must not be embedded in storefront JavaScript or HTML.");
}
if (!storefrontScript.includes("Mã theo dõi") || storefrontScript.includes("VIRTUAL TRACKING")) {
    throw new Error("Customer order tracking must use Vietnamese business-facing copy.");
}
if (!storefrontScript.includes("/api/payments/vnpay/status") ||
    !storefrontScript.includes("/api/payments/vnpay/create") ||
    !storefrontScript.includes("sandbox.vnpayment.vn") ||
    storefrontScript.includes("checkout-payment-simulator")) {
    throw new Error("Customer checkout must use the configured hosted gateway and reject local payment simulation.");
}
const launcherPath = resolve(root, "start-local.ps1");
const launcherBytes = readFileSync(launcherPath);
if (launcherBytes[0] !== 0xef || launcherBytes[1] !== 0xbb || launcherBytes[2] !== 0xbf) {
    throw new Error("start-local.ps1 must be UTF-8 with BOM for Windows PowerShell 5.1.");
}
new TextDecoder("utf-8", { fatal: true }).decode(launcherBytes);
if (/admin-orders-toggle|id=["']admin-orders["']|id=["']admin-login-modal["']/.test(storefront)) {
    throw new Error("Admin controls must not appear in the Customer storefront.");
}

console.log(`UTF-8 regression passed for ${checked} source/build files and storefront labels.`);
