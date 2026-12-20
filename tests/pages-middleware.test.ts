import { describe, expect, it, vi } from "vitest";

const middlewareUrl = new URL("../functions/_middleware.js", import.meta.url).href;
const { onRequest } = await import(middlewareUrl);

function createContext(env: Record<string, string>, options: {
  consent?: boolean;
  ip?: string;
  path?: string;
  method?: string;
} = {}) {
  const headers = new Headers({
    Accept: "text/html",
    "User-Agent": "Test Browser"
  });
  if (options.consent) headers.set("Cookie", "other=value; hoangdz_analytics_consent=granted");
  if (options.ip) headers.set("CF-Connecting-IP", options.ip);

  const pending: Promise<unknown>[] = [];
  return {
    pending,
    context: {
      request: new Request(`https://hoangdzstore.pages.dev${options.path || "/"}`, {
        method: options.method || "GET",
        headers
      }),
      env,
      next: async () => new Response("site response", { status: 200 }),
      waitUntil: (promise: Promise<unknown>) => pending.push(promise)
    }
  };
}

describe("Pages Basin middleware", () => {
  const validEnv = {
    BASIN_TRACKING_ENABLED: "true",
    BASIN_INGEST_URL: "https://basin.example/ingest",
    BASIN_GROUP_ID: "nhom2",
    IP_HASH_SALT: "test-only-salt-with-at-least-32-bytes"
  };
  const testIp = "203.0.113.17";

  it("fails closed unless tracking, configuration, explicit consent, and Cloudflare IP are present", async () => {
    const missingTrackingFlag: Record<string, string> = { ...validEnv };
    delete missingTrackingFlag.BASIN_TRACKING_ENABLED;
    const cases = [
      { env: missingTrackingFlag, consent: true, ip: testIp },
      { env: { ...validEnv, BASIN_TRACKING_ENABLED: "false" }, consent: true, ip: testIp },
      { env: validEnv, consent: false, ip: testIp },
      { env: { ...validEnv, IP_HASH_SALT: "short" }, consent: true, ip: testIp },
      { env: { ...validEnv, BASIN_GROUP_ID: "" }, consent: true, ip: testIp },
      { env: { ...validEnv, BASIN_INGEST_URL: "http://basin.example/ingest" }, consent: true, ip: testIp },
      { env: validEnv, consent: true, ip: undefined },
      { env: validEnv, consent: true, ip: testIp, path: "/api/orders" },
      { env: validEnv, consent: true, ip: testIp, method: "POST" }
    ];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 202 }));

    try {
      for (const options of cases) {
        const { context, pending } = createContext(options.env, options);
        const response = await onRequest(context);
        await Promise.all(pending);
        expect(response.status).toBe(200);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("sends an HMAC of the client IP only after explicit consent", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 202 }));
    try {
      const { context, pending } = createContext(validEnv, { consent: true, ip: testIp, path: "/products" });
      const response = await onRequest(context);
      await Promise.all(pending);

      expect(response.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledOnce();
      expect(fetchSpy.mock.calls[0][0]).toBe(validEnv.BASIN_INGEST_URL);
      const payload = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as Array<Record<string, unknown>>;
      expect(payload).toHaveLength(1);
      expect(payload[0]).toMatchObject({ id: "nhom2", meta: { path: "/products" } });
      expect(payload[0].ip).not.toContain(testIp);

      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(validEnv.IP_HASH_SALT),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const signature = await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(`hoangdz-basin-ip:v1:${testIp}`)
      );
      const expectedHash = [...new Uint8Array(signature)]
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("");
      expect(payload[0].ip).toBe(expectedHash);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("keeps the page response successful when timed Basin ingest fails", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockRejectedValue(new DOMException("synthetic ingest timeout", "AbortError"));
    try {
      const { context, pending } = createContext(validEnv, { consent: true, ip: testIp });
      const response = await onRequest(context);
      await Promise.all(pending);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("site response");
      expect(fetchSpy.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
