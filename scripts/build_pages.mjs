import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputArgument = process.argv[2] || "dist";
const outputDirectory = resolve(projectRoot, outputArgument);
const expectedEntries = new Set(["_headers", "index.html", "admin.html", "product.html", "assets", "css", "js", "data"]);
const forbiddenOutputRoots = ["assets", "backend", "css", "data", "js"];
const sourceEntries = ["_headers", "index.html", "admin.html", "product.html", "assets", "css", "js", "data"];

function isWithin(parent, candidate) {
    const pathFromParent = relative(parent, candidate);
    return pathFromParent === "" || (
        pathFromParent !== ".." &&
        !pathFromParent.startsWith(`..${sep}`) &&
        !isAbsolute(pathFromParent)
    );
}

if (outputDirectory === projectRoot || isWithin(outputDirectory, projectRoot) ||
    forbiddenOutputRoots.some(name => isWithin(resolve(projectRoot, name), outputDirectory))) {
    throw new Error("Pages output must be a separate folder such as dist/, never a source folder.");
}

if (existsSync(outputDirectory)) {
    const unexpectedEntries = readdirSync(outputDirectory)
        .filter(name => !expectedEntries.has(name));
    if (unexpectedEntries.length) {
        throw new Error(
            `Pages output contains unexpected entries: ${unexpectedEntries.join(", ")}. ` +
            "Choose a clean output folder so private files cannot be published."
        );
    }
}

for (const entry of sourceEntries) {
    const sourcePath = resolve(projectRoot, entry);
    if (!existsSync(sourcePath)) {
        throw new Error(`Required Pages source is missing: ${sourcePath}`);
    }
}

mkdirSync(outputDirectory, { recursive: true });
for (const entry of sourceEntries) {
    cpSync(resolve(projectRoot, entry), resolve(outputDirectory, entry), {
        recursive: true,
        force: true,
    });
}

const builtIndex = readFileSync(resolve(outputDirectory, "index.html"), "utf8");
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
];
for (const [name, content] of [
    ["index.html", builtIndex],
    ["product.html", readFileSync(resolve(outputDirectory, "product.html"), "utf8")],
    ["admin.html", readFileSync(resolve(outputDirectory, "admin.html"), "utf8")],
]) {
    if (!/<meta\s+charset=["']UTF-8["']/i.test(content) ||
        content.includes("\uFFFD") ||
        mojibakeMarkers.some(marker => content.includes(marker))) {
        throw new Error(`${name} must contain valid UTF-8 Vietnamese text and declare UTF-8.`);
    }
}
if ([
    'id="demo-card-number"',
    'id="demo-cardholder"',
    'id="demo-card-expiry"',
    'id="checkout-payment-card"',
].some(field => builtIndex.includes(field))) {
    throw new Error("Storefront checkout must not collect payment card data.");
}
if (![
    'id="stripe-cardholder-name"',
    'id="stripe-card-number"',
    'id="stripe-card-expiry"',
    'id="stripe-card-cvc"',
].every(field => builtIndex.includes(field)) || builtIndex.includes('id="stripe-payment-element"')) {
    throw new Error("Checkout must provide separate Stripe Elements fields without a generic payment dropdown.");
}
if (!["VNPAYQR", "VNBANK", "INTCARD"].every(code =>
    builtIndex.includes(`value="${code}" hidden`) && builtIndex.includes(`value="${code}"`)) ||
    builtIndex.includes('value="simulation"')) {
    throw new Error("Storefront must offer only the conditionally enabled hosted VNPAY option, not a simulator.");
}
const configScriptPosition = builtIndex.indexOf('<script src="js/config.js"></script>');
const checkoutScriptPosition = builtIndex.indexOf('<script src="js/checkout-idempotency.js"></script>');
const appScriptPosition = builtIndex.search(/<script src="js\/app\.js(?:\?[^"]*)?"><\/script>/);
if (configScriptPosition < 0 || checkoutScriptPosition < 0 || appScriptPosition < 0 ||
    configScriptPosition >= checkoutScriptPosition || checkoutScriptPosition >= appScriptPosition) {
    throw new Error("Pages must load configuration and checkout idempotency before js/app.js.");
}
const builtProductPage = readFileSync(resolve(outputDirectory, "product.html"), "utf8");
if (!builtProductPage.includes('<script src="js/product-page.js"></script>') ||
    !builtProductPage.includes('<script src="js/config.js"></script>')) {
    throw new Error("Product detail page must load API configuration before its page script.");
}

const browserConfig = readFileSync(resolve(outputDirectory, "js", "config.js"), "utf8");
const securityHeaders = readFileSync(resolve(outputDirectory, "_headers"), "utf8");
for (const requiredHeader of [
    "X-Content-Type-Options: nosniff",
    "Referrer-Policy: strict-origin-when-cross-origin",
    "X-Frame-Options: DENY",
    "Permissions-Policy: camera=(), microphone=(), geolocation=()",
    "Content-Type: text/html; charset=utf-8",
    "Content-Type: text/javascript; charset=utf-8",
    "Content-Type: text/css; charset=utf-8",
]) {
    if (!securityHeaders.includes(requiredHeader)) {
        throw new Error(`Pages security header is missing: ${requiredHeader}`);
    }
}

function browserConfigFor(hostname) {
    const sandbox = { window: { location: { hostname } } };
    runInNewContext(browserConfig, sandbox);
    return sandbox.window;
}
function apiBaseFor(hostname) {
    return browserConfigFor(hostname).HOANGDZ_API_BASE_URL;
}
function analyticsModeFor(hostname) {
    return browserConfigFor(hostname).HOANGDZ_ANALYTICS_MODE;
}
if (apiBaseFor("hoangdzstore.pages.dev") !==
    "https://hoangdz-store-api.hoangdz0283.workers.dev") {
    throw new Error("Public Pages must use the production Worker API URL.");
}
if (analyticsModeFor("hoangdzstore.pages.dev") !== "production") {
    throw new Error("Public Pages must use production analytics mode.");
}
if (apiBaseFor("hoangdzstore-dev.pages.dev") !==
    "https://hoangdz-store-api-dev.hoangdz0283.workers.dev") {
    throw new Error("DEV Pages must use the DEV Worker API URL.");
}
if (analyticsModeFor("hoangdzstore-dev.pages.dev") !== "demo") {
    throw new Error("DEV Pages must not submit visitor analytics events.");
}
if (apiBaseFor("0314a60a.hoangdzstore-dev.pages.dev") !==
    "https://hoangdz-store-api-dev.hoangdz0283.workers.dev") {
    throw new Error("DEV Pages deployments must use the DEV Worker API URL.");
}
if (analyticsModeFor("0314a60a.hoangdzstore-dev.pages.dev") !== "demo") {
    throw new Error("DEV Pages deployments must not submit visitor analytics events.");
}
if (apiBaseFor("localhost") !== "http://127.0.0.1:8787" ||
    apiBaseFor("127.0.0.1") !== "http://127.0.0.1:8787") {
    throw new Error("Local Pages previews must use the local demo Worker API.");
}
if (analyticsModeFor("localhost") !== "demo") {
    throw new Error("Local demo Pages must not submit visitor analytics events.");
}
for (const previewHost of [
    "branch.hoangdzstore.pages.dev",
    "unrecognized.pages.dev",
    "evil-hoangdzstore-dev.pages.dev",
]) {
    if (apiBaseFor(previewHost) !== "") {
        throw new Error(`Unconfigured Pages preview host must not call an API: ${previewHost}`);
    }
    if (analyticsModeFor(previewHost) !== "disabled") {
        throw new Error(`Unconfigured Pages preview host must not submit analytics events: ${previewHost}`);
    }
}

function assertNoEnvironmentFiles(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const entryPath = resolve(directory, entry.name);
        if (/^\.env(?:\.|$)/i.test(entry.name)) {
            throw new Error(`Environment files must not be published: ${entryPath}`);
        }
        if (entry.isDirectory()) assertNoEnvironmentFiles(entryPath);
    }
}

assertNoEnvironmentFiles(outputDirectory);

const catalogPath = resolve(outputDirectory, "data", "products.json");
const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
if (!Array.isArray(catalog)) {
    throw new Error("data/products.json must contain an array.");
}
const publicProductFields = new Set([
    "id",
    "name",
    "brand",
    "category",
    "description",
    "price",
    "sale_price",
    "image",
    "badge",
    "stock",
    "specifications",
    "is_active",
]);
const publicSpecificationFields = new Set([
    "accessory",
    "aspect_ratio",
    "audio",
    "battery",
    "battery_life",
    "brand",
    "camera",
    "case_size_and_connectivity",
    "charging_standard_and_power",
    "chip",
    "codec",
    "color",
    "connectivity",
    "connectivity_and_audio_features",
    "cover_display",
    "display",
    "display_size",
    "display_size_and_storage",
    "generation",
    "graphics",
    "memory",
    "memory_and_storage",
    "model",
    "model_and_generation",
    "noise_control",
    "operating_system",
    "output",
    "ports",
    "processor",
    "refresh_rate",
    "response_time",
    "storage",
    "sync",
    "water_resistance",
    "weight",
]);

function assertLocalFile(root, value, description) {
    if (typeof value !== "string" || !value.trim() ||
        /^[a-z][a-z\d+.-]*:/i.test(value) ||
        value.startsWith("/") || value.includes("\\") ||
        value.split("/").includes("..")) {
        throw new Error(`${description} is not a safe site-relative path.`);
    }
    const filePath = resolve(root, value);
    let currentDirectory = root;
    let exactCaseExists = true;
    for (const component of value.split("/")) {
        if (!readdirSync(currentDirectory).includes(component)) {
            exactCaseExists = false;
            break;
        }
        currentDirectory = resolve(currentDirectory, component);
    }
    if (!isWithin(root, filePath) || !existsSync(filePath) ||
        !statSync(filePath).isFile() || !exactCaseExists) {
        throw new Error(`${description} does not exist in Pages output: ${value}`);
    }
}

const productIds = new Set();
for (const product of catalog) {
    if (!product || !Number.isSafeInteger(product.id) || productIds.has(product.id)) {
        throw new Error("Product catalog contains an invalid or duplicate ID.");
    }
    if (Object.keys(product).some(field => !publicProductFields.has(field)) ||
        [...publicProductFields].some(field => !(field in product))) {
        throw new Error(`Product #${product.id} contains an invalid public data schema.`);
    }
    if (!product.specifications || typeof product.specifications !== "object" ||
        Array.isArray(product.specifications) ||
        Object.entries(product.specifications).some(([field, value]) =>
            !publicSpecificationFields.has(field) ||
            (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") ||
            (typeof value === "string" && value.length > 500) ||
            (typeof value === "number" && !Number.isFinite(value))
        )) {
        throw new Error(`Product #${product.id} contains invalid public specifications.`);
    }
    productIds.add(product.id);
    if (!product.image.startsWith("assets/images/")) {
        throw new Error(`Product #${product.id} image must be under assets/images/.`);
    }
    assertLocalFile(outputDirectory, product.image, `Product #${product.id} image`);
}

function listFiles(directory, relativeDirectory = "") {
    const absolutePath = resolve(directory, relativeDirectory);
    if (statSync(absolutePath).isFile()) {
        return [relativeDirectory.replace(/\\/g, "/")];
    }
    return readdirSync(absolutePath, { withFileTypes: true })
        .flatMap(entry => {
            const childPath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
            return entry.isDirectory()
                ? listFiles(directory, childPath)
                : [childPath.replace(/\\/g, "/")];
        });
}

const sourceFiles = new Set(sourceEntries.flatMap(entry => listFiles(projectRoot, entry)));
const outputFiles = new Set(listFiles(outputDirectory));
const staleFiles = [...outputFiles].filter(file => !sourceFiles.has(file));
const missingFiles = [...sourceFiles].filter(file => !outputFiles.has(file));
if (staleFiles.length || missingFiles.length) {
    throw new Error(
        `Pages output does not match source files. Stale: ${staleFiles.join(", ") || "none"}; ` +
        `missing: ${missingFiles.join(", ") || "none"}.`
    );
}

const manifestPath = resolve(outputDirectory, "assets", "images", "manifest.js");
const manifestSource = readFileSync(manifestPath, "utf8");
const manifestPrefix = "window.HOANGDZ_IMAGE_MANIFEST =";
if (!manifestSource.startsWith(manifestPrefix)) {
    throw new Error("Image manifest has an unexpected format.");
}
const manifestText = manifestSource.slice(manifestPrefix.length).trim().replace(/;$/, "");
const manifest = JSON.parse(manifestText);
for (const [brand, record] of Object.entries(manifest.brands || {})) {
    assertLocalFile(outputDirectory, record.path, `${brand} logo`);
}
for (const [productId, record] of Object.entries(manifest.products || {})) {
    assertLocalFile(outputDirectory, record.imagePath, `Product #${productId} image`);
    assertLocalFile(outputDirectory, record.fallbackPath, `Product #${productId} fallback`);
}
assertLocalFile(outputDirectory, manifest.defaultFallbackPath, "Default image fallback");
if (manifest.hero?.path) {
    assertLocalFile(outputDirectory, manifest.hero.path, "Manifest hero image");
}

if (existsSync(resolve(outputDirectory, "backend"))) {
    throw new Error("Backend files must not be included in the public Pages output.");
}

console.log(`Built Pages site: ${outputDirectory} (${catalog.length} products, local image paths verified).`);
