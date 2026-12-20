const localHosts = ["localhost", "127.0.0.1"];
const productionHost = "hoangdzstore.pages.dev";
const devHost = "hoangdzstore-dev.pages.dev";
const devDeploymentHostPattern = /^[a-f0-9]{8}\.hoangdzstore-dev\.pages\.dev$/i;

if (localHosts.includes(window.location.hostname)) {
    window.HOANGDZ_API_BASE_URL = "http://127.0.0.1:8787";
    window.HOANGDZ_ANALYTICS_MODE = "demo";
} else if (window.location.hostname === productionHost) {
    window.HOANGDZ_API_BASE_URL = "https://hoangdz-store-api.hoangdz0283.workers.dev";
    window.HOANGDZ_ANALYTICS_MODE = "production";
} else if (window.location.hostname === devHost ||
    devDeploymentHostPattern.test(window.location.hostname)) {
    window.HOANGDZ_API_BASE_URL = "https://hoangdz-store-api-dev.hoangdz0283.workers.dev";
    window.HOANGDZ_ANALYTICS_MODE = "demo";
} else {
    window.HOANGDZ_API_BASE_URL = "";
    window.HOANGDZ_ANALYTICS_MODE = "disabled";
}
