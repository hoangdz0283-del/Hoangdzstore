// Cloudflare Pages Function middleware: chỉ gửi lượt xem HTML khi tracking được bật
// và khách truy cập đã đồng ý rõ ràng.

const CONSENT_COOKIE = "hoangdz_analytics_consent";
const MIN_SALT_BYTES = 32;
const INGEST_TIMEOUT_MS = 2000;

function detectDevice(ua) {
  if (/tablet|ipad/i.test(ua)) return "Tablet";
  if (/mobile|android|iphone/i.test(ua)) return "Mobile";
  return "Desktop";
}

function readConsent(request) {
  const cookies = request.headers.get("Cookie") || "";
  return cookies.split(";").some((cookie) => {
    const separator = cookie.indexOf("=");
    return separator >= 0 &&
      cookie.slice(0, separator).trim() === CONSENT_COOKIE &&
      cookie.slice(separator + 1).trim() === "granted";
  });
}

function getTrackingConfig(env) {
  if (env.BASIN_TRACKING_ENABLED !== "true") return null;

  const ingestUrl = typeof env.BASIN_INGEST_URL === "string" ? env.BASIN_INGEST_URL.trim() : "";
  const groupId = typeof env.BASIN_GROUP_ID === "string" ? env.BASIN_GROUP_ID.trim() : "";
  const salt = typeof env.IP_HASH_SALT === "string" ? env.IP_HASH_SALT.trim() : "";
  if (!ingestUrl || !groupId || new TextEncoder().encode(salt).length < MIN_SALT_BYTES) return null;

  try {
    const parsedUrl = new URL(ingestUrl);
    if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password) return null;
  } catch {
    return null;
  }

  return { ingestUrl, groupId, salt };
}

async function hashIp(ip, salt) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(salt),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`hoangdz-basin-ip:v1:${ip}`),
  );
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sendEvent(request, env, url, config, rawIp) {
  const ua = request.headers.get("User-Agent") || "";
  const event = {
    id: config.groupId,
    country: request.headers.get("CF-IPCountry") || "UNKNOWN",
    device: detectDevice(ua),
    time: Date.now(),
    ip: await hashIp(rawIp, config.salt),
    meta: { path: url.pathname },
  };
  await fetch(config.ingestUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify([event]),
    redirect: "error",
    signal: AbortSignal.timeout(INGEST_TIMEOUT_MS),
  });
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const response = await next();

  const url = new URL(request.url);
  const isPageView =
    request.method === "GET" &&
    (request.headers.get("Accept") || "").includes("text/html") &&
    !url.pathname.startsWith("/api/");

  const config = getTrackingConfig(env);
  const rawIp = request.headers.get("CF-Connecting-IP");
  if (isPageView && config && readConsent(request) && rawIp) {
    context.waitUntil(sendEvent(request, env, url, config, rawIp).catch(() => {}));
  }
  return response;
}
