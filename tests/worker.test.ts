import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { hash as bcryptHash } from "bcryptjs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAccessToken,
  hashPassword,
  hashResetToken,
  verifyAccessToken,
  verifyPassword
} from "../workers/security";
import {
  AI_MAX_OUTPUT_TOKENS,
  AI_TIMEOUT_MS,
  generateAiReply,
  isAiConfigured,
  resolveAiReply,
  shouldUseAiForChat,
  type AiEnvironment
} from "../workers/ai";
import { buildAnalyticsReport, createAnalyticsEvent, writeAnalyticsEvent } from "../workers/analytics";
import { AnalyticsR2MockAdapter, createSyntheticAnalyticsBucket } from "../workers/analytics-demo";
import {
  createVnpaySignature,
  readVnpayParameters,
  verifyVnpaySignature
} from "../workers/vnpay";
import worker from "../workers/worker";

const secret = "local-test-secret-at-least-32-characters";
const customerPassword = "Sample account password 123!";
const vnpayTestSecret = "test-only-vnpay-hash-secret";
let customerHash: string;
let legacyHash: string;
let fraudEvaluationPayloads: Record<string, unknown>[];
let fraudIntegrationPaths: string[];
let fraudDecision: {
  adaptive_decision: "ALLOW" | "CHALLENGE" | "REVIEW" | "DENY";
  authentication_status: string;
  risk: { score: number; level: "low" | "medium" | "high" | "critical"; reasons: string[]; factors: Array<{ code: string; points: number }> };
};
const originalFetch = globalThis.fetch.bind(globalThis);

function mockFraudDecision(
  adaptiveDecision: "ALLOW" | "CHALLENGE" | "REVIEW" | "DENY",
  authenticationStatus = "none",
  score = 0,
  level: "low" | "medium" | "high" | "critical" = "low"
): void {
  fraudDecision = {
    adaptive_decision: adaptiveDecision,
    authentication_status: authenticationStatus,
    risk: { score, level, reasons: [], factors: [] }
  };
}

async function request(
  path: string,
  init: RequestInit = {},
  token?: string,
  origin = "https://hoangdzstore.pages.dev",
  apiOrigin = "https://hoangdz-store-api.test"
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Origin", origin);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return SELF.fetch(new Request(`${apiOrigin}${path}`, { ...init, headers }));
}

async function json(response: Response): Promise<Record<string, any>> {
  return response.json() as Promise<Record<string, any>>;
}

async function createOrder(
  token: string,
  key: string,
  quantity = 2,
  paymentMethod = "cod",
  demo?: { shippingMethod?: string },
  apiOrigin?: string
): Promise<Response> {
  const body: Record<string, unknown> = {
    recipient_name: "Test Recipient",
    recipient_phone: "0900000000",
    shipping_address: "1 Test Street, Ho Chi Minh City",
    payment_method: paymentMethod,
    items: [{ product_id: 10, quantity }]
  };
  if (demo) {
    body.demo_checkout = true;
    body.shipping_method = demo.shippingMethod || "standard";
  }
  return request("/api/orders/", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": key
    },
    body: JSON.stringify(body)
  }, token, undefined, apiOrigin);
}

// SELF routes this URL to the isolated Worker and test D1.
const devOrigin = "https://hoangdz-store-api-dev.hoangdz0283.workers.dev";
const productionOrigin = "https://hoangdz-store-api.hoangdz0283.workers.dev";

// Model rows created before the offline-payment exemption, without changing live data.
async function legacyPendingReview(id: number) {
  await env.DB.prepare(`UPDATE fraud_assessments SET enforcement_action=NULL,
    authentication_method='manual_review',review_status='pending' WHERE order_id=? AND adaptive_decision='REVIEW'`)
    .bind(id).run();
}

async function sendVnpayIpn(
  transaction: { txn_ref: string; amount: number },
  responseCode: string,
  transactionStatus: string,
  amount = transaction.amount * 100,
  transactionNo = "123456789",
  cardType?: string
): Promise<Response> {
  const parameters = {
    ...(cardType ? { vnp_CardType: cardType } : {}),
    vnp_Amount: String(amount),
    vnp_Command: "pay",
    vnp_OrderInfo: "Thanh toan don hang HOANGDZ",
    vnp_ResponseCode: responseCode,
    vnp_TmnCode: "TEST0001",
    vnp_TxnRef: transaction.txn_ref,
    vnp_TransactionNo: transactionNo,
    vnp_TransactionStatus: transactionStatus,
    vnp_Version: "2.1.0"
  };
  const signature = await createVnpaySignature(parameters, vnpayTestSecret);
  const query = new URLSearchParams({ ...parameters, vnp_SecureHash: signature });
  return request(`/api/payments/vnpay/ipn?${query.toString()}`);
}

beforeAll(async () => {
  customerHash = await hashPassword(customerPassword);
  legacyHash = await bcryptHash("Legacy password 123", 12);
});

beforeEach(async () => {
  Object.assign(env, { VNPAY_ENABLED: "true", VNPAY_PRODUCTION_API: undefined });
  mockFraudDecision("ALLOW");
  fraudEvaluationPayloads = [];
  fraudIntegrationPaths = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const path = new URL(url).pathname;
    if (path.startsWith("/api/integration/")) fraudIntegrationPaths.push(path);
    if (path === "/api/integration/evaluate") {
      if (typeof init?.body === "string") {
        fraudEvaluationPayloads.push(JSON.parse(init.body) as Record<string, unknown>);
      }
      return Response.json({
        checkout_id: fraudEvaluationPayloads.at(-1)?.checkout_id,
        gnn: {
          probability: 0.1,
          version: "20261204T053748Z-5a1eb4a4",
          model: "GraphSAGE",
          status: "complete",
          inference_ms: 2.5,
          neighbors: 0,
          factors: []
        },
        risk: fraudDecision.risk,
        adaptive_decision: fraudDecision.adaptive_decision,
        authentication_status: fraudDecision.authentication_status
      });
    }
    if (path === "/api/integration/challenges/email" ||
        path === "/api/integration/challenges/email/verify") {
      return Response.json({ detail: "Email OTP is disabled for Checkout." }, { status: 410 });
    }
    return originalFetch(input, init);
  });
  const storedEvents = await env.ANALYTICS_BUCKET.list({ prefix: "events/", limit: 1000 });
  await Promise.all(storedEvents.objects.map(object => env.ANALYTICS_BUCKET.delete(object.key)));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM checkout_policy_history"),
    env.DB.prepare("DELETE FROM stripe_card_failures"),
    env.DB.prepare("DELETE FROM stripe_card_orders"),
    env.DB.prepare("DELETE FROM vnpay_payment_events"),
    env.DB.prepare("DELETE FROM vnpay_transactions"),
    env.DB.prepare("DELETE FROM order_status_history"),
    env.DB.prepare("DELETE FROM order_items"),
    env.DB.prepare("DELETE FROM fraud_denials"),
    env.DB.prepare("DELETE FROM admin_audit_logs"),
    env.DB.prepare("DELETE FROM password_reset_tokens"),
    env.DB.prepare("DELETE FROM orders"),
    env.DB.prepare("DELETE FROM products"),
    env.DB.prepare("DELETE FROM users"),
    env.DB.prepare("DELETE FROM auth_rate_limits"),
    env.DB.prepare(`INSERT INTO users (
      id, full_name, email, email_normalized, password_hash, role, created_at
    ) VALUES (1, 'Test Customer', 'customer@example.com', 'customer@example.com', ?, 'customer', ?)`)
      .bind(customerHash, new Date().toISOString()),
    env.DB.prepare(`INSERT INTO products (
      id, name, category, price, sale_price, image, brand, stock, specifications, is_active
    ) VALUES (10, 'Test Laptop', 'Laptop', 1000, 800, NULL, 'Test', 3, NULL, 1)`)
  ]);
});

describe("Cloudflare Worker API", () => {
  it("persists CHALLENGE and REVIEW states and records DENY without creating an order", async () => {
    const token = await createAccessToken(1, secret);
    mockFraudDecision("CHALLENGE", "challenge", 30, "medium");
    await env.DB.prepare("UPDATE products SET stock = 12 WHERE id = 10").run();
    const challenge = await createOrder(token, "risk-challenge-0001", 1, "VNBANK");
    expect(challenge.status).toBe(201);
    const challengedOrder = await json(challenge);
    expect(challengedOrder).not.toHaveProperty("adaptive_decision");
    const challengeState = await env.DB.prepare(`SELECT authentication_status, authentication_method, review_status
      FROM fraud_assessments WHERE order_id = ?`).bind(challengedOrder.order_id)
      .first<{ authentication_status: string; authentication_method: string; review_status: string }>();
    expect(challengeState).toEqual({
      authentication_status: "none",
      authentication_method: "manual_review",
      review_status: "pending"
    });

    mockFraudDecision("REVIEW", "manual_review", 60, "high");
    const duplicate = await createOrder(token, "risk-duplicate-0001", 1, "cod");
    expect(duplicate.status).toBe(409);
    expect(await json(duplicate)).toMatchObject({ resume_required: true, order_id: challengedOrder.order_id });
    const review = await createOrder(token, "risk-review-00001", 2, "INTCARD");
    expect(review.status).toBe(201);
    const reviewOrder = await json(review);
    const reviewState = await env.DB.prepare(`SELECT authentication_status, review_status
      FROM fraud_assessments WHERE order_id = ?`).bind(reviewOrder.order_id)
      .first<{ authentication_status: string; review_status: string }>();
    expect(reviewState).toEqual({ authentication_status: "none", review_status: "pending" });

    mockFraudDecision("DENY", "deny", 90, "critical");
    const denied = await createOrder(token, "risk-deny-000001", 3);
    expect(denied.status).toBe(403);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM fraud_denials")
      .first<{ count: number }>())?.count).toBe(1);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM orders")
      .first<{ count: number }>())?.count).toBe(2);
  });

  it("counts ISO timestamps inside the last hour when assessing a new checkout", async () => {
    const token = await createAccessToken(1, secret);
    await env.DB.prepare("UPDATE products SET stock = 10 WHERE id = 10").run();
    const old = await json(await createOrder(token, "velocity-old-order", 1));
    await env.DB.prepare("UPDATE orders SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-70 minutes') WHERE id = ?")
      .bind(old.order_id).run();
    expect((await createOrder(token, "velocity-new-order", 2)).status).toBe(201);
    expect(fraudEvaluationPayloads.at(-1)?.features).toMatchObject({recent_transactions: 0, previous_transactions: 1});
    expect((await createOrder(token, "velocity-next-order", 3)).status).toBe(201);
    expect(fraudEvaluationPayloads.at(-1)?.features).toMatchObject({recent_transactions: 1, previous_transactions: 2});
  });

  it("serves Vietnamese catalog data with an explicit UTF-8 JSON content type", async () => {
    await env.DB.prepare("UPDATE products SET name = ? WHERE id = ?")
      .bind("Điện thoại chính hãng", 10).run();
    const response = await request("/api/products");
    expect(response.headers.get("Content-Type")).toMatch(/application\/json;\s*charset=utf-8/i);
    const bytes = await response.arrayBuffer();
    const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    expect(body).toContain("Điện thoại chính hãng");
    expect(body).not.toMatch(/(?:Ã[\u0080-\u00BF]|Â[\u0080-\u00BF]|Ä[\u0080-\u00BF]|á(?:º|»)|ï¿½|\uFFFD)/);
  });

  it("supports registration, normalized login, bearer profile, and rejects expired tokens", async () => {
    const registration = await request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "New Customer",
        email: "New.Customer@example.com",
        password: "A secure password 123"
      })
    });
    expect(registration.status).toBe(201);
    const registered = await json(registration);
    const stored = await env.DB.prepare("SELECT email, email_normalized, password_hash FROM users WHERE id = ?")
      .bind(registered.user_id).first<{ email: string; email_normalized: string; password_hash: string }>();
    expect(stored?.email_normalized).toBe("new.customer@example.com");
    expect(stored?.password_hash).toMatch(/^pbkdf2_sha256\$100000\$/);
    expect(stored?.password_hash).not.toContain("A secure password 123");

    const login = await request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "NEW.CUSTOMER@example.com", password: "A secure password 123" })
    });
    expect(login.status).toBe(200);
    const loggedIn = await json(login);
    expect(loggedIn.token_type).toBe("bearer");
    const profile = await request("/api/auth/me", {}, loggedIn.access_token);
    expect(profile.status).toBe(200);
    expect((await json(profile)).email).toBe("New.Customer@example.com");

    const expiredPayload = btoa(JSON.stringify({ sub: "1", exp: Math.floor(Date.now() / 1000) - 1 }))
      .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    const expiredHeader = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }))
      .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const unsigned = `${expiredHeader}.${expiredPayload}`;
    const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(unsigned)));
    const binary = String.fromCharCode(...signature);
    const expiredToken = `${unsigned}.${btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_")}`;
    expect(await verifyAccessToken(expiredToken, secret)).toBeNull();
    expect((await request("/api/auth/me", {}, expiredToken)).status).toBe(401);
  });

  it("revokes all bearer sessions after password changes and logout", async () => {
    const login = async (password: string) => request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "customer@example.com", password })
    });
    const initialLogin = await login(customerPassword);
    const initialToken = (await json(initialLogin)).access_token as string;
    expect(initialLogin.status).toBe(200);
    expect((await request("/api/auth/me", {}, initialToken)).status).toBe(200);

    const changed = await request("/api/auth/password", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        current_password: customerPassword,
        new_password: "Replacement password 123!"
      })
    }, initialToken);
    expect(changed.status).toBe(200);
    expect((await request("/api/auth/me", {}, initialToken)).status).toBe(401);
    expect((await login(customerPassword)).status).toBe(401);

    const replacementLogin = await login("Replacement password 123!");
    const replacementToken = (await json(replacementLogin)).access_token as string;
    expect(replacementLogin.status).toBe(200);
    const logout = await request("/api/auth/logout", { method: "POST" }, replacementToken);
    expect(logout.status).toBe(200);
    expect((await request("/api/auth/me", {}, replacementToken)).status).toBe(401);
  });

  it("preserves CORS headers on failed login and registration responses", async () => {
    const login = await request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "customer@example.com", password: "wrong password" })
    });
    expect(login.status).toBe(401);
    expect(login.headers.get("Access-Control-Allow-Origin")).toBe("https://hoangdzstore.pages.dev");

    const registration = await request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "Existing Customer",
        email: "customer@example.com",
        password: "A secure password 123"
      })
    });
    expect(registration.status).toBe(400);
    expect(registration.headers.get("Access-Control-Allow-Origin")).toBe("https://hoangdzstore.pages.dev");
  });

  it("returns client errors rather than 500 for missing or invalid auth input", async () => {
    const cases = [
      request("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "new@example.com", password: "A secure password 123" })
      }),
      request("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: "New Customer",
          email: "not-an-email",
          password: "A secure password 123"
        })
      }),
      request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "customer@example.com" })
      }),
      request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{invalid-json"
      })
    ];

    const responses = await Promise.all(cases);
    expect(responses.map(response => response.status)).toEqual([422, 422, 422, 400]);
    expect(responses.every(response => response.status < 500)).toBe(true);
  });

  it("replays an existing checkout during a creation cooldown and permits a new attempt at expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2040-01-01T00:00:45Z"));
    try {
      const token = await createAccessToken(1, secret);
      const key = "checkout-replay-during-cooldown";
      const original = await json(await createOrder(token, key, 1));
      const invalid = () => request("/api/orders/", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
      }, token);
      for (let index = 0; index < 9; index++) expect((await invalid()).status).toBe(422);
      const limited = await invalid();
      expect(limited.status).toBe(429);
      expect(limited.headers.get("Retry-After")).toBe("75");
      expect(limited.headers.get("Access-Control-Expose-Headers")).toContain("Retry-After");
      expect((await json(await createOrder(token, key, 1))).order_id).toBe(original.order_id);
      expect((await createOrder(token, key, 2)).status).toBe(409);
      vi.advanceTimersByTime(75_000);
      expect((await invalid()).status).toBe(422);
    } finally {
      vi.useRealTimers();
    }
  });

  it("limits order creation, password reset, and password change on the Worker", async () => {
    const token = await createAccessToken(1, secret);
    const orderAttempts = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      orderAttempts.push(await request("/api/orders/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}"
      }, token));
    }
    expect(orderAttempts.slice(0, 10).every(response => response.status === 422)).toBe(true);
    expect(orderAttempts[10].status).toBe(429);
    const retryAfter = Number(orderAttempts[10].headers.get("Retry-After"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(120);

    const passwordResetAttempts = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      passwordResetAttempts.push(await request("/api/auth/reset-legacy-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "customer@example.com", token: "invalid-reset-token", new_password: "New password 123" })
      }));
    }
    expect(passwordResetAttempts.slice(0, 5).every(response => response.status === 422)).toBe(true);
    expect(passwordResetAttempts[5].status).toBe(429);

    const passwordChangeAttempts = [];
    for (let attempt = 0; attempt < 9; attempt += 1) {
      passwordChangeAttempts.push(await request("/api/auth/password", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "{}"
      }, token));
    }
    expect(passwordChangeAttempts.slice(0, 8).every(response => response.status === 422)).toBe(true);
    expect(passwordChangeAttempts[8].status).toBe(429);
  });

  it("limits login and registration by source IP and normalized email", async () => {
    const loginAttempts = [];
    for (let attempt = 0; attempt < 9; attempt += 1) {
      loginAttempts.push(await request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "customer@example.com", password: "wrong password" })
      }));
    }
    expect(loginAttempts.slice(0, 8).every(response => response.status === 401)).toBe(true);
    expect(loginAttempts[8].status).toBe(429);

    const registrationAttempts = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      registrationAttempts.push(await request("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: "Rate Limit Test",
          email: "rate-limit-register@example.invalid",
          password: "Synthetic password 123"
        })
      }));
    }
    expect(registrationAttempts[0].status).toBe(201);
    expect(registrationAttempts.slice(1, 4).every(response => response.status === 400)).toBe(true);
    expect(registrationAttempts[4].status).toBe(429);
  });

  it("keeps login counters effective across a minute boundary", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2040-01-01T00:00:59.000Z"));
    try {
      const attempts = [];
      for (let attempt = 0; attempt < 9; attempt += 1) {
        attempts.push(await request("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "customer@example.com", password: "wrong password" })
        }));
      }
      expect(attempts.slice(0, 8).every(response => response.status === 401)).toBe(true);
      expect(attempts[8].status).toBe(429);

      vi.advanceTimersByTime(2_000);
      const acrossBoundary = await request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "customer@example.com", password: "wrong password" })
      });
      expect(acrossBoundary.status).toBe(429);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns service unavailable instead of bypassing a failed D1 rate limiter", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warningLog = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await env.DB.exec("DROP TABLE auth_rate_limits");
    try {
      const response = await request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "customer@example.com", password: "wrong password" })
      });
      expect(response.status).toBe(503);
      expect((await json(response)).detail).toContain("tạm thời không khả dụng");
      expect(errorLog).toHaveBeenCalledWith(
        "Rate limit unavailable",
        JSON.stringify({ error: "Error" })
      );
    } finally {
      await env.DB.exec(
        "CREATE TABLE auth_rate_limits (rate_key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, attempts INTEGER NOT NULL CHECK (attempts > 0))"
      );
      errorLog.mockRestore();
      warningLog.mockRestore();
    }
  });

  it("limits Admin writes after server-side role verification", async () => {
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const attempts = [];
    for (let attempt = 0; attempt < 31; attempt += 1) {
      attempts.push(await request("/api/orders/admin/1/status", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "{}"
      }, adminToken));
    }
    expect(attempts.slice(0, 30).every(response => response.status === 422)).toBe(true);
    expect(attempts[30].status).toBe(429);
  });

  it("returns only explicit public product fields and suppresses unsafe image URLs", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await env.DB.prepare("UPDATE products SET image = ? WHERE id = ?")
      .bind("javascript:alert(1)", 10).run();
    await env.DB.prepare("UPDATE products SET specifications = ? WHERE id = ?")
      .bind(JSON.stringify({
        storage: "128 GB",
        weight: 180,
        private_file_path: "internal/path",
        hidden_object: { value: "private" }
      }), 10).run();
    const response = await request("/api/products");
    expect(response.status).toBe(200);
    const [product] = await response.json() as Array<Record<string, unknown>>;
    expect(Object.keys(product).sort()).toEqual([
      "badge", "brand", "category", "description", "id", "image", "is_active",
      "name", "price", "sale_price", "specifications", "stock"
    ]);
    expect(product.image).toBeNull();
    expect(product).not.toHaveProperty("password_hash");
    expect(product).not.toHaveProperty("created_at");
    expect(product.specifications).toEqual({ storage: "128 GB", weight: 180 });
    expect(warning).toHaveBeenCalledWith(
      "Invalid product specifications omitted",
      JSON.stringify({ productId: 10 })
    );
    warning.mockRestore();

    const safeLocalImage = "assets/images/placeholders/unavailable.svg";
    await env.DB.prepare("UPDATE products SET image = ? WHERE id = ?").bind(safeLocalImage, 10).run();
    const localImageResponse = await request("/api/products");
    expect((await localImageResponse.json() as Array<Record<string, unknown>>)[0].image).toBe(safeLocalImage);

    const safeImage = "https://images.unsplash.com/photo-123?auto=format";
    await env.DB.prepare("UPDATE products SET image = ? WHERE id = ?").bind(safeImage, 10).run();
    const safeResponse = await request("/api/products");
    expect((await safeResponse.json() as Array<Record<string, unknown>>)[0].image).toBe(safeImage);
  });

  it("omits malformed product specifications without failing the public catalog", async () => {
    await env.DB.prepare("UPDATE products SET specifications = ? WHERE id = ?").bind("{", 10).run();
    const response = await request("/api/products");
    expect(response.status).toBe(200);
    const [product] = await response.json() as Array<Record<string, unknown>>;
    expect(product.specifications).toBeNull();
  });

  it("consumes a legacy password reset token once and stores only a password hash", async () => {
    const existingSession = await createAccessToken(1, secret);
    const resetToken = "private-one-time-reset-token-1234567890";
    await env.DB.prepare(`INSERT INTO password_reset_tokens (token_hash, user_id, expires_at)
      VALUES (?, 1, ?)`)
      .bind(await hashResetToken(resetToken), Date.now() + 60_000).run();

    const reset = () => request("/api/auth/reset-legacy-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "customer@example.com",
        token: resetToken,
        new_password: "Replacement password 123!"
      })
    });
    expect((await reset()).status).toBe(200);
    expect((await reset()).status).toBe(400);

    const stored = await env.DB.prepare("SELECT password_hash FROM users WHERE id = 1")
      .first<{ password_hash: string }>();
    expect(stored?.password_hash).toMatch(/^pbkdf2_sha256\$100000\$/);
    await expect(verifyPassword("Replacement password 123!", stored?.password_hash || "")).resolves.toBe(true);
    expect((await request("/api/auth/me", {}, existingSession)).status).toBe(401);
  });

  it("keeps legacy bcrypt verification available without weakening its stored hash", async () => {
    await expect(verifyPassword("Legacy password 123", legacyHash)).resolves.toBe(true);
    await expect(verifyPassword("wrong password", legacyHash)).resolves.toBe(false);
  });

  it("authenticates a legacy bcrypt account through the login API", async () => {
    await env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = 1").bind(legacyHash).run();

    const login = await request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "customer@example.com", password: "Legacy password 123" })
    });
    expect(login.status).toBe(200);
    const loggedIn = await json(login);
    expect(loggedIn.token_type).toBe("bearer");

    const profile = await request("/api/auth/me", {}, loggedIn.access_token);
    expect(profile.status).toBe(200);
  });

  it("rejects PBKDF2 iteration counts unsupported by the Workers runtime", async () => {
    await expect(verifyPassword("sample", "pbkdf2_sha256$600000$AA$AA")).resolves.toBe(false);
    await expect(verifyPassword("sample", "$2b$12$truncated")).resolves.toBe(false);
  });

  it("requires the Admin role on server-side Admin APIs", async () => {
    const customerToken = await createAccessToken(1, secret);
    expect((await request("/api/admin/products", {}, customerToken)).status).toBe(403);
    expect((await request("/api/admin/products")).status).toBe(401);

    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const response = await request("/api/admin/products", {}, adminToken);
    expect(response.status).toBe(200);
    expect((await json(response)).total).toBe(1);
  });

  it("serves checkout risk assessments only to Admins", async () => {
    const customerToken = await createAccessToken(1, secret);
    const created = await createOrder(customerToken, "fraud-assessment-utf8-01", 1);
    expect(created.status).toBe(201);
    expect((await request("/api/admin/fraud-assessments")).status).toBe(401);
    expect((await request("/api/admin/fraud-assessments", {}, customerToken)).status).toBe(403);

    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const response = await request("/api/admin/fraud-assessments", {}, adminToken);
    expect(response.status).toBe(200);
    const result = await json(response);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].adaptive_decision).toBe("ALLOW");
    expect(result.items[0].gnn_status).toBe("complete");
    expect(result.items[0].gnn_model_version).toBe("20261204T053748Z-5a1eb4a4");
  });

  it("retires passkey enrolment and challenge routes", async () => {
    const token = await createAccessToken(1,secret);
    for (const path of ["/api/account/passkeys/options","/api/orders/1/challenge","/api/orders/1/challenge/verify"]) {
      expect((await request(path,{method:"POST",body:"{}"},token)).status).toBe(404);
    }
  });

  it("shows fraud details to Admin and executes approval, rejection, inventory release, and audit", async () => {
    mockFraudDecision("REVIEW", "manual_review", 60, "high");
    const adminToken = await createAccessToken(1, secret);
    const approvedResponse = await createOrder(adminToken, "admin-review-approved-001", 1);
    expect(approvedResponse.status).toBe(201);
    const approvedOrderId = (await json(approvedResponse)).order_id as number;
    await legacyPendingReview(approvedOrderId);
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();

    const detail = await request(`/api/admin/fraud-assessments/${approvedOrderId}`, {}, adminToken);
    expect(detail.status).toBe(200);
    expect(await json(detail)).toMatchObject({
      risk_score: 60,
      adaptive_decision: "REVIEW",
      review_status: "pending",
      features: expect.any(Object),
      entities: expect.any(Object)
    });
    const approve = await request(`/api/admin/fraud-assessments/${approvedOrderId}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "approved", reason: "Risk reviewed and accepted" })
    }, adminToken);
    expect(approve.status).toBe(200);
    expect((await json(approve)).review_status).toBe("approved");

    const rejectedResponse = await createOrder(adminToken, "admin-review-rejected-01", 1, "bank_transfer");
    expect(rejectedResponse.status).toBe(201);
    const rejectedOrderId = (await json(rejectedResponse)).order_id as number;
    await legacyPendingReview(rejectedOrderId);
    const reject = await request(`/api/admin/fraud-assessments/${rejectedOrderId}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "rejected", reason: "Risk could not be resolved" })
    }, adminToken);
    expect(reject.status).toBe(200);
    expect((await json(reject)).order_status).toBe("cancelled");
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10")
      .first<{ stock: number }>())?.stock).toBe(2);
    const logs = await request("/api/admin/audit-logs", {}, adminToken);
    expect((await json(logs)).items).toHaveLength(2);
  });

  it("supports Admin product, inventory, customer, and visibility management", async () => {
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    await env.DB.prepare(`INSERT INTO users (
      id, full_name, email, email_normalized, password_hash, role, created_at
    ) VALUES (2, 'Second Customer', 'second@example.com', 'second@example.com', ?, 'customer', ?)`)
      .bind(customerHash, new Date().toISOString()).run();
    const adminToken = await createAccessToken(1, secret);

    const unsafeImage = await request("/api/admin/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Unsafe Image Test",
        brand: "Test",
        category: "Tablet",
        price: 500,
        stock: 5,
        image: "https://untrusted.example/image.jpg"
      })
    }, adminToken);
    expect(unsafeImage.status).toBe(422);

    const createdProduct = await request("/api/admin/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Created Test Tablet",
        brand: "Test",
        category: "Tablet",
        price: 500,
        sale_price: null,
        stock: 5,
        is_active: true,
        specifications: { storage: "128 GB" }
      })
    }, adminToken);
    expect(createdProduct.status).toBe(201);
    const product = await json(createdProduct);
    expect(product.specifications).toEqual({ storage: "128 GB" });

    const updatedProduct = await request(`/api/admin/products/${product.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Updated Test Tablet",
        brand: "Test",
        category: "Tablet",
        price: 600,
        sale_price: 550,
        stock: 5,
        is_active: true,
        specifications: { storage: "256 GB" }
      })
    }, adminToken);
    expect((await json(updatedProduct)).sale_price).toBe(550);

    const stockUpdate = await request(`/api/admin/products/${product.id}/stock`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stock: 8 })
    }, adminToken);
    expect((await json(stockUpdate)).stock).toBe(8);

    const hidden = await request(`/api/admin/products/${product.id}/visibility`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_active: false })
    }, adminToken);
    expect((await json(hidden)).is_active).toBe(false);
    const publicCatalog = await request("/api/products");
    expect((await publicCatalog.json() as unknown[]).length).toBe(1);

    const customers = await request("/api/admin/customers", {}, adminToken);
    expect((await json(customers)).total).toBe(1);
    const customer = await request("/api/admin/customers/2", {}, adminToken);
    expect((await json(customer)).order_count).toBe(0);
    const updatedCustomer = await request("/api/admin/customers/2", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: "Updated Customer",
        phone: "0900000000",
        address: "2 Test Street"
      })
    }, adminToken);
    expect((await json(updatedCustomer)).full_name).toBe("Updated Customer");
  });

  it("uses database price, reserves stock, and restores stock only once on cancellation", async () => {
    const token = await createAccessToken(1, secret);
    const missingKey = await request("/api/orders/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipient_name: "Test Recipient",
        recipient_phone: "0900000000",
        shipping_address: "1 Test Street",
        payment_method: "cod",
        items: [{ product_id: 10, quantity: 1 }]
      })
    }, token);
    expect(missingKey.status).toBe(400);

    const response = await createOrder(token, "checkout-success-001");
    expect(response.status).toBe(201);
    const created = await json(response);
    expect(created.total_amount).toBe(1600);

    const retry = await createOrder(token, "checkout-success-001");
    expect((await json(retry)).order_id).toBe(created.order_id);
    const changedRetry = await createOrder(token, "checkout-success-001", 1);
    expect(changedRetry.status).toBe(409);

    const stockAfterCheckout = await env.DB.prepare("SELECT stock FROM products WHERE id = 10")
      .first<{ stock: number }>();
    expect(stockAfterCheckout?.stock).toBe(1);
    const item = await env.DB.prepare("SELECT unit_price, quantity, stock_deducted FROM order_items WHERE order_id = ?")
      .bind(created.order_id).first<{ unit_price: number; quantity: number; stock_deducted: number }>();
    expect(item).toEqual({ unit_price: 800, quantity: 2, stock_deducted: 1 });
    const legacyDetail = await json(await request(`/api/orders/${created.order_id}`, {}, token));
    expect(legacyDetail.id).toBe(created.order_id);
    expect(legacyDetail).toMatchObject({
      demo_checkout: false,
      shipping_method: null,
      shipping_fee: 0,
      demo_payment_brand: null,
      demo_payment_result: null,
      virtual_tracking_code: null,
      tracking_status: "PLACE_ORDER",
      tracking_timestamps: {
        PLACE_ORDER: expect.any(String),
        PREPARING: null,
        SHIPPED: null,
        DELIVERED: null
      }
    });
    expect(legacyDetail.status_history).toHaveLength(1);
    expect(legacyDetail.status_history[0]).toMatchObject({
      from_status: null,
      to_status: "pending",
      actor_role: "customer",
      actor_name: "Test Customer",
      event_description: "Đơn hàng được tạo.",
      changed_at: expect.any(String)
    });
    expect((await json(await request("/api/orders/", {}, token))).total).toBe(1);

    const cancelled = await request(`/api/orders/${created.order_id}/cancel`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Test cancellation" })
    }, token);
    expect(cancelled.status).toBe(200);
    const cancellation = await json(cancelled);
    expect(cancellation.status).toBe("cancelled");
    expect(cancellation.status_history).toHaveLength(2);
    expect(cancellation.status_history[1]).toMatchObject({
      from_status: "pending",
      to_status: "cancelled",
      actor_role: "customer"
    });
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10").first<{ stock: number }>())?.stock).toBe(3);

    const repeatedCancel = await request(`/api/orders/${created.order_id}/cancel`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Second attempt" })
    }, token);
    expect(repeatedCancel.status).toBe(400);
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10").first<{ stock: number }>())?.stock).toBe(3);
  });

  it("creates only one order for simultaneous requests using the same idempotency key", async () => {
    const token = await createAccessToken(1, secret);
    const responses = await Promise.all([
      createOrder(token, "checkout-concurrent-replay-001", 1),
      createOrder(token, "checkout-concurrent-replay-001", 1)
    ]);
    expect(responses.map(response => response.status)).toEqual([201, 201]);
    const results = await Promise.all(responses.map(json));
    expect(results[0].order_id).toBe(results[1].order_id);
    const orderCount = await env.DB.prepare("SELECT COUNT(*) AS count FROM orders")
      .first<{ count: number }>();
    const product = await env.DB.prepare("SELECT stock FROM products WHERE id = 10")
      .first<{ stock: number }>();
    expect(orderCount?.count).toBe(1);
    expect(product?.stock).toBe(2);
  });

  it("replays a committed checkout after retry and rejects a different payload for that key", async () => {
    const token = await createAccessToken(1, secret);
    const key = "checkout-timeout-retry-001";
    const first = await createOrder(token, key, 1);
    const replay = await createOrder(token, key, 1);
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect((await json(replay)).order_id).toBe((await json(first)).order_id);

    const changedPayload = await createOrder(token, key, 2);
    expect(changedPayload.status).toBe(409);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM orders")
      .first<{ count: number }>())?.count).toBe(1);
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10")
      .first<{ stock: number }>())?.stock).toBe(2);
  });

  it("keeps bank transfers unpaid until Admin confirmation and enforces order transitions", async () => {
    const customerToken = await createAccessToken(1, secret);
    const checkout = await createOrder(customerToken, "checkout-bank-transfer-001", 1, "bank_transfer");
    expect(checkout.status).toBe(201);
    const checkoutResult = await json(checkout);
    expect(checkoutResult.payment_status).toBe("unpaid");

    const orderId = checkoutResult.order_id as number;
    const statusPath = `/api/orders/admin/${orderId}/status`;
    const customerStatusUpdate = await request(statusPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "confirmed" })
    }, customerToken);
    expect(customerStatusUpdate.status).toBe(403);

    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const confirm = await request(`/api/orders/admin/${orderId}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "confirmed" })
    }, adminToken);
    expect(confirm.status).toBe(200);
    const confirmedOrder = await json(await request(`/api/orders/${orderId}`, {}, customerToken));
    expect(confirmedOrder).toMatchObject({
      status: "confirmed",
      tracking_status: "PREPARING",
      tracking_timestamps: { PREPARING: expect.any(String) },
      payment_status: "unpaid"
    });
    expect(confirmedOrder.status_history.map((event: Record<string, unknown>) => event.to_status))
      .toEqual(["pending", "confirmed"]);
    expect(confirmedOrder.status_history[1]).toMatchObject({
      from_status: "pending",
      to_status: "confirmed",
      actor_role: "admin",
      actor_name: "Test Customer",
      changed_at: expect.any(String)
    });
    const confirmedAt = confirmedOrder.tracking_timestamps.PREPARING;

    const skipStep = await request(`/api/orders/admin/${orderId}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "delivered" })
    }, adminToken);
    expect(skipStep.status).toBe(400);

    for (const [status, trackingStatus, timestamp] of [
      ["preparing", "PREPARING", "PREPARING"],
      ["shipping", "SHIPPED", "SHIPPED"],
      ["delivered", "DELIVERED", "DELIVERED"]
    ]) {
      const update = await request(statusPath, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status })
      }, adminToken);
      expect(update.status).toBe(200);
      const updatedCustomerOrder = await json(await request(`/api/orders/${orderId}`, {}, customerToken));
      expect(updatedCustomerOrder).toMatchObject({
        status,
        tracking_status: trackingStatus,
        payment_status: "unpaid"
      });
      expect(updatedCustomerOrder.tracking_timestamps[timestamp]).toEqual(expect.any(String));
      expect(updatedCustomerOrder.status_history[updatedCustomerOrder.status_history.length - 1]).toMatchObject({
        to_status: status,
        actor_role: "admin",
        changed_at: expect.any(String)
      });
      if (status === "preparing") {
        expect(updatedCustomerOrder.tracking_timestamps.PREPARING).toBe(confirmedAt);
      }
    }

    const reverseStep = await request(statusPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "shipping" })
    }, adminToken);
    expect(reverseStep.status).toBe(400);
    expect((await json(await request(`/api/orders/${orderId}`, {}, customerToken))).payment_status).toBe("unpaid");

    const paid = await request(`/api/orders/admin/${orderId}/payment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "paid" })
    }, adminToken);
    expect(paid.status).toBe(200);
    const adminDetail = await request(`/api/orders/admin/${orderId}`, {}, adminToken);
    expect((await json(adminDetail)).user_email).toBe("customer@example.com");
    const adminPage = await request("/api/orders/admin/all?search=customer", {}, adminToken);
    expect((await json(adminPage)).total).toBe(1);
    const summary = await json(await request("/api/orders/admin/summary", {}, adminToken));
    expect(summary.revenue_total).toBe(800);

    const refunded = await request(`/api/orders/admin/${orderId}/payment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "refunded" })
    }, adminToken);
    expect(refunded.status).toBe(200);
    const reversedPayment = await request(`/api/orders/admin/${orderId}/payment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "paid" })
    }, adminToken);
    expect(reversedPayment.status).toBe(400);
  });

  it("does not invent status history for legacy orders without recorded events", async () => {
    const token = await createAccessToken(1, secret);
    const createdAt = "2024-02-03T04:05:06.000Z";
    const inserted = await env.DB.prepare(`INSERT INTO orders (
      user_id, recipient_name, recipient_phone, shipping_address, total_amount,
      payment_method, payment_status, status, created_at
    ) VALUES (1, 'Legacy Recipient', '0900000000', '1 Legacy Street', 800, 'cod', 'unpaid', 'shipping', ?)
    RETURNING id`)
      .bind(createdAt).first<{ id: number }>();
    expect(inserted).toBeTruthy();

    const detail = await json(await request(`/api/orders/${inserted?.id}`, {}, token));
    expect(detail.status_history).toEqual([]);
    expect(detail.tracking_timestamps.PLACE_ORDER).toBe(createdAt);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM order_status_history WHERE order_id = ?")
      .bind(inserted?.id).first<{ count: number }>())?.count).toBe(0);
  });

  it("records one history event under concurrent status updates and leaves payment independent", async () => {
    const customerToken = await createAccessToken(1, secret);
    const checkout = await createOrder(customerToken, "history-race-order-001", 1);
    const orderId = (await json(checkout)).order_id as number;
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const statusPath = `/api/orders/admin/${orderId}/status`;
    const update = (status: string) => request(statusPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status })
    }, adminToken);

    const responses = await Promise.all([update("confirmed"), update("confirmed")]);
    expect(responses.some(response => response.status === 200)).toBe(true);
    expect(responses.every(response => [200, 400, 409].includes(response.status))).toBe(true);

    const order = await json(await request(`/api/orders/${orderId}`, {}, customerToken));
    const historyRows = await env.DB.prepare(`SELECT from_status, to_status, actor_role, event_key
      FROM order_status_history WHERE order_id = ? ORDER BY id`)
      .bind(orderId).all<{ from_status: string | null; to_status: string; actor_role: string; event_key: string }>();
    expect(historyRows.results).toHaveLength(2);
    expect(historyRows.results[0].to_status).toBe("pending");
    expect(historyRows.results[1].from_status).toBe("pending");
    expect(historyRows.results[1].to_status).toBe("confirmed");
    expect(historyRows.results[1].actor_role).toBe("admin");
    expect(new Set(historyRows.results.map(row => row.event_key)).size).toBe(2);

    const repeated = await update(order.status);
    expect(repeated.status).toBe(200);
    const historyCount = await env.DB.prepare("SELECT COUNT(*) AS count FROM order_status_history WHERE order_id = ?")
      .bind(orderId).first<{ count: number }>();
    expect(historyCount?.count).toBe(2);
    expect(order.payment_status).toBe("unpaid");

    const updatePayment = () => request(`/api/orders/admin/${orderId}/payment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "paid" })
    }, adminToken);
    const paymentUpdates = await Promise.all([updatePayment(), updatePayment()]);
    expect(paymentUpdates.every(response => [200, 409].includes(response.status))).toBe(true);
    const afterPayment = await json(await request(`/api/orders/${orderId}`, {}, customerToken));
    expect(afterPayment).toMatchObject({ status: "confirmed", payment_status: "paid" });
    expect(afterPayment.status_history).toHaveLength(2);
  });

  it("rolls back status and inventory changes when recording history fails", async () => {
    const customerToken = await createAccessToken(1, secret);
    const checkout = await createOrder(customerToken, "history-transaction-failure-001", 1);
    const orderId = (await json(checkout)).order_id as number;
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    await env.DB.prepare(`CREATE TRIGGER reject_cancel_history
      BEFORE INSERT ON order_status_history
      WHEN NEW.to_status = 'cancelled'
      BEGIN SELECT RAISE(ABORT, 'forced history insert failure'); END`).run();

    try {
      const response = await request(`/api/orders/admin/${orderId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "cancelled" })
      }, adminToken);
      expect(response.status).toBe(500);
      expect((await env.DB.prepare("SELECT status FROM orders WHERE id = ?")
        .bind(orderId).first<{ status: string }>())?.status).toBe("pending");
      expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10")
        .first<{ stock: number }>())?.stock).toBe(2);
      expect((await env.DB.prepare("SELECT stock_deducted FROM order_items WHERE order_id = ?")
        .bind(orderId).first<{ stock_deducted: number }>())?.stock_deducted).toBe(1);
      expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM order_status_history WHERE order_id = ?")
        .bind(orderId).first<{ count: number }>())?.count).toBe(1);
    } finally {
      await env.DB.prepare("DROP TRIGGER IF EXISTS reject_cancel_history").run();
    }
  });

  it("rejects simulated payments, demo cards, and card data from new orders", async () => {
    const token = await createAccessToken(1, secret);
    const cardDataRejected = await request("/api/orders/", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "simulation-card-data-rejected-001"
      },
      body: JSON.stringify({
        recipient_name: "Test Recipient",
        recipient_phone: "0900000000",
        shipping_address: "1 Test Street, Ho Chi Minh City",
        payment_method: "simulation",
        demo_checkout: true,
        shipping_method: "standard",
        card_number: "redacted",
        expiry_date: "redacted",
        cvv: "redacted",
        items: [{ product_id: 10, quantity: 1 }]
      })
    }, token);
    expect(cardDataRejected.status).toBe(422);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM orders").first<{ count: number }>())?.count).toBe(0);

    const simulatedPayment = await createOrder(
      token,
      "simulation-payment-disabled-001",
      1,
      "simulation",
      { shippingMethod: "express" }
    );
    expect(simulatedPayment.status).toBe(422);

    const legacyCardMethod = await createOrder(
      token,
      "legacy-card-method-disabled-001",
      1,
      "credit_card_demo",
      { shippingMethod: "standard" }
    );
    expect(legacyCardMethod.status).toBe(422);
    const orderColumns = await env.DB.prepare("PRAGMA table_info(orders)").all<{ name: string }>();
    expect(orderColumns.results.map(column => column.name)).not.toEqual(
      expect.arrayContaining(["card_number", "pan", "expiry_date", "cvv", "cardholder_name"])
    );
  });

  it("creates demo COD orders without marking them as simulated payments", async () => {
    const token = await createAccessToken(1, secret);
    const response = await createOrder(
      token,
      "demo-cod-checkout-001",
      1,
      "cod",
      { shippingMethod: "standard" }
    );

    expect(response.status).toBe(201);
    const order = await json(response);
    expect(order).toMatchObject({
      payment_method: "cod",
      payment_status: "unpaid",
      demo_checkout: true,
      shipping_method: "standard",
      shipping_fee: 0,
      demo_payment_brand: null,
      demo_payment_result: null,
      tracking_status: "PLACE_ORDER"
    });
    expect(order).not.toHaveProperty("demo_card_case");
    const stored = await env.DB.prepare(`SELECT payment_method, payment_status,
        demo_payment_brand, demo_payment_result
      FROM orders WHERE id = ?`)
      .bind(order.order_id).first<Record<string, unknown>>();
    expect(stored).toEqual({
      payment_method: "cod",
      payment_status: "unpaid",
      demo_payment_brand: null,
      demo_payment_result: null
    });
  });

  it("prices each demo shipping method on the server and binds it to checkout idempotency", async () => {
    const token = await createAccessToken(1, secret);
    const trackingCodes = new Set<string>();
    const methods = [
      { id: "standard", fee: 0, total: 800 },
      { id: "express", fee: 30_000, total: 30_800 },
      { id: "same_day", fee: 50_000, total: 50_800 }
    ];
    for (const [index, method] of methods.entries()) {
      const response = await createOrder(
        token,
        `demo-shipping-${index}-001`,
        1,
        "cod",
        { shippingMethod: method.id }
      );
      expect(response.status).toBe(201);
      const result = await json(response);
      expect(result).toMatchObject({
        shipping_method: method.id,
        shipping_fee: method.fee,
        total_amount: method.total
      });
      expect(result.virtual_tracking_code).toMatch(/^HDZ-[A-F0-9]{32}$/);
      trackingCodes.add(result.virtual_tracking_code as string);
      // Finish processing before placing another order for the same basket.
      await env.DB.prepare("UPDATE orders SET status='confirmed' WHERE id=?").bind(result.order_id).run();
    }
    expect(trackingCodes.size).toBe(methods.length);

    const changedShipping = await createOrder(
      token,
      "demo-shipping-0-001",
      1,
      "cod",
      { shippingMethod: "express" }
    );
    expect(changedShipping.status).toBe(409);

    const invalidMethod = await createOrder(
      token,
      "demo-shipping-invalid-001",
      1,
      "cod",
      { shippingMethod: "overnight" }
    );
    expect(invalidMethod.status).toBe(422);
  });

  it("restricts virtual tracking lookup to owners and status updates to Admin", async () => {
    const customerToken = await createAccessToken(1, secret);
    const checkout = await createOrder(
      customerToken,
      "demo-tracking-flow-001",
      1,
      "cod",
      { shippingMethod: "standard" }
    );
    const created = await json(checkout);
    const orderId = created.order_id as number;
    const trackingCode = created.virtual_tracking_code as string;
    const trackingLookup = await request(`/api/orders/tracking/${trackingCode}`, {}, customerToken);
    expect(trackingLookup.status).toBe(200);
    expect(await json(trackingLookup)).toMatchObject({
      tracking_status: "PLACE_ORDER",
      tracking_timestamps: {
        PLACE_ORDER: expect.any(String),
        PREPARING: null,
        SHIPPED: null,
        DELIVERED: null
      },
      status_history: [{
        from_status: null,
        to_status: "pending",
        actor_role: "customer",
        changed_at: expect.any(String)
      }]
    });
    expect((await request(`/api/orders/tracking/${trackingCode}`, {})).status).toBe(401);
    expect((await request("/api/orders/tracking/not-a-code", {}, customerToken)).status).toBe(422);
    expect((await request(`/api/orders/tracking/HDZ-${"A".repeat(32)}`, {}, customerToken)).status).toBe(404);

    await env.DB.prepare(`INSERT INTO users (
      id, full_name, email, email_normalized, password_hash, role, created_at
    ) VALUES (2, 'Other Customer', 'other-tracking@example.com', 'other-tracking@example.com', ?, 'customer', ?)`)
      .bind(customerHash, new Date().toISOString()).run();
    const otherToken = await createAccessToken(2, secret);
    expect((await request(`/api/orders/tracking/${trackingCode}`, {}, otherToken)).status).toBe(404);
    expect((await request(`/api/orders/${orderId}`, {}, otherToken)).status).toBe(404);

    const trackingPath = `/api/orders/admin/${orderId}/tracking`;
    const statusPath = `/api/orders/admin/${orderId}/status`;
    expect((await request(trackingPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tracking_status: "DELIVERED" })
    }, customerToken)).status).toBe(403);
    expect((await request(statusPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "cancelled" })
    }, customerToken)).status).toBe(403);
    expect((await request(trackingPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tracking_status: "PREPARING" })
    })).status).toBe(401);

    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const skipStep = await request(trackingPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tracking_status: "DELIVERED" })
    }, adminToken);
    expect(skipStep.status).toBe(400);

    const legacyStatus = await request(trackingPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ virtual_tracking_status: "processing" })
    }, adminToken);
    expect(legacyStatus.status).toBe(422);

    const bypassTracking = await request(`/api/orders/admin/${orderId}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "delivered" })
    }, adminToken);
    expect(bypassTracking.status).toBe(409);

    const firstMilestone = await request(trackingPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tracking_status: "PREPARING" })
    }, adminToken);
    expect(firstMilestone.status).toBe(200);
    const firstMilestoneResult = await json(firstMilestone);
    expect((await json(await request(`/api/orders/${orderId}`, {}, customerToken))).status).toBe("confirmed");

    const preparing = await request(statusPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "preparing" })
    }, adminToken);
    expect(preparing.status).toBe(200);
    const customerPreparingOrder = await json(await request(`/api/orders/${orderId}`, {}, customerToken));
    expect(customerPreparingOrder).toMatchObject({
      status: "preparing",
      tracking_status: "PREPARING",
      tracking_timestamps: { PREPARING: expect.any(String) },
      payment_status: "unpaid"
    });
    expect(customerPreparingOrder.tracking_timestamps.PREPARING)
      .toBe(firstMilestoneResult.tracking_timestamps.PREPARING);

    for (const trackingStatus of ["SHIPPED", "DELIVERED"]) {
      const update = await request(trackingPath, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tracking_status: trackingStatus })
      }, adminToken);
      expect(update.status).toBe(200);
      const updated = await json(update);
      expect(updated.tracking_status).toBe(trackingStatus);
      expect(updated.tracking_timestamps[trackingStatus]).toEqual(expect.any(String));
    }
    expect((await env.DB.prepare("SELECT payment_status FROM orders WHERE id = ?")
      .bind(orderId).first<{ payment_status: string }>())?.payment_status).toBe("unpaid");

    const finalOrder = await json(await request(`/api/orders/${orderId}`, {}, customerToken));
    expect(finalOrder).toMatchObject({
      status: "delivered",
      tracking_status: "DELIVERED"
    });
    expect(finalOrder.tracking_timestamps).toMatchObject({
      PLACE_ORDER: expect.any(String),
      PREPARING: expect.any(String),
      SHIPPED: expect.any(String),
      DELIVERED: expect.any(String)
    });
    const markCodPaid = await request(`/api/orders/admin/${orderId}/payment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "paid" })
    }, adminToken);
    expect(markCodPaid.status).toBe(200);
    expect((await json(await request(`/api/orders/${orderId}`, {}, customerToken))).payment_status).toBe("paid");
  });

  it("allows rate-limited guest tracking with the order email without exposing customer details", async () => {
    const token = await createAccessToken(1, secret);
    const preflight = await request("/api/orders/tracking/lookup", {
      method: "OPTIONS",
      headers: {
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type"
      }
    }, undefined, "http://localhost:5501");
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5501");

    const checkout = await createOrder(
      token,
      "guest-tracking-lookup-001",
      1,
      "cod",
      { shippingMethod: "standard" }
    );
    const created = await json(checkout);
    const trackingCode = created.virtual_tracking_code as string;
    const headers = {
      "Content-Type": "application/json",
      "CF-Connecting-IP": "198.51.100.45"
    };
    const lookup = (email: string, code = trackingCode) => request(
      "/api/orders/tracking/lookup",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ email, tracking_code: code })
      }
    );

    const success = await lookup("customer@example.com");
    expect(success.status).toBe(200);
    const result = await json(success);
    expect(result).toMatchObject({
      order_id: created.order_id,
      virtual_tracking_code: trackingCode,
      order_status: "pending",
      tracking_status: "PLACE_ORDER",
      checkout_gate: "ready"
    });
    expect(result).not.toHaveProperty("recipient_name");
    expect(result).not.toHaveProperty("recipient_phone");
    expect(result).not.toHaveProperty("shipping_address");
    expect(result).not.toHaveProperty("shipping_details");
    expect(result).not.toHaveProperty("user_email");
    expect(result).not.toHaveProperty("status_history");

    const wrongEmail = await lookup("other@example.com");
    const invalidCode = await lookup("customer@example.com", `HDZ-${"A".repeat(32)}`);
    expect(wrongEmail.status).toBe(404);
    expect(invalidCode.status).toBe(404);
    expect(await json(wrongEmail)).toEqual(await json(invalidCode));

    for (let attempt = 0; attempt < 8; attempt++) {
      expect((await lookup("other@example.com")).status).toBe(404);
    }
    expect((await lookup("other@example.com")).status).toBe(429);
  });

  it("makes Admin cancellation terminal and keeps the last customer tracking milestone", async () => {
    const customerToken = await createAccessToken(1, secret);
    const checkout = await createOrder(
      customerToken,
      "demo-cancel-terminal-001",
      1,
      "cod",
      { shippingMethod: "standard" }
    );
    const orderId = (await json(checkout)).order_id as number;
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const statusPath = `/api/orders/admin/${orderId}/status`;

    const cancel = await request(statusPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "cancelled" })
    }, adminToken);
    expect(cancel.status).toBe(200);
    const cancellation = await json(cancel);
    expect(cancellation.status_history).toHaveLength(2);
    expect(cancellation.status_history[1]).toMatchObject({
      from_status: "pending",
      to_status: "cancelled",
      actor_role: "admin",
      changed_at: expect.any(String)
    });
    expect(await json(await request(`/api/orders/${orderId}`, {}, customerToken))).toMatchObject({
      status: "cancelled",
      tracking_status: "PLACE_ORDER",
      tracking_timestamps: {
        PLACE_ORDER: expect.any(String),
        PREPARING: null,
        SHIPPED: null,
        DELIVERED: null
      }
    });

    const resumeTracking = await request(`/api/orders/admin/${orderId}/tracking`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tracking_status: "PREPARING" })
    }, adminToken);
    expect(resumeTracking.status).toBe(400);

    const resumeStatus = await request(statusPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "confirmed" })
    }, adminToken);
    expect(resumeStatus.status).toBe(409);
  });

  it.each([
    { status: "pending", transitions: [], expectedStock: 3, expectedDeducted: 0 },
    { status: "confirmed", transitions: ["confirmed"], expectedStock: 3, expectedDeducted: 0 },
    { status: "preparing", transitions: ["confirmed", "preparing"], expectedStock: 3, expectedDeducted: 0 },
    { status: "shipping", transitions: ["confirmed", "preparing", "shipping"], expectedStock: 2, expectedDeducted: 1 }
  ])("applies safe stock handling when Admin cancels a $status order", async ({
    status,
    transitions,
    expectedStock,
    expectedDeducted
  }) => {
    const customerToken = await createAccessToken(1, secret);
    const checkout = await createOrder(customerToken, `cancel-stock-${status}-001`, 1);
    const orderId = (await json(checkout)).order_id as number;
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const statusPath = `/api/orders/admin/${orderId}/status`;

    for (const nextStatus of transitions) {
      const update = await request(statusPath, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus })
      }, adminToken);
      expect(update.status).toBe(200);
    }

    const cancel = await request(statusPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "cancelled" })
    }, adminToken);
    expect(cancel.status).toBe(200);
    expect((await json(cancel)).status).toBe("cancelled");
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10")
      .first<{ stock: number }>())?.stock).toBe(expectedStock);
    expect((await env.DB.prepare("SELECT stock_deducted FROM order_items WHERE order_id = ?")
      .bind(orderId).first<{ stock_deducted: number }>())?.stock_deducted).toBe(expectedDeducted);
  });

  it("does not restore inventory twice when concurrent Admin cancellations race", async () => {
    const customerToken = await createAccessToken(1, secret);
    const checkout = await createOrder(customerToken, "cancel-stock-concurrent-001", 1);
    const orderId = (await json(checkout)).order_id as number;
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const cancel = () => request(`/api/orders/admin/${orderId}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "cancelled" })
    }, adminToken);

    const responses = await Promise.all([cancel(), cancel()]);
    expect(responses.some(response => response.status === 200)).toBe(true);
    expect(responses.every(response => [200, 409].includes(response.status))).toBe(true);
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10")
      .first<{ stock: number }>())?.stock).toBe(3);
    expect((await env.DB.prepare("SELECT stock_deducted FROM order_items WHERE order_id = ?")
      .bind(orderId).first<{ stock_deducted: number }>())?.stock_deducted).toBe(0);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS count FROM order_status_history
      WHERE order_id = ? AND to_status = 'cancelled'`)
      .bind(orderId).first<{ count: number }>())?.count).toBe(1);
  });

  it("keeps cancellation terminal on a repeated Admin request without restoring stock again", async () => {
    const customerToken = await createAccessToken(1, secret);
    const checkout = await createOrder(customerToken, "cancel-stock-retry-001", 1);
    const orderId = (await json(checkout)).order_id as number;
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const statusPath = `/api/orders/admin/${orderId}/status`;
    const cancel = () => request(statusPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "cancelled" })
    }, adminToken);

    expect((await cancel()).status).toBe(200);
    const retry = await cancel();
    expect(retry.status).toBe(200);
    expect((await json(retry)).status).toBe("cancelled");
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10")
      .first<{ stock: number }>())?.stock).toBe(3);
    expect((await env.DB.prepare("SELECT stock_deducted FROM order_items WHERE order_id = ?")
      .bind(orderId).first<{ stock_deducted: number }>())?.stock_deducted).toBe(0);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS count FROM order_status_history
      WHERE order_id = ? AND to_status = 'cancelled'`)
      .bind(orderId).first<{ count: number }>())?.count).toBe(1);
  });

  it("rejects cancellation after delivery without restoring inventory", async () => {
    const customerToken = await createAccessToken(1, secret);
    const checkout = await createOrder(customerToken, "cancel-delivered-001", 1);
    const orderId = (await json(checkout)).order_id as number;
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const statusPath = `/api/orders/admin/${orderId}/status`;

    for (const status of ["confirmed", "preparing", "shipping", "delivered"]) {
      const update = await request(statusPath, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status })
      }, adminToken);
      expect(update.status).toBe(200);
    }

    const cancel = await request(statusPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "cancelled" })
    }, adminToken);
    expect(cancel.status).toBe(400);
    expect((await env.DB.prepare("SELECT status FROM orders WHERE id = ?")
      .bind(orderId).first<{ status: string }>())?.status).toBe("delivered");
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10")
      .first<{ stock: number }>())?.stock).toBe(2);
  });

  it("restricts customer cancellation to their own pending order", async () => {
    const customerToken = await createAccessToken(1, secret);
    const checkout = await createOrder(customerToken, "cancel-customer-owner-001", 1);
    const orderId = (await json(checkout)).order_id as number;
    await env.DB.prepare(`INSERT INTO users (
      id, full_name, email, email_normalized, password_hash, role, created_at
    ) VALUES (2, 'Other Customer', 'other@example.com', 'other@example.com', ?, 'customer', ?)`)
      .bind(customerHash, new Date().toISOString()).run();
    const otherToken = await createAccessToken(2, secret);
    const cancelPath = `/api/orders/${orderId}/cancel`;

    const otherCustomer = await request(cancelPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    }, otherToken);
    expect(otherCustomer.status).toBe(404);
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10")
      .first<{ stock: number }>())?.stock).toBe(2);

    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const confirmed = await request(`/api/orders/admin/${orderId}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "confirmed" })
    }, adminToken);
    expect(confirmed.status).toBe(200);

    const owner = await request(cancelPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    }, customerToken);
    expect(owner.status).toBe(400);
    expect((await env.DB.prepare("SELECT status FROM orders WHERE id = ?")
      .bind(orderId).first<{ status: string }>())?.status).toBe("confirmed");
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10")
      .first<{ stock: number }>())?.stock).toBe(2);
  });

  it("does not expose a customer's orders to another authenticated account", async () => {
    const ownerToken = await createAccessToken(1, secret);
    const checkout = await createOrder(ownerToken, "checkout-owner-only-001", 1);
    const orderId = (await json(checkout)).order_id as number;
    await env.DB.prepare(`INSERT INTO users (
      id, full_name, email, email_normalized, password_hash, role, created_at
    ) VALUES (2, 'Other Customer', 'other@example.com', 'other@example.com', ?, 'customer', ?)`)
      .bind(customerHash, new Date().toISOString()).run();
    const otherToken = await createAccessToken(2, secret);

    expect((await request(`/api/orders/${orderId}`, {}, otherToken)).status).toBe(404);
    expect((await json(await request("/api/orders/", {}, otherToken))).total).toBe(0);
  });

  it("rejects insufficient stock without creating an order", async () => {
    const token = await createAccessToken(1, secret);
    const response = await createOrder(token, "checkout-out-of-stock-001", 4);
    expect(response.status).toBe(409);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM orders").first<{ count: number }>())?.count).toBe(0);
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10").first<{ stock: number }>())?.stock).toBe(3);
  });

  it("allows only one simultaneous checkout for the final unit", async () => {
    await env.DB.prepare("UPDATE products SET stock = 1 WHERE id = 10").run();
    const token = await createAccessToken(1, secret);
    const responses = await Promise.all([
      createOrder(token, "checkout-concurrent-001", 1),
      createOrder(token, "checkout-concurrent-002", 1)
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
    expect((await env.DB.prepare("SELECT stock FROM products WHERE id = 10").first<{ stock: number }>())?.stock).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM orders").first<{ count: number }>())?.count).toBe(1);
  });

  it("does not allow cross-origin browser access from an unlisted origin", async () => {
    for (const method of ["GET", "OPTIONS"]) {
      const response = await SELF.fetch(new Request("https://hoangdz-store-api.test/health", {
        method,
        headers: {
          Origin: "https://attacker.example",
          ...(method === "OPTIONS"
            ? {
              "Access-Control-Request-Method": "GET",
              "Access-Control-Request-Headers": "authorization,content-type"
            }
            : {})
        }
      }));
      expect(response.status).toBe(403);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    }
  });

  it("applies CORS to local GET, API errors, and preflight requests", async () => {
    const localOrigins = [
      "http://localhost:5500",
      "http://127.0.0.1:5500",
      "http://localhost:5501",
      "http://127.0.0.1:5501"
    ];
    for (const origin of localOrigins) {
      const products = await request("/api/products", {}, undefined, origin);
      expect(products.status).toBe(200);
      expect(products.headers.get("Access-Control-Allow-Origin")).toBe(origin);

      const unauthorized = await request("/api/orders/", {}, undefined, origin);
      expect(unauthorized.status).toBe(401);
      expect(unauthorized.headers.get("Access-Control-Allow-Origin")).toBe(origin);

      const failedLogin = await request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "customer@example.com", password: "wrong password" })
      }, undefined, origin);
      expect(failedLogin.status).toBe(401);
      expect(failedLogin.headers.get("Access-Control-Allow-Origin")).toBe(origin);

      const preflight = await request("/api/products", {
        method: "OPTIONS",
        headers: {
          "Access-Control-Request-Method": "GET",
          "Access-Control-Request-Headers": "authorization,content-type,idempotency-key"
        }
      }, undefined, origin);
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(origin);
      expect(preflight.headers.get("Access-Control-Allow-Methods")?.split(",").map(value => value.trim()))
        .toContain("GET");
      const allowedHeaders = preflight.headers.get("Access-Control-Allow-Headers")
        ?.split(",").map(value => value.trim().toLowerCase());
      expect(allowedHeaders).toEqual(expect.arrayContaining([
        "authorization",
        "content-type",
        "idempotency-key"
      ]));
    }
  });

  it("preserves CORS on configuration errors and handles preflight before secrets are configured", async () => {
    const unconfiguredEnv = {
      DB: env.DB,
      SECRET_KEY: "",
      CORS_ORIGINS: "http://localhost:5500,http://127.0.0.1:5500,http://localhost:5501,http://127.0.0.1:5501"
    };
    for (const origin of [
      "http://localhost:5500",
      "http://127.0.0.1:5500",
      "http://localhost:5501",
      "http://127.0.0.1:5501"
    ]) {
      const failedRequest = await worker.fetch(new Request("https://hoangdz-store-api.test/health", {
        headers: { Origin: origin }
      }), unconfiguredEnv);
      expect(failedRequest.status).toBe(503);
      expect(failedRequest.headers.get("Access-Control-Allow-Origin")).toBe(origin);

      const preflight = await worker.fetch(new Request("https://hoangdz-store-api.test/health", {
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "GET"
        }
      }), unconfiguredEnv);
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    }
  });

  it("reports the effective checkout freeze only on the DEV host without caching", async () => {
    const path = "/api/dev/checkout-freeze?nonce=probe";
    for (const freeze of ["true", "false"]) {
      const response = await worker.fetch(new Request(
        "https://hoangdz-store-api-dev.hoangdz0283.workers.dev" + path
      ), { ...env, CHECKOUT_WRITE_FREEZE: freeze });
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.json()).toEqual({ freeze, nonce: "probe" });
    }
    expect((await request(path)).status).not.toBe(200);
  });

  it("blocks checkout writes while the DEV maintenance freeze is active", async () => {
    const frozenEnv = { ...env, CHECKOUT_WRITE_FREEZE: "true" };
    const before = await env.DB.prepare("SELECT COUNT(*) AS count FROM orders").first<{ count: number }>();
    const blockedRequests = [
      new Request("https://hoangdz-store-api.test/api/payments/vnpay/return", { method: "POST" }),
      new Request("https://hoangdz-store-api.test/api/orders/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}"
      }),
      new Request("https://hoangdz-store-api.test/api/payments/card/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}"
      }),
      new Request("https://hoangdz-store-api.test/api/payments/vnpay/ipn"),
      new Request("https://hoangdz-store-api.test/api/admin/fraud-assessments/1/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}"
      })
    ];
    for (const blockedRequest of blockedRequests) {
      expect((await worker.fetch(blockedRequest, frozenEnv)).status).toBe(503);
    }
    expect((await worker.fetch(
      new Request("https://hoangdz-store-api.test/health"),
      frozenEnv
    )).status).toBe(200);
    const after = await env.DB.prepare("SELECT COUNT(*) AS count FROM orders").first<{ count: number }>();
    expect(after?.count).toBe(before?.count);
  });

  it("uses FAQ and current product data without claiming that AI is connected", async () => {
    const status = await request("/api/chatbot/status");
    const statusBody = await json(status);
    expect(statusBody.available).toBe(true);
    expect(statusBody.chat_available).toBe(true);
    expect(statusBody.ai_configured).toBe(false);
    expect(statusBody.model_access_verified).toBe(false);
    expect(statusBody.message).toBe("Chưa kết nối AI, đang dùng tìm kiếm và FAQ.");

    const faq = await request("/api/chatbot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Shop có hỗ trợ chuyển khoản không?" })
    });
    expect(faq.status).toBe(200);
    expect((await json(faq)).reply).toContain("chuyển khoản thủ công");

    const purchaseGuide = await request("/api/chatbot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Hướng dẫn đặt hàng" })
    });
    expect((await json(purchaseGuide)).reply).toContain("thêm vào giỏ");

    const chat = await request("/api/chatbot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Tìm Test Laptop" })
    });
    expect(chat.status).toBe(200);
    const productReply = (await json(chat)).reply as string;
    expect(productReply).toContain("Test Laptop");
    expect(productReply).toContain("800");

    const clarification = await request("/api/chatbot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Tư vấn sản phẩm" })
    });
    const clarificationBody = await json(clarification);
    expect(clarificationBody.mode).toBe("clarification");
    expect(clarificationBody.reply).toContain("ngân sách");
    await env.DB.prepare(`INSERT INTO products (
      id, name, category, price, sale_price, image, brand, stock, specifications, is_active
    ) VALUES (12, 'Test Speaker', 'audio', 100, NULL, NULL, 'Test', 5, NULL, 1)`).run();
    await env.DB.prepare(`INSERT INTO products (
      id, name, category, price, sale_price, image, brand, stock, specifications, is_active
    ) VALUES (13, 'Mac mini M4', 'laptop', 700, NULL, NULL, 'Apple', 5, NULL, 1)`).run();
    const recommendation = await request("/api/chatbot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "10 triệu, laptop để học tập",
        history: [
          { role: "user", content: "Tư vấn sản phẩm" },
          { role: "assistant", content: clarificationBody.reply }
        ]
      })
    });
    const recommendationBody = await json(recommendation);
    expect(recommendationBody.reply).toContain("Test Laptop");
    expect(recommendationBody.recommendations.map((item: { id: number }) => item.id)).toContain(10);
    expect(recommendationBody.recommendations.map((item: { id: number }) => item.id)).toEqual([10]);
  });

  it("compares only explicitly named products from D1", async () => {
    await env.DB.prepare(`INSERT INTO products (
      id, name, category, price, sale_price, image, brand, stock, specifications, is_active
    ) VALUES (11, 'Study Laptop Plus', 'laptop', 1500, NULL, NULL, 'Test', 2, ?, 1)`)
      .bind(JSON.stringify({ memory: "16GB", processor: "Example CPU" })).run();

    const response = await request("/api/chatbot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "So sánh Test Laptop với Study Laptop Plus" })
    });
    expect(response.status).toBe(200);
    const result = await json(response);
    expect(result.mode).toBe("comparison");
    expect(result.recommendations.map((product: { id: number }) => product.id)).toEqual([10, 11]);
    expect(result.reply).toContain("Test Laptop");
    expect(result.reply).toContain("Study Laptop Plus");
  });

  it("uses mocked Workers AI only to select recommendations already found in D1", async () => {
    const run = vi.fn(async (
      _model: string,
      _input: {
        messages: Array<{ role: "user"; content: string }>;
        max_tokens: number;
        temperature: number;
      },
      _options: { signal: AbortSignal }
    ) => ({ response: "{\"product_ids\":[10,999,10]}" }));
    const aiEnv = {
      DB: env.DB,
      SECRET_KEY: secret,
      CORS_ORIGINS: "https://hoangdzstore.pages.dev",
      AI: { run } as unknown as NonNullable<AiEnvironment["AI"]>,
      AI_PROVIDER: "workers-ai" as const,
      AI_MODEL: "mock-model"
    };

    const recommendation = await worker.fetch(new Request("https://hoangdz-store-api.test/api/chatbot/chat", {
      method: "POST",
      headers: {
        Origin: "https://hoangdzstore.pages.dev",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        message: "Gợi ý Test Laptop cho sinh viên dưới 10 triệu, email private-person@example.invalid"
      })
    }), aiEnv);
    expect(recommendation.status).toBe(200);
    const recommendationBody = await json(recommendation);
    expect(recommendationBody.mode).toBe("ai");
    expect(recommendationBody.reply).toContain("Test Laptop");
    expect(recommendationBody.reply).toContain("800");
    expect(recommendationBody.reply).not.toContain("1000");

    const [, input, options] = run.mock.calls[0];
    expect(input.messages).toHaveLength(1);
    expect(input.messages[0].role).toBe("user");
    expect(input.messages[0].content).toContain("Test Laptop");
    expect(input.messages[0].content).not.toContain("private-person");
    expect(input.messages[0].content.length).toBeLessThanOrEqual(1200);
    expect(input.max_tokens).toBeLessThanOrEqual(AI_MAX_OUTPUT_TOKENS);
    expect(options.signal).toBeInstanceOf(AbortSignal);

    const priceQuestion = await worker.fetch(new Request("https://hoangdz-store-api.test/api/chatbot/chat", {
      method: "POST",
      headers: {
        Origin: "https://hoangdzstore.pages.dev",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ message: "Giá Test Laptop bao nhiêu?" })
    }), aiEnv);
    expect((await json(priceQuestion)).reply).toContain("800");
    expect(run).toHaveBeenCalledOnce();
  });

  it("falls back to D1 when recommendation inference fails and does not invent unmatched products", async () => {
    const failingAi = {
      run: vi.fn(async () => {
        throw new Error("daily Neurons quota exceeded");
      })
    } as unknown as NonNullable<AiEnvironment["AI"]>;
    const aiEnv = {
      DB: env.DB,
      SECRET_KEY: secret,
      CORS_ORIGINS: "https://hoangdzstore.pages.dev",
      AI: failingAi,
      AI_PROVIDER: "workers-ai" as const,
      AI_MODEL: "mock-model"
    };
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const failedRecommendation = await worker.fetch(new Request(
        "https://hoangdz-store-api.test/api/chatbot/chat",
        {
          method: "POST",
          headers: {
            Origin: "https://hoangdzstore.pages.dev",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ message: "Gợi ý Test Laptop dưới 10 triệu cho học tập" })
        }
      ), aiEnv);
      const fallbackBody = await json(failedRecommendation);
      expect(fallbackBody.mode).toBe("fallback");
      expect(fallbackBody.reply).toContain("AI hiện tạm thời không khả dụng");
      expect(fallbackBody.reply).toContain("Test Laptop");
      expect(fallbackBody.reply).toContain("800");
      expect(fallbackBody.reply).not.toContain("daily Neurons");
      expect(failingAi.run).toHaveBeenCalledOnce();

      const unmatched = await worker.fetch(new Request(
        "https://hoangdz-store-api.test/api/chatbot/chat",
        {
          method: "POST",
          headers: {
            Origin: "https://hoangdzstore.pages.dev",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ message: "Gợi ý iPhone dưới 10 triệu cho học tập" })
        }
      ), aiEnv);
      const unmatchedBody = await json(unmatched);
      expect(unmatchedBody.reply).toContain("chưa tìm thấy sản phẩm phù hợp");
      expect(unmatchedBody.reply).not.toContain("Test Laptop");
      expect(failingAi.run).toHaveBeenCalledOnce();
    } finally {
      logError.mockRestore();
    }
  });

  it("serves chatbot FAQ without an R2 binding", async () => {
    const chatEnv = {
      DB: env.DB,
      ANALYTICS_MODE: "demo" as const,
      SECRET_KEY: secret,
      CORS_ORIGINS: "https://hoangdzstore.pages.dev"
    };
    const response = await worker.fetch(new Request("https://hoangdz-store-api.test/api/chatbot/chat", {
      method: "POST",
      headers: {
        Origin: "https://hoangdzstore.pages.dev",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ message: "Shop có hỗ trợ chuyển khoản không?" })
    }), chatEnv);
    expect(response.status).toBe(200);
    expect((await json(response)).reply).toContain("chuyển khoản thủ công");
  });

  it("falls back to D1/FAQ when the Workers AI model is unavailable", async () => {
    const failingAi = {
      run: vi.fn(async () => {
        throw new Error("model not found");
      })
    } as unknown as NonNullable<AiEnvironment["AI"]>;
    const aiEnv = {
      DB: env.DB,
      SECRET_KEY: secret,
      CORS_ORIGINS: "https://hoangdzstore.pages.dev",
      AI: failingAi,
      AI_PROVIDER: "workers-ai" as const,
      AI_MODEL: "mock-unavailable-model"
    };
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await worker.fetch(new Request("https://hoangdz-store-api.test/api/chatbot/chat", {
        method: "POST",
        headers: {
          Origin: "https://hoangdzstore.pages.dev",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ message: "Tư vấn laptop dưới 10 triệu cho học tập" })
      }), aiEnv);
      expect(response.status).toBe(200);
      const body = await json(response);
      expect(body.mode).toBe("fallback");
      expect(body.reply).toContain("AI hiện tạm thời không khả dụng");
      expect(body.reply).not.toContain("model not found");
      expect(failingAi.run).toHaveBeenCalledTimes(1);
      expect(logError).toHaveBeenCalledWith("AI provider invocation failed", "{\"failure\":\"model_unavailable\"}");
    } finally {
      logError.mockRestore();
    }
  });

  it("uses only the mocked Workers AI binding with bounded single-turn input", async () => {
    const model = "mock-workers-ai-model";
    const run = vi.fn(async (
      _model: string,
      _input: {
        messages: Array<{ role: "user"; content: string }>;
        max_tokens: number;
        temperature: number;
      },
      _options: { signal: AbortSignal }
    ) => ({ response: "Xin chào! Bạn cần hỗ trợ gì?" }));
    const ai = { run } as unknown as NonNullable<AiEnvironment["AI"]>;
    const aiEnv: AiEnvironment = { AI: ai, AI_PROVIDER: "workers-ai", AI_MODEL: model };

    expect(isAiConfigured(aiEnv)).toBe(true);
    await expect(generateAiReply(aiEnv, "  " + "x".repeat(1300)))
      .resolves.toBe("Xin chào! Bạn cần hỗ trợ gì?");
    expect(run).toHaveBeenCalledTimes(1);
    const [calledModel, input, options] = run.mock.calls[0];
    expect(calledModel).toBe(model);
    expect(input.messages).toHaveLength(1);
    expect(input.messages[0].role).toBe("user");
    expect(input.messages[0].content.length).toBeLessThanOrEqual(1200);
    expect(input.max_tokens).toBe(AI_MAX_OUTPUT_TOKENS);
    expect(input.max_tokens).toBeLessThanOrEqual(256);
    expect(input.temperature).toBe(0.2);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(AI_TIMEOUT_MS).toBe(8000);

    const unsafeAi = {
      run: vi.fn(async () => ({ response: "Sản phẩm có giá 800.000₫ và còn hàng." }))
    } as unknown as NonNullable<AiEnvironment["AI"]>;
    await expect(generateAiReply(
      { AI: unsafeAi, AI_PROVIDER: "workers-ai", AI_MODEL: model },
      "Tôi muốn được tư vấn"
    )).resolves.toBeNull();
  });

  it("keeps AI disabled without explicit provider and model, and falls back on binding errors", async () => {
    const run = vi.fn(async () => ({ response: "must not run" }));
    const ai = { run } as unknown as NonNullable<AiEnvironment["AI"]>;
    const incompleteConfigs: AiEnvironment[] = [
      { AI: ai, AI_MODEL: "mock-model" },
      { AI: ai, AI_PROVIDER: "workers-ai" }
    ];
    for (const incomplete of incompleteConfigs) {
      expect(isAiConfigured(incomplete)).toBe(false);
      await expect(resolveAiReply(incomplete, "Xin chào", "FAQ fallback")).resolves.toEqual({
        reply: "FAQ fallback",
        mode: "fallback",
        failure: null
      });
    }
    expect(run).not.toHaveBeenCalled();

    const errorCases = [
      ["daily Neurons quota exceeded", "quota"],
      ["model overloaded (503)", "overloaded"],
      ["model not found", "model_unavailable"],
      ["request timed out", "timeout"]
    ] as const;
    for (const [message, failure] of errorCases) {
      const failingAi = {
        run: vi.fn(async () => {
          throw new Error(message);
        })
      } as unknown as NonNullable<AiEnvironment["AI"]>;
      const fallback = await resolveAiReply(
        {
          AI: failingAi,
          AI_PROVIDER: "workers-ai",
          AI_MODEL: "mock-model"
        },
        "Xin chào",
        "FAQ fallback"
      );
      expect(fallback).toEqual({ reply: "FAQ fallback", mode: "fallback", failure });
    }
  });

  it("searches live D1 specifications and guides customers through checkout", async () => {
    await env.DB.prepare("UPDATE products SET specifications = ? WHERE id = ?")
      .bind(JSON.stringify({ memory: "16GB", chip: "M2" }), 10).run();
    const response = await request("/api/chatbot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Tìm laptop 16GB" })
    });
    const reply = (await json(response)).reply as string;
    expect(reply).toContain("Test Laptop");
    expect(reply).toContain("16GB");
    expect(reply).toContain("M2");
  });

  it("routes product and store-fact questions away from AI", () => {
    expect(shouldUseAiForChat("Tìm Test Laptop", false, true)).toBe(false);
    expect(shouldUseAiForChat("Giá bao nhiêu?", false, false)).toBe(false);
    expect(shouldUseAiForChat("Bạn có chính sách bảo hành không?", true, false)).toBe(false);
    expect(shouldUseAiForChat("Tư vấn sản phẩm", false, false)).toBe(false);
    expect(shouldUseAiForChat("Tôi muốn được tư vấn", false, false)).toBe(true);
  });

  it("rate limits chatbot messages per source IP", async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 21; attempt += 1) {
      const response = await request("/api/chatbot/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Xin chào" })
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 20).every(status => status === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
  });

  it("enforces chatbot limits under concurrent requests despite spoofed forwarded IPs", async () => {
    const responses = await Promise.all(Array.from({ length: 25 }, (_, attempt) =>
      request("/api/chatbot/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": `198.51.100.${attempt + 1}`
        },
        body: JSON.stringify({ message: "Xin chào" })
      })
    ));

    expect(responses.filter(response => response.status === 200)).toHaveLength(20);
    expect(responses.filter(response => response.status === 429)).toHaveLength(5);
  });

  it("only lets the signed-in customer look up their order through chat", async () => {
    const token = await createAccessToken(1, secret);
    const checkout = await createOrder(token, "checkout-chat-lookup-001", 1);
    expect(checkout.status).toBe(201);
    const orderId = (await json(checkout)).order_id;

    const anonymous = await request("/api/chatbot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: `Tra cứu đơn hàng #${orderId}` })
    });
    expect((await json(anonymous)).reply).toContain("Vui lòng đăng nhập");

    const owner = await request("/api/chatbot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: `Tra cứu đơn hàng #${orderId}` })
    }, token);
    expect(owner.status).toBe(200);
    expect((await json(owner)).reply).toContain(`Đơn hàng #${orderId}`);

    const otherToken = await createAccessToken(2, secret);
    await env.DB.prepare(`INSERT INTO users (
      id, full_name, email, email_normalized, password_hash, role, created_at
    ) VALUES (2, 'Other Customer', 'other@example.com', 'other@example.com', ?, 'customer', ?)`)
      .bind(customerHash, new Date().toISOString()).run();
    const other = await request("/api/chatbot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: `Tra cứu đơn hàng #${orderId}` })
    }, otherToken);
    expect((await json(other)).reply).toContain("Không tìm thấy đơn hàng");
  });

  it("isolates Stripe card fields behind the checkout gate and records a provider authentication failure once", async () => {
    const token = await createAccessToken(1, secret);
    const order = await json(await createOrder(token, "stripe-card-order-first", 1, "stripe_card"));
    expect(order.payment_method).toBe("stripe_card");
    expect(fraudEvaluationPayloads.at(-1)?.payment_method).toBe("stripe_card");
    const detail = await json(await request(`/api/orders/${order.order_id}`, {}, token));
    expect(detail.payment_method).toBe("stripe_card");
    const card = (action: string, fields = {}) => request("/api/payments/card/" + action, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({order_id: order.order_id, ...fields})
    }, token);
    let failed = false;
    const fallback = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname !== "api.stripe.com") return fallback(input, init);
      if (url.pathname.endsWith("/confirm")) failed = true;
      return Response.json({
        id: "pi_fixture", livemode: false, currency: "vnd", amount: order.total_amount, amount_received: 0,
        metadata: {order_id: String(order.order_id)}, status: "requires_payment_method",
        last_payment_error: failed ? { code: "payment_intent_authentication_failure", payment_method: {id: "pm_fixture"} } : null
      });
    });
    expect((await card("prepare")).status).toBe(200);
    expect((await json(await card("confirm", {payment_method_id:"pm_fixture"}))).authentication_failed).toBe(true);
    await card("check");
    mockFraudDecision("CHALLENGE", "challenge", 35, "medium");
    expect((await card("prepare")).status).toBe(409);
    expect(fraudEvaluationPayloads.at(-1)?.features).toMatchObject({failed_payments:1});
    expect((await card("confirm",{payment_method_id:"pm_fixture"})).status).toBe(409);
    expect(await json(await request(`/api/orders/${order.order_id}`, {}, token))).toMatchObject({
      payment_status:"unpaid", checkout_review_status:"pending"
    });
    expect((await request("/api/payments/card/webhook", {method:"POST", body:"{}"})).status).toBe(400);
  });

  it("reassesses only a legacy fallback review and records its prior decision once", async () => {
    const token = await createAccessToken(1,secret);
    mockFraudDecision("REVIEW","manual_review",50,"high");
    const order = await json(await createOrder(token,"policy-history-0001",1,"stripe_card"));
    const id = order.order_id;
    await env.DB.prepare("INSERT INTO stripe_card_orders(order_id,research_only,started_at) VALUES(?,1,datetime('now'))").bind(id).run();
    const reassess = () => request(`/api/admin/fraud-assessments/${id}/reassess`, {method:"POST"}, token);
    expect((await reassess()).status).toBe(403);
    await env.DB.prepare("UPDATE users SET role='admin' WHERE id=1").run();
    expect((await reassess()).status).toBe(409);
    await env.DB.prepare("UPDATE fraud_assessments SET reasons_json=? WHERE order_id=?")
      .bind(JSON.stringify(["passkey_unavailable_manual_review"]),id).run();
    expect((await reassess()).status).toBe(200);
    expect((await reassess()).status).toBe(409);
    expect(await env.DB.prepare("SELECT old_decision,new_decision,actor_id FROM checkout_policy_history WHERE order_id=?")
      .bind(id).first()).toEqual({old_decision:"REVIEW",new_decision:"CHALLENGE",actor_id:1});
    expect(await json(await request(`/api/orders/${id}`,{},token))).toMatchObject({
      payment_status:"unpaid",checkout_authentication_method:"research_3ds",checkout_authentication_status:"required"});
  });

  it("requires research 3DS on an allowed sandbox card", async () => {
    const token = await createAccessToken(1, secret);
    const origin = "http://localhost:5501";
    const local = {...env, SECRET_KEY: secret, CORS_ORIGINS: origin,
      RESEARCH_CARD_3DS: "true", STRIPE_SECRET_KEY: "sk_test_fixture"};
    const post = (path: string, body: Record<string, unknown>) => worker.fetch(new Request(
      "http://localhost:8787" + path, {method: "POST", headers: {Origin: origin,
        Authorization: "Bearer " + token, "Content-Type": "application/json", "Idempotency-Key": "local-card-exercise-01"},
        body: JSON.stringify(body)}), local);
    const shipping = {email:"delivery@example.invalid",line1:"Test shipping address",line2:"Floor 2",
      city:"Phường Phú Xuân",provinceCode:"46",wardCode:"19753",state:"Huế",postalCode:"49000",country:"VN"};
    const checkout = {recipient_name:"Research QA",recipient_phone:"0908123012",shipping_details:shipping,
      billing_same_as_shipping:true,billing_address:"Old billing address",payment_method:"stripe_card",
      items:[{product_id:10,quantity:1}]};
    expect((await post("/api/orders/",{...checkout,shipping_details:{...shipping,postalCode:""}})).status).toBe(422);
    expect((await post("/api/orders/",{...checkout,shipping_details:{...shipping,state:""}})).status).toBe(422);
    for (const invalid of [{wardCode:""}, {provinceCode:""}, {city:"Phường Ba Đình",wardCode:"00004"}]) {
      expect((await post("/api/orders/", {...checkout, shipping_details:{...shipping,...invalid}})).status).toBe(422);
    }
    expect((await post("/api/orders/",{...checkout,recipient_phone:"1234567890"})).status).toBe(422);
    const order = await json(await post("/api/orders/", checkout));
    const saved = await json(await request(`/api/orders/${order.order_id}`, {}, token));
    expect(saved.shipping_details).toEqual(shipping);
    expect(saved.billing_address).toBe("Test shipping address, Floor 2, Phường Phú Xuân, Huế, 49000, VN");
    vi.stubGlobal("fetch", async () => Response.json({id:"pm_exercise",type:"card",livemode:false,
      created:Math.floor(Date.now()/1000),card:{last4:"4242"}}));
    expect(await json(await post("/api/payments/card/research-start",
      {order_id: order.order_id, payment_method_id: "pm_exercise"}))).toMatchObject({status: "research_pending"});
  });

  it("isolates the research code from payment and feeds failed exercises into checkout history", async () => {
    const token = await createAccessToken(1, secret);
    const origin = "https://hoangdzstore.pages.dev";
    const demo = {...env, SECRET_KEY:secret, RESEARCH_CARD_3DS:"true", STRIPE_SECRET_KEY:"sk_test_fixture"};
    const post = (path:string, data:Record<string,unknown>, key = "", enabled = true) => worker.fetch(
      new Request("https://qa-worker.example"+path,{method:"POST",headers:{Origin:origin,
        Authorization:"Bearer "+token,"Content-Type":"application/json","Idempotency-Key":key},body:JSON.stringify(data)}),
      {...demo,RESEARCH_CARD_3DS:String(enabled)});
    const order = await json(await post("/api/orders/",{recipient_name:"Research QA",recipient_phone:"0908123012",
      shipping_address:"Checkout research",billing_address:"Research billing address",payment_method:"stripe_card",
      items:[{product_id:10,quantity:1}]},"research-isolated-0001"));
    const orderDetails = await json(await request(`/api/orders/${order.order_id}`, {}, token));
    expect(orderDetails).toMatchObject({
      shipping_address: "Checkout research",
      billing_address: "Research billing address"
    });
    const call = (action:string,extra = {},enabled = true) => post("/api/payments/card/"+action,{order_id:order.order_id,...extra},"",enabled);
    // Fixture represents a reviewed order after the administrator has released it.
    await env.DB.prepare("UPDATE fraud_assessments SET review_status='approved' WHERE order_id=?").bind(order.order_id).run();
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname !== "api.stripe.com") return original(input,init);
      return Response.json({id:url.pathname.split("/").pop(),type:"card",livemode:false,created:Math.floor(Date.now()/1000)});
    });
    const expired = await json(await call("research-start", { payment_method_id: "pm_expired" }));
    await env.DB.prepare("UPDATE card_research_attempts SET started_at=? WHERE attempt_id=?")
      .bind(Date.now() - 301000, expired.attempt_id).run();
    expect((await call("research", { attempt_id: expired.attempt_id, code: "00000" })).status).toBe(409);
    expect((await json(await call("prepare"))).status).toBe("research_card_required");
    for (const [code, expected] of [["11111","failed"], [null,"cancelled"], ["00000","completed"]]) {
      const start = await json(await call("research-start",{payment_method_id:"pm_"+expected}));
      expect(start.status).toBe("research_pending");
      expect(JSON.stringify(start)).not.toContain("00000");
      expect((await json(await call("prepare"))).attempt_id).toBe(start.attempt_id);
      expect((await call("research-start",{payment_method_id:"pm_duplicate"})).status).toBe(409);
      const proof = {attempt_id:start.attempt_id, code};
      const result = await json(await call("research", proof));
      expect(result).toMatchObject({status:"research_" + expected});
      expect(JSON.stringify(result)).not.toContain("00000");
      expect((await call("research",proof)).status).toBe(409);
    }
    expect((await call("confirm",{payment_method_id:"pm_fixture"},false)).status).toBe(409);
    expect(await env.DB.prepare("SELECT o.payment_status,s.intent_id, s.research_completed_at IS NOT NULL AS completed FROM orders o JOIN stripe_card_orders s ON o.id=s.order_id WHERE o.id=?")
      .bind(order.order_id).first()).toEqual({payment_status:"unpaid", intent_id:null, completed:1});
    const recordedOutcomes = await env.DB.prepare(`SELECT outcome, COUNT(*) AS total
      FROM card_research_attempts WHERE order_id = ? GROUP BY outcome`)
      .bind(order.order_id).all<{ outcome: string; total: number }>();
    expect(Object.fromEntries(recordedOutcomes.results.map(row => [row.outcome, Number(row.total)])))
      .toEqual({ expired: 1, failed: 1, cancelled: 1, verified: 1 });
    await createOrder(token,"card-research-next-order",2);
    expect(fraudEvaluationPayloads.at(-1)?.features).toMatchObject({failed_authentications:2});
  });

  it("requests official Stripe 3DS after manual approval outside research mode", async () => {
    mockFraudDecision("CHALLENGE","challenge",30,"medium");
    const token = await createAccessToken(1, secret);
    const order = await json(await createOrder(token,"card-policy-3ds-challenge",1,"stripe_card"));
    const post = (path: string, data: Record<string,unknown>) => request(path, {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)
    },token);
    const card = (action: string, data = {}) => post("/api/payments/card/" + action, {order_id:order.order_id,...data});
    expect((await card("prepare")).status).toBe(409);
    await env.DB.prepare("UPDATE users SET role='admin' WHERE id=1").run();
    expect((await post("/api/admin/fraud-assessments/"+order.order_id+"/review",
      {decision:"approved",reason:"Sandbox QA manual approval"})).status).toBe(200);
    const fallback = globalThis.fetch;
    let preference: string | null = null;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname !== "api.stripe.com") return fallback(input,init);
      if (url.pathname.endsWith("/confirm")) {
        preference = new URLSearchParams(String(init?.body)).get("payment_method_options[card][request_three_d_secure]");
      }
      return Response.json({id:"pi_policy",livemode:false,currency:"vnd",amount:order.total_amount,
        metadata:{order_id:String(order.order_id)},status:preference ? "requires_action" : "requires_payment_method"});
    });
    expect((await card("prepare")).status).toBe(200);
    expect((await json(await card("confirm",{payment_method_id:"pm_policy"}))).status).toBe("requires_action");
    expect(preference).toBe("challenge");
  });

  it("cancels an unpaid Stripe order only after the provider confirms cancellation", async () => {
    const token = await createAccessToken(1, secret);
    const order = await json(await createOrder(token, "stripe-card-cancel-order", 1, "stripe_card"));
    const fallback = globalThis.fetch;
    let state = "processing";
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname !== "api.stripe.com") return fallback(input, init);
      if (url.pathname.endsWith("/cancel")) state = "canceled";
      return Response.json({id:"pi_cancel", livemode:false, amount:order.total_amount, amount_received:0,
        currency:"vnd", metadata:{order_id:String(order.order_id)}, status:state});
    });
    const prepared = await request("/api/payments/card/prepare", {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({order_id:order.order_id})
    }, token);
    expect(prepared.status).toBe(200);
    const cancel = () => request(`/api/orders/${order.order_id}/cancel`, {
      method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify({reason:""})
    }, token);
    expect((await cancel()).status).toBe(409);
    state = "requires_payment_method";
    expect((await cancel()).status).toBe(200);
    expect(state).toBe("canceled");
  });

  it.each(["VNPAYQR", "VNBANK", "INTCARD"])("binds %s to the assessed order and signed VNPAY URL", async channel => {
    const token = await createAccessToken(1, secret);
    const key = "vnpay-bound-channel";
    const order = await json(await createOrder(token, key, 1, channel));
    expect(fraudEvaluationPayloads.at(-1)?.payment_method).toBe(channel);
    expect(await json(await request(`/api/orders/${order.order_id}`, {}, token))).toMatchObject({
      payment_method: "vnpay", vnpay_channel: channel
    });
    expect((await createOrder(token, key, 1, channel === "VNBANK" ? "INTCARD" : "VNBANK")).status).toBe(409);
    const payment = await json(await request("/api/payments/vnpay/create", {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": "vnpay-bound-payment" },
      body: JSON.stringify({ order_id: order.order_id })
    }, token));
    const parameters = readVnpayParameters(new URL(payment.payment_url).searchParams)!;
    expect(await verifyVnpaySignature(parameters, vnpayTestSecret)).toBe(true);
    if (channel === "VNPAYQR") {
      expect(parameters).not.toHaveProperty("vnp_BankCode");
      expect(await verifyVnpaySignature({
        ...parameters, vnp_BankCode: "VNPAYQR"
      }, vnpayTestSecret)).toBe(false);
      return;
    }
    expect(parameters.vnp_BankCode).toBe(channel);
    const { vnp_BankCode, ...withoutChannel } = parameters;
    expect(await verifyVnpaySignature(withoutChannel, vnpayTestSecret)).toBe(false);
    expect(await verifyVnpaySignature({
      ...parameters, vnp_BankCode: vnp_BankCode === "VNBANK" ? "INTCARD" : "VNBANK"
    }, vnpayTestSecret)).toBe(false);
  });

  it("advertises QR and both hosted card channels", async () => {
    expect((await json(await request("/api/payments/vnpay/status"))).channels).toEqual(["VNPAYQR", "VNBANK", "INTCARD"]);

  });

  it("handles IPNs locally even if a stale production binding is present", async () => {
    const parameters = {
      vnp_Amount: "12300",
      vnp_Command: "pay",
      vnp_OrderInfo: "Sandbox relay test",
      vnp_ResponseCode: "00",
      vnp_TmnCode: "TEST0001",
      vnp_TxnRef: "HDZP123456",
      vnp_TransactionNo: "123456789",
      vnp_TransactionStatus: "00",
      vnp_Version: "2.1.0"
    };
    const signature = await createVnpaySignature(parameters, vnpayTestSecret);
    const query = new URLSearchParams({ ...parameters, vnp_SecureHash: signature }).toString();
    const productionFetch = vi.fn();
    Object.assign(env, {
      VNPAY_ENABLED: "false",
      VNPAY_PRODUCTION_API: { fetch: productionFetch }
    });

    try {
      expect(await json(await request("/api/payments/vnpay/status"))).toMatchObject({
        enabled: false,
        channels: []
      });
      const response = await request(`/api/payments/vnpay/ipn?${query}`);
      expect(await json(response)).toMatchObject({ RspCode: "99" });
      Object.assign(env, { VNPAY_ENABLED: "true" });
      const localResponse = await request(`/api/payments/vnpay/ipn?${query}`);
      expect(await json(localResponse)).toMatchObject({ RspCode: "01" });
      expect(productionFetch).not.toHaveBeenCalled();
    } finally {
      Object.assign(env, { VNPAY_ENABLED: "true", VNPAY_PRODUCTION_API: undefined });
    }
  });

  it.each(["CHALLENGE", "REVIEW"] as const)("monitors DEV COD %s and permits admin cancellation", async decision => {
    const token = await createAccessToken(1, secret);
    const challenge = decision === "CHALLENGE";
    const score = challenge ? 29 : 65;
    mockFraudDecision(decision, challenge ? "challenge" : "manual_review", score, challenge ? "medium" : "high");
    fraudDecision.risk.factors = [{code:"new_account", points:10}];
    const submit = (key: string) => createOrder(token, key, 1, "cod", {}, devOrigin);
    const order = await json(await submit("cod-monitor-order-01"));
    expect(order).toMatchObject({checkout_review_status:"not_required",checkout_authentication_status:"none",payment_status:"unpaid"});
    expect(fraudEvaluationPayloads.at(-1)?.payment_method).toBe("cod");
    expect((await json(await submit("cod-monitor-order-01"))).order_id).toBe(order.order_id);
    expect((await json(await submit("cod-monitor-order-02"))).order_id).toBe(order.order_id);
    expect(await env.DB.prepare("SELECT COUNT(*) AS total FROM orders WHERE user_id=1").first()).toEqual({total:1});
    expect(await json(await request(`/api/orders/${order.order_id}`, {}, token))).toMatchObject({checkout_gate:"ready"});
    await env.DB.prepare("UPDATE users SET role='admin' WHERE id=1").run();
    const report = await json(await request("/api/admin/fraud-assessments", {}, token));
    expect(report.items[0]).toMatchObject({payment_method:"cod", adaptive_decision:decision, enforcement_action:"monitor_only",
      risk_score:score, risk_factors_json:JSON.stringify(fraudDecision.risk.factors)});
    const status = (value:string) => request(`/api/orders/admin/${order.order_id}/status`, {
      method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify({status:value})
    }, token);
    expect((await status("confirmed")).status).toBe(200);
    expect((await status("cancelled")).status).toBe(200);
  });

  it("uses the original REVIEW even when its level is critical on DEV COD", async () => {
    mockFraudDecision("REVIEW", "manual_review", 90, "critical");
    const token = await createAccessToken(1, secret);
    const order = await json(await createOrder(token,"cod-critical-001",1,"cod",undefined,devOrigin));
    expect(await json(await request("/api/orders/"+order.order_id, {}, token))).toMatchObject({
      checkout_gate:"ready", checkout_review_status:"not_required", payment_status:"unpaid"
    });
  });

  describe.each(["cod", "bank_transfer"])("offline checkout %s with production origins in SELF", method => {
    const submit = (token: string, key = "offline-payment-001") =>
      createOrder(token, key, 1, method, {}, productionOrigin);
    const stock = () => env.DB.prepare("SELECT stock FROM products WHERE id=10").first("stock");
    const count = () => env.DB.prepare("SELECT count(*) FROM orders").first("count(*)");

    it.each(["ALLOW","CHALLENGE","REVIEW","DENY"] as const)("preserves %s and enforces it separately", async decision => {
      const token = await createAccessToken(1,secret);
      const level = {ALLOW:"low", CHALLENGE:"medium", REVIEW:"high", DENY:"critical"} as const;
      const score = {ALLOW:4, CHALLENGE:29, REVIEW:66, DENY:96}[decision];
      mockFraudDecision(decision, {ALLOW:"none",CHALLENGE:"challenge",REVIEW:"manual_review",DENY:"deny"}[decision], score, level[decision]);
      fraudDecision.risk.factors = [{code:"new_account",points:10}];
      fraudDecision.risk.reasons = ["new_account"];
      const response = await submit(token);
      expect(fraudEvaluationPayloads).toMatchObject([{payment_method:method}]);
      const expected = {adaptive_decision:decision, risk_score:score, risk_level:level[decision],
        gnn_probability:0.1, risk_factors_json:JSON.stringify(fraudDecision.risk.factors), reasons_json:'["new_account"]'};
      if (decision === "DENY") {
        expect(response.status).toBe(403);
        expect(await env.DB.prepare("SELECT * FROM fraud_denials").first()).toMatchObject(expected);
        vi.stubGlobal("fetch",async () => new Response(null,{status:503}));
        expect((await submit(token)).status).toBe(403);
        expect(await count()).toBe(0);
        expect(await stock()).toBe(3);
        return;
      }
      expect(response.status).toBe(201);
      const order = await json(response);
      expect(order).toMatchObject({payment_status:"unpaid",checkout_review_status:"not_required",checkout_authentication_status:"none"});
      expect(await env.DB.prepare("SELECT * FROM fraud_assessments WHERE order_id=?").bind(order.order_id).first())
        .toMatchObject({...expected, enforcement_action:"monitor_only", authentication_method:"none", review_status:"not_required"});
      expect(await json(await request("/api/orders/"+order.order_id, {}, token))).toMatchObject({checkout_gate:"ready",payment_method:method});
      expect((await request("/api/orders/tracking/"+order.virtual_tracking_code, {}, token)).status).toBe(200);
      expect((await json(await submit(token))).order_id).toBe(order.order_id);
      expect((await submit(token,"offline-payment-002")).status).toBe(409);
      expect(fraudEvaluationPayloads).toHaveLength(1);
      expect(await stock()).toBe(2);
      expect(await count()).toBe(1);
      await env.DB.prepare("UPDATE users SET role='admin' WHERE id=1").run();
      expect((await request("/api/admin/fraud-assessments/"+order.order_id+"/review", {
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({decision:"approved",reason:"not pending"})
      }, token)).status).toBe(409);
    });

    it.each(["timeout","connection","http","bad-json","bad-schema","incomplete-gnn"])("returns 503 on %s and re-evaluates on explicit retry", async failure => {
      const token = await createAccessToken(1,secret);
      const evaluate = globalThis.fetch;
      const service = vi.fn(async () => {
        if (failure==="timeout") throw new DOMException("expired","TimeoutError");
        if (failure==="connection") throw new TypeError("disconnected");
        if (failure==="http") return new Response(null,{status:502});
        if (failure==="bad-json") return new Response("{");
        if (failure==="incomplete-gnn") return Response.json({gnn:{status:"unavailable"},risk:{},adaptive_decision:"ALLOW"});
        return Response.json({unknown:true});
      });
      vi.stubGlobal("fetch",service);
      const result = await submit(token);
      expect(result.status).toBe(503);
      expect(await count()).toBe(0);
      expect(await stock()).toBe(3);
      expect(await env.DB.prepare("SELECT * FROM order_items").first()).toBeNull();
      expect(await env.DB.prepare("SELECT * FROM fraud_assessments").first()).toBeNull();
      expect(await env.DB.prepare("SELECT * FROM fraud_denials").first()).toBeNull();
      expect(service).toHaveBeenCalledTimes(1);
      vi.stubGlobal("fetch",evaluate);
      mockFraudDecision("CHALLENGE","challenge",29,"medium");
      const retry = await submit(token);
      expect(retry.status).toBe(201);
      const order = await json(retry);
      expect(order).toMatchObject({payment_status:"unpaid",checkout_review_status:"not_required",checkout_authentication_method:"none"});
      expect((await json(await submit(token))).order_id).toBe(order.order_id);
      expect(await stock()).toBe(2);
      expect(await count()).toBe(1);
      expect(fraudEvaluationPayloads).toHaveLength(1);
    });

    it.each([false,true])("handles concurrent clicks, channel changes and cancellation once, offline=%s", async offline => {
      const token = await createAccessToken(1,secret);
      mockFraudDecision("REVIEW","manual_review",60,"high");
      const original = globalThis.fetch;
      if (offline) vi.stubGlobal("fetch",async () => new Response(null,{status:503}));
      const [a,b] = await Promise.all([submit(token),submit(token)]);
      if (offline) {
        expect([a.status,b.status]).toEqual([503,503]);
        expect(await stock()).toBe(3);
        expect(await count()).toBe(0);
        return;
      }
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      const id = (await json(a)).order_id;
      expect((await json(b)).order_id).toBe(id);
      expect(await stock()).toBe(2);
      expect(await count()).toBe(1);
      expect((await createOrder(token,"offline-payment-001",1,"stripe_card",{},productionOrigin)).status).toBe(409);
      expect((await createOrder(token,"another-attempt",1,"VNPAYQR",{},productionOrigin)).status).toBe(409);
      const direct = (path:string) => request("/api/payments/"+path,{
        method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":"online-direct-001"},body:JSON.stringify({order_id:id})
      },token);
      expect((await direct("card/prepare")).status).toBe(404);
      expect((await direct("vnpay/create")).status).toBe(409);
      expect(await env.DB.prepare("SELECT * FROM stripe_card_orders").first()).toBeNull();
      expect(await env.DB.prepare("SELECT * FROM vnpay_transactions").first()).toBeNull();
      const cancel = () => request("/api/orders/"+id+"/cancel", {
        method:"PATCH",headers:{"Content-Type":"application/json"},body:'{"reason":"cancel"}'
      },token);
      expect((await cancel()).status).toBe(200);
      await cancel();
      expect(await stock()).toBe(3);
      vi.stubGlobal("fetch",original);
      const next = await createOrder(token,"after-cancel-001",1,"stripe_card",{},productionOrigin);
      expect((await json(next)).checkout_review_status).toBe("pending");
      expect(fraudEvaluationPayloads.at(-1)?.payment_method).toBe("stripe_card");
    });

    it.each(["different-id","missing-id","missing-model","bad-factors","bad-challenge"])(
      "rejects a malformed or mismatched assessment (%s)", async failure => {
        const evaluate = globalThis.fetch;
        mockFraudDecision("CHALLENGE","challenge",29,"medium");
        vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
          const result = await json(await evaluate(input,init));
          if (failure==="different-id") result.checkout_id="0".repeat(64);
          if (failure==="missing-id") delete result.checkout_id;
          if (failure==="missing-model") delete result.gnn.model;
          if (failure==="bad-factors") result.risk.factors=[{code:"missing_points"}];
          if (failure==="bad-challenge") result.authentication_status="none";
          return Response.json(result);
        });
        const response = await submit(await createAccessToken(1,secret));
        expect(response.status).toBe(503);
        expect(await count()).toBe(0);
        expect(await stock()).toBe(3);
        expect(await env.DB.prepare("SELECT * FROM fraud_assessments").first()).toBeNull();
      }
    );

    it("rolls back stock and order if the assessment cannot be recorded", async () => {
      const token = await createAccessToken(1,secret);
      await env.DB.prepare(`CREATE TRIGGER reject_assessment BEFORE INSERT ON fraud_assessments
        BEGIN SELECT RAISE(ABORT,'test only: failed assessment'); END`).run();
      try {
        expect((await submit(token)).status).toBe(500);
        expect(await stock()).toBe(3);
        expect(await count()).toBe(0);
        expect(await env.DB.prepare("SELECT * FROM order_items").first()).toBeNull();
      } finally {
        await env.DB.prepare("DROP TRIGGER reject_assessment").run();
      }
    });

    it("rejects a forged exemption and never treats an unconfigured Worker as an outage", async () => {
      const token = await createAccessToken(1,secret);
      mockFraudDecision("DENY","deny",94,"critical");
      const attempt = () => new Request(productionOrigin+"/api/orders/", {
        method:"POST",headers:{Origin:"https://hoangdzstore.pages.dev",Authorization:"Bearer "+token,
          "Content-Type":"application/json","Idempotency-Key":"forged-offline-001"},
        body:JSON.stringify({recipient_name:"QA",recipient_phone:"0900000000",shipping_address:"1 Test Street",
          payment_method:method,items:[{product_id:10,quantity:1}],monitor_only:true,skip_review:true,
          enforcement_action:"monitor_only",adaptive_decision:"ALLOW",checkout_gate:"ready",payment_status:"paid"})
      });
      expect((await worker.fetch(attempt(),{...env,FRAUDGUARD_API_KEY:""})).status).toBe(503);
      expect((await worker.fetch(attempt(),env)).status).toBe(403);
      expect(await count()).toBe(0);
      expect(await stock()).toBe(3);
    });

    it("does not auto-approve legacy orders", async () => {
      const token = await createAccessToken(1,secret);
      mockFraudDecision("REVIEW","manual_review",60,"high");
      const order = await json(await submit(token));
      await legacyPendingReview(order.order_id);
      expect((await submit(token,"legacy-duplicate")).status).toBe(409);
      expect((await json(await submit(token))).order_id).toBe(order.order_id);
      expect(await json(await request("/api/orders/"+order.order_id,{},token))).toMatchObject({
        checkout_gate:"review",checkout_review_status:"pending",payment_status:"unpaid"
      });
      expect(fraudEvaluationPayloads).toHaveLength(1);
    });
  });

  it.each(["stripe_card","VNBANK","INTCARD","VNPAYQR","vnpay"])("ignores forged enforcement for %s and still fails closed", async method => {
    const token = await createAccessToken(1,secret);
    vi.stubGlobal("fetch",async () => new Response(null,{status:503}));
    const result = await request("/api/orders/",{
      method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":"forged-action-001"},
      body:JSON.stringify({recipient_name:"QA",recipient_phone:"0900000000",shipping_address:"1 Test Street",
        payment_method:method,items:[{product_id:10,quantity:1}],monitor_only:true,skip_review:true,
        enforcement_action:"monitor_only",checkout_gate:"ready",payment_provider:null,payment_status:"paid"})
    },token,undefined,productionOrigin);
    expect(result.status).toBe(503);
    expect(await env.DB.prepare("SELECT id FROM orders").first()).toBeNull();
  });

  it("rate limits repeated DEV COD baskets even with distinct keys", async () => {
    const token = await createAccessToken(1, secret);
    mockFraudDecision("REVIEW","manual_review",65,"high");
    for (let i = 0; i <= 10; i++) {
      const response = await createOrder(token, "cod-spam-key-" + i, 1, "cod", undefined, devOrigin);
      expect(response.status).toBe(i === 0 ? 201 : i === 10 ? 429 : 409);
    }
    expect(fraudEvaluationPayloads).toHaveLength(1);
  });

  it("never reopens a COD order rejected before the DEV exemption", async () => {
    const token = await createAccessToken(1, secret);
    mockFraudDecision("REVIEW","manual_review",65,"high");
    const order = await json(await createOrder(token, "cod-previous-rejection", 1));
    await legacyPendingReview(order.order_id);
    await env.DB.prepare("UPDATE users SET role='admin' WHERE id=1").run();
    const reject = await request(`/api/admin/fraud-assessments/${order.order_id}/review`, {
      method: "POST", headers: {"Content-Type":"application/json"},
      body: JSON.stringify({decision:"rejected",reason:"Risk could not be resolved"})
    }, token);
    expect(reject.status).toBe(200);
    const replay = await createOrder(token,"cod-previous-rejection",1,"cod",undefined,devOrigin);
    expect(await json(replay)).toMatchObject({order_id:order.order_id,status:"cancelled"});
    expect(await json(await request(`/api/orders/${order.order_id}`,{},token,undefined,devOrigin)))
      .toMatchObject({checkout_denied:true});
  });

  it("monitors DEV bank transfer challenges without manual review", async () => {
    mockFraudDecision("CHALLENGE","challenge",29,"medium");
    const order = await createOrder(await createAccessToken(1, secret),"transfer-check-001",1,"bank_transfer",undefined,devOrigin);
    expect(await json(order)).toMatchObject({checkout_review_status:"not_required", payment_status:"unpaid"});
  });

  it.each(["QRCODE", "ATM", "VISA", undefined])("checks signed QR IPN evidence before fulfillment (%s)", async cardType => {
    const qr = cardType === "QRCODE";
    const decision = qr ? "CHALLENGE" : "REVIEW";
    mockFraudDecision(decision, qr ? "challenge" : "manual_review", qr ? 29 : 72, qr ? "medium" : "high");
    const token = await createAccessToken(1, secret);
    const order = await json(await createOrder(token, "qr-monitor-order-001", 1, "VNPAYQR"));
    expect(order).toMatchObject({checkout_review_status:"not_required", checkout_authentication_status:"none"});
    const payment = await request("/api/payments/vnpay/create", {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": "qr-monitor-payment-001" },
      body: JSON.stringify({order_id: order.order_id})
    }, token);
    expect(payment.ok).toBe(true);
    const tx = await env.DB.prepare("SELECT txn_ref, amount FROM vnpay_transactions WHERE order_id=?")
      .bind(order.order_id).first<{txn_ref:string;amount:number}>();
    await env.DB.prepare("UPDATE users SET role='admin' WHERE id=1").run();
    const confirm = () => request(`/api/orders/admin/${order.order_id}/status`, {
      method:"PATCH", headers: {"Content-Type":"application/json"}, body: JSON.stringify({status:"confirmed"})
    }, token);
    expect((await confirm()).status).toBe(409);
    expect((await json(await sendVnpayIpn(tx!, "00", "00", undefined, undefined, cardType))).RspCode).toBe("00");
    expect(await env.DB.prepare("SELECT adaptive_decision,risk_score,review_status,enforcement_action FROM fraud_assessments WHERE order_id=?")
      .bind(order.order_id).first()).toEqual({
        adaptive_decision: decision, risk_score: qr ? 29 : 72, review_status: qr ? "not_required" : "pending",
        enforcement_action: qr ? "monitor_only" : "reconcile"
      });
    expect((await confirm()).status).toBe(qr ? 200 : 409);
  });

  it("keeps QR proof mandatory after a retry gets ALLOW", async () => {
    mockFraudDecision("REVIEW", "manual_review", 72, "high");
    const token = await createAccessToken(1, secret);
    const order = await json(await createOrder(token, "qr-retry-order-001", 1, "VNPAYQR"));
    const pay = (key: string) => request("/api/payments/vnpay/create", {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({order_id: order.order_id})
    }, token);
    expect((await pay("qr-retry-payment-001")).ok).toBe(true);
    await env.DB.prepare("UPDATE vnpay_transactions SET expires_at='2000-01-01' WHERE order_id=?").bind(order.order_id).run();
    mockFraudDecision("ALLOW");
    expect((await pay("qr-retry-payment-002")).ok).toBe(true);
    expect(await env.DB.prepare("SELECT old_decision,risk_score FROM checkout_policy_history WHERE order_id=?")
      .bind(order.order_id).first()).toEqual({old_decision:"REVIEW", risk_score:72});
    const tx = await env.DB.prepare("SELECT txn_ref,amount FROM vnpay_transactions WHERE order_id=? AND status='PENDING'")
      .bind(order.order_id).first<{txn_ref:string;amount:number}>();
    expect((await json(await sendVnpayIpn(tx!, "00","00",undefined,undefined,"ATM"))).RspCode).toBe("00");
    expect(await env.DB.prepare("SELECT enforcement_action FROM fraud_assessments WHERE order_id=?")
      .bind(order.order_id).first()).toEqual({enforcement_action:"reconcile"});
  });

  it("fails closed for QR without complete GraphSAGE inference", async () => {
    vi.stubGlobal("fetch", async () => Response.json({gnn:{status:"unavailable"},risk:{},adaptive_decision:"ALLOW"}));
    expect((await createOrder(await createAccessToken(1, secret), "qr-incomplete-graph-001", 1, "VNPAYQR")).status).toBe(503);
  });

  it.each(["DENY","REVIEW"] as const)("blocks QR for critical %s", async decision => {
    mockFraudDecision(decision, decision === "DENY" ? "deny" : "manual_review", 95, "critical");
    expect((await createOrder(await createAccessToken(1, secret), "qr-critical-order-001", 1, "VNPAYQR")).status).toBe(403);
  });

  it.each(["vnpay","VNBANK","INTCARD"])("keeps %s blocked during manual review", async channel => {
    mockFraudDecision("REVIEW", "manual_review", 72, "high");
    const token = await createAccessToken(1, secret);
    const order = await json(await createOrder(token, "vnpay-review-blocks-payment-01", 1, channel));
    const response = await request("/api/payments/vnpay/create", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "vnpay-review-blocks-payment-01" },
      body: JSON.stringify({ order_id: order.order_id })
    }, token);

    expect(response.status).toBe(409);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM vnpay_transactions WHERE order_id = ?")
      .bind(order.order_id).first<{ count: number }>()).toEqual({count: 0});
    expect(await json(await request(`/api/orders/${order.order_id}`, {}, token))).toMatchObject({
      payment_status: "unpaid",
      checkout_review_status: "pending",
      vnpay_retryable: false
    });
  });

  it("creates an idempotent hosted VNPAY Sandbox checkout with signed parameters", async () => {
    const token = await createAccessToken(1, secret);
    const status = await request("/api/payments/vnpay/status");
    expect((await json(status)).enabled).toBe(true);

    const orderResponse = await createOrder(token, "vnpay-order-create-001", 1, "vnpay");
    expect(orderResponse.status).toBe(201);
    const order = await json(orderResponse);
    expect(order).toMatchObject({
      payment_method: "vnpay",
      payment_provider: "vnpay_sandbox",
      payment_status: "unpaid"
    });
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const manualPaid = await request(`/api/orders/admin/${order.order_id}/payment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_status: "paid" })
    }, adminToken);
    expect(manualPaid.status).toBe(400);
    expect((await env.DB.prepare("SELECT payment_status FROM orders WHERE id = ?")
      .bind(order.order_id).first<{ payment_status: string }>())?.payment_status).toBe("unpaid");

    const createPayment = () => request("/api/payments/vnpay/create", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "vnpay-payment-create-001"
      },
      body: JSON.stringify({ order_id: order.order_id })
    }, token);
    const paymentResponse = await createPayment();
    expect(paymentResponse.status).toBe(201);
    const payment = await json(paymentResponse);
    const paymentUrl = new URL(payment.payment_url as string);
    expect(paymentUrl.origin).toBe("https://sandbox.vnpayment.vn");
    expect(paymentUrl.pathname).toBe("/paymentv2/vpcpay.html");
    const signedParameters = readVnpayParameters(paymentUrl.searchParams);
    expect(signedParameters).not.toBeNull();
    expect(signedParameters?.vnp_TmnCode).toBe("TEST0001");
    expect(signedParameters?.vnp_TxnRef).toBe(payment.txn_ref);
    expect(await verifyVnpaySignature(signedParameters!, vnpayTestSecret)).toBe(true);
    expect(paymentUrl.search).not.toMatch(/card|cvv|otp|pan/i);

    const replay = await createPayment();
    const replayPayment = await json(replay);
    expect(replayPayment.txn_ref).toBe(payment.txn_ref);
    expect(replayPayment.payment_url).toBe(payment.payment_url);
  });

  it.each([true, false])("records signed VNPAY channel evidence without settling on Return (return first: %s)", async returnFirst => {
    const token = await createAccessToken(1, secret);
    const order = await json(await createOrder(token, "channel-evidence-order", 1, "VNPAYQR"));
    const payment = await json(await request("/api/payments/vnpay/create", {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": "channel-evidence-pay" },
      body: JSON.stringify({ order_id: order.order_id })
    }, token));
    const parameters = {
      vnp_TmnCode: "TEST0001", vnp_TxnRef: payment.txn_ref,
      vnp_Amount: String(order.total_amount * 100), vnp_OrderInfo: "Thanh toan don hang HOANGDZ",
      vnp_TransactionNo: "123456789", vnp_ResponseCode: "00", vnp_TransactionStatus: "00",
      vnp_CardType: returnFirst ? "QRCODE" : "VISA", vnp_BankCode: "NCB"
    };
    const signed = new URLSearchParams({ ...parameters, vnp_SecureHash: await createVnpaySignature(parameters, vnpayTestSecret) });
    const record = (query = signed.toString(), orderId = order.order_id) => request("/api/payments/vnpay/return", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order_id: orderId, query })
    }).then(json);
    const ipn = () => request("/api/payments/vnpay/ipn?" + signed.toString()).then(json);
    const events = async () => (await env.DB.prepare(`SELECT callback_source, vnp_card_type, vnp_bank_code
      FROM vnpay_payment_events ORDER BY callback_source`).all()).results;
    const forged = new URLSearchParams(signed);
    forged.set("vnp_BankCode", "OTHER");
    expect((await record(forged.toString())).RspCode).toBe("97");
    expect((await record(signed + "&vnp_CardType=ATM")).RspCode).toBe("97");
    expect((await record(signed.toString(), order.order_id + 1)).RspCode).toBe("01");
    expect(await events()).toEqual([]);
    if (!returnFirst) expect((await ipn()).RspCode).toBe("00");
    expect(await record()).toEqual({ recorded: true });
    expect(await record()).toEqual({ recorded: true });
    if (returnFirst) {
      const before = await json(await request("/api/orders/" + order.order_id, {}, token));
      expect(before.payment_status).toBe("unpaid");
      expect(before.vnpay_transaction.status).toBe("PENDING");
      expect((await ipn()).RspCode).toBe("00");
    }
    expect((await ipn()).RspCode).toBe("02");
    expect(await events()).toEqual(["IPN", "RETURN"].map(callback_source => ({
      callback_source, vnp_card_type: parameters.vnp_CardType, vnp_bank_code: "NCB"
    })));
    const after = await json(await request("/api/orders/" + order.order_id, {}, token));
    expect(after.payment_status).toBe("paid");
    expect(after.vnpay_channel).toBe("VNPAYQR");
    expect(after).not.toHaveProperty("payment_events");
  });

  it("rejects invalid VNPAY signatures and amounts, and processes duplicate IPNs idempotently", async () => {
    const token = await createAccessToken(1, secret);
    const orderResponse = await createOrder(token, "vnpay-ipn-order-001", 1, "vnpay");
    const order = await json(orderResponse);
    const paymentResponse = await request("/api/payments/vnpay/create", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "vnpay-ipn-payment-001" },
      body: JSON.stringify({ order_id: order.order_id })
    }, token);
    const payment = await json(paymentResponse);
    const transaction = await env.DB.prepare(`SELECT txn_ref, amount
      FROM vnpay_transactions WHERE txn_ref = ?`)
      .bind(payment.txn_ref).first<{ txn_ref: string; amount: number }>();
    expect(transaction).not.toBeNull();

    const invalidSignatureParameters = {
      vnp_Amount: String(transaction!.amount * 100),
      vnp_ResponseCode: "00",
      vnp_OrderInfo: "Thanh toan don hang HOANGDZ",
      vnp_TmnCode: "TEST0001",
      vnp_TxnRef: transaction!.txn_ref,
      vnp_TransactionNo: "123456789",
      vnp_TransactionStatus: "00"
    };
    const signature = await createVnpaySignature(invalidSignatureParameters, vnpayTestSecret);
    const forgedQuery = new URLSearchParams({
      ...invalidSignatureParameters,
      vnp_Amount: String(transaction!.amount * 100 + 100),
      vnp_SecureHash: signature
    });
    const invalidSignature = await request(`/api/payments/vnpay/ipn?${forgedQuery}`);
    expect((await json(invalidSignature)).RspCode).toBe("97");

    const missingTransactionNoParameters = {
      vnp_Amount: String(transaction!.amount * 100),
      vnp_OrderInfo: "Thanh toan don hang HOANGDZ",
      vnp_ResponseCode: "00",
      vnp_TmnCode: "TEST0001",
      vnp_TxnRef: transaction!.txn_ref,
      vnp_TransactionStatus: "00"
    };
    const missingTransactionNoSignature = await createVnpaySignature(
      missingTransactionNoParameters,
      vnpayTestSecret
    );
    const missingTransactionNoQuery = new URLSearchParams({
      ...missingTransactionNoParameters,
      vnp_SecureHash: missingTransactionNoSignature
    });
    const missingTransactionNo = await request(`/api/payments/vnpay/ipn?${missingTransactionNoQuery}`);
    expect((await json(missingTransactionNo)).RspCode).toBe("03");

    const invalidAmount = await sendVnpayIpn(
      transaction!,
      "00",
      "00",
      transaction!.amount * 100 + 100
    );
    expect((await json(invalidAmount)).RspCode).toBe("04");
    expect((await env.DB.prepare("SELECT status FROM vnpay_transactions WHERE txn_ref = ?")
      .bind(transaction!.txn_ref).first<{ status: string }>())?.status).toBe("PENDING");

    const accepted = await sendVnpayIpn(transaction!, "00", "00");
    expect((await json(accepted)).RspCode).toBe("00");
    const duplicate = await sendVnpayIpn(transaction!, "00", "00");
    expect((await json(duplicate)).RspCode).toBe("02");
    expect((await env.DB.prepare(`SELECT status, payment_state FROM vnpay_transactions
      WHERE txn_ref = ?`).bind(transaction!.txn_ref)
      .first<{ status: string; payment_state: string }>())).toEqual({
        status: "PAID",
        payment_state: "PAYMENT_SUCCEEDED"
      });
    expect((await env.DB.prepare("SELECT payment_status FROM orders WHERE id = ?")
      .bind(order.order_id).first<{ payment_status: string }>())?.payment_status).toBe("paid");
    expect((await env.DB.prepare(`SELECT COUNT(*) AS count FROM vnpay_payment_events
      WHERE transaction_id = (SELECT id FROM vnpay_transactions WHERE txn_ref = ?)`)
      .bind(transaction!.txn_ref).first<{ count: number }>())?.count).toBe(1);

    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const adminDetail = await request(`/api/orders/admin/${order.order_id}`, {}, adminToken);
    const adminOrder = await json(adminDetail);
    expect(adminOrder.payment_events).toEqual([
      expect.objectContaining({
        event_type: "PAYMENT_SUCCEEDED",
        callback_source: "IPN",
        vnp_card_type: null,
        vnp_bank_code: null,
        response_code: "00",
        transaction_status: "00",
        created_at: expect.any(String)
      })
    ]);
    expect(JSON.stringify(adminOrder.payment_events)).not.toMatch(/securehash|card_number|cvv|otp/i);
  });

  it("keeps a contradictory signed VNPAY result unpaid and under review", async () => {
    const token = await createAccessToken(1, secret);
    const order = await json(await createOrder(token, "vnpay-ambiguous-order", 1, "vnpay"));
    const payment = await json(await request("/api/payments/vnpay/create", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "vnpay-ambiguous-payment" },
      body: JSON.stringify({ order_id: order.order_id })
    }, token));
    const transaction = await env.DB.prepare("SELECT txn_ref, amount FROM vnpay_transactions WHERE txn_ref = ?")
      .bind(payment.txn_ref).first<{ txn_ref: string; amount: number }>();
    expect((await json(await sendVnpayIpn(transaction!, "24", "00"))).RspCode).toBe("00");
    const detail = await json(await request(`/api/orders/${order.order_id}`, {}, token));
    expect(detail).toMatchObject({ payment_status: "unpaid", checkout_review_status: "pending", vnpay_retryable: false });
  });

  it("routes a successful callback arriving after a failed attempt to Admin review", async () => {
    const token = await createAccessToken(1, secret);
    const orderResponse = await createOrder(token, "vnpay-late-success-order-001", 1, "vnpay");
    const order = await json(orderResponse);
    const paymentResponse = await request("/api/payments/vnpay/create", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "vnpay-late-success-pay-001" },
      body: JSON.stringify({ order_id: order.order_id })
    }, token);
    const payment = await json(paymentResponse);
    const transaction = await env.DB.prepare("SELECT txn_ref, amount FROM vnpay_transactions WHERE txn_ref = ?")
      .bind(payment.txn_ref).first<{ txn_ref: string; amount: number }>();
    expect((await json(await sendVnpayIpn(transaction!, "13", "02"))).RspCode).toBe("00");

    const lateSuccess = await sendVnpayIpn(transaction!, "00", "00", undefined, "987654321");
    expect((await json(lateSuccess)).RspCode).toBe("00");
    expect((await env.DB.prepare(`SELECT status, payment_state, failure_category
      FROM vnpay_transactions WHERE txn_ref = ?`).bind(transaction!.txn_ref)
      .first<Record<string, string>>())).toEqual({
        status: "REVIEW",
        payment_state: "UNDER_REVIEW",
        failure_category: "under_review"
      });
    expect((await env.DB.prepare("SELECT payment_status, status FROM orders WHERE id = ?")
      .bind(order.order_id).first<Record<string, string>>())).toEqual({
        payment_status: "paid",
        status: "pending"
      });
    const customerOrder = await request(`/api/orders/${order.order_id}`, {}, token);
    expect((await json(customerOrder)).checkout_review_status).toBe("pending");

    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const reviewQueue = await request("/api/admin/fraud-assessments", {}, adminToken);
    expect((await json(reviewQueue)).items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        order_id: order.order_id,
        adaptive_decision: "REVIEW",
        review_status: "pending"
      })
    ]));
    const approve = await request(`/api/admin/fraud-assessments/${order.order_id}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "approved", reason: "VNPAY callback reviewed" })
    }, adminToken);
    expect(approve.status).toBe(200);
    const approvedOrder = await request(`/api/orders/admin/${order.order_id}`, {}, adminToken);
    expect((await json(approvedOrder)).checkout_review_status).toBe("approved");
  });

  it.each([
    { decision: "CHALLENGE", authentication: "passkey", expectedStatus: 409 },
    { decision: "REVIEW", authentication: "manual_review", expectedStatus: 409 },
    { decision: "DENY", authentication: "none", expectedStatus: 403 }
  ] as const)(
    "re-evaluates a failed VNPAY attempt and enforces $decision",
    async ({ decision, authentication, expectedStatus }) => {
      const token = await createAccessToken(1, secret);
      const orderResponse = await createOrder(token, "vnpay-auth-failure-order-001", 1, "vnpay");
      const order = await json(orderResponse);
      const paymentResponse = await request("/api/payments/vnpay/create", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "vnpay-auth-failure-pay-001" },
        body: JSON.stringify({ order_id: order.order_id })
      }, token);
      const payment = await json(paymentResponse);
      const transaction = await env.DB.prepare(`SELECT txn_ref, amount
        FROM vnpay_transactions WHERE txn_ref = ?`)
        .bind(payment.txn_ref).first<{ txn_ref: string; amount: number }>();

      const failed = await sendVnpayIpn(transaction!, "13", "02");
      expect((await json(failed)).RspCode).toBe("00");
      expect((await env.DB.prepare(`SELECT status, payment_state, failure_category
        FROM vnpay_transactions WHERE txn_ref = ?`).bind(transaction!.txn_ref)
        .first<Record<string, string>>())).toEqual({
          status: "FAILED",
          payment_state: "PAYMENT_AUTH_FAILED",
          failure_category: "authentication_failed"
        });
      expect((await env.DB.prepare("SELECT payment_status FROM orders WHERE id = ?")
        .bind(order.order_id).first<{ payment_status: string }>())?.payment_status).toBe("unpaid");

      mockFraudDecision(decision, authentication, 70, decision === "DENY" ? "critical" : "high");
      const retry = await request("/api/payments/vnpay/create", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "vnpay-auth-failure-retry-001" },
        body: JSON.stringify({ order_id: order.order_id })
      }, token);
      expect(retry.status).toBe(expectedStatus);
      const evaluation = fraudEvaluationPayloads[fraudEvaluationPayloads.length - 1];
      expect(evaluation.features).toMatchObject({ failed_payments: 1 });
      const refreshedOrder = await request(`/api/orders/${order.order_id}`, {}, token);
      const refreshedOrderData = await json(refreshedOrder);
      if (decision === "CHALLENGE") {
        expect(refreshedOrderData.checkout_review_status).toBe("pending");
        expect(refreshedOrderData.checkout_authentication_method).toBe("manual_review");
        await env.DB.prepare("UPDATE users SET role='admin' WHERE id=1").run();
        const approved = await request(`/api/admin/fraud-assessments/${order.order_id}/review`,{
          method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({decision:"approved",reason:"Sandbox manual review"})
        },token);
        expect(approved.status).toBe(200);
        const evaluationsBeforePaymentRetry = fraudEvaluationPayloads.length;
        const paymentRetry = await request("/api/payments/vnpay/create", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "vnpay-auth-failure-approved-retry-001"
          },
          body: JSON.stringify({ order_id: order.order_id })
        }, token);
        expect(paymentRetry.status).toBe(201);
        expect(fraudEvaluationPayloads).toHaveLength(evaluationsBeforePaymentRetry);
      } else if (decision === "REVIEW") {
        expect(refreshedOrderData.checkout_review_status).toBe("pending");
        await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
        const adminToken = await createAccessToken(1, secret);
        const approval = await request(`/api/admin/fraud-assessments/${order.order_id}/review`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision: "approved", reason: "Retry assessment reviewed" })
        }, adminToken);
        expect(approval.status).toBe(200);
        const evaluationsBeforePaymentRetry = fraudEvaluationPayloads.length;
        const paymentRetry = await request("/api/payments/vnpay/create", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "vnpay-auth-failure-review-retry-001"
          },
          body: JSON.stringify({ order_id: order.order_id })
        }, token);
        expect(paymentRetry.status).toBe(201);
        expect(fraudEvaluationPayloads).toHaveLength(evaluationsBeforePaymentRetry);
      } else {
        expect(refreshedOrderData.checkout_denied).toBe(true);
        expect((await env.DB.prepare("SELECT COUNT(*) AS count FROM fraud_denials")
          .first<{ count: number }>())?.count).toBe(1);
      }
    }
  );

  it("stores only whitelisted anonymous event fields as one-line JSONL in R2", async () => {
    const anonymousId = crypto.randomUUID();
    const declined = await request("/api/analytics/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event_type: "product_view",
        anonymous_id: anonymousId,
        consent: false,
        payload: { product_id: 10 }
      })
    });
    expect(declined.status).toBe(403);
    expect((await env.ANALYTICS_BUCKET.list({ prefix: "events/", limit: 10 })).objects).toHaveLength(0);

    const response = await request("/api/analytics/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event_type: "product_view",
        anonymous_id: anonymousId,
        consent: true,
        payload: {
          product_id: 10,
          email: "private@example.invalid",
          password: "private-password",
          password_hash: "private-hash",
          token: "do-not-store",
          payment_method: "bank_transfer",
          card_number: "4111111111111111"
        }
      })
    });
    expect(response.status).toBe(202);
    expect(await json(response)).toEqual({ accepted: true });

    const objects = await env.ANALYTICS_BUCKET.list({ prefix: "events/", limit: 10, include: ["customMetadata"] });
    const object = objects.objects.find(item => item.customMetadata?.eventType === "product_view");
    expect(object).toBeDefined();
    expect(object?.customMetadata?.anonymousId).toMatch(/^[0-9a-f]{64}$/);
    const stored = await env.ANALYTICS_BUCKET.get(object!.key);
    const line = await stored!.text();
    expect(line.endsWith("\n")).toBe(true);
    expect(line.split(/\r?\n/).filter(Boolean)).toHaveLength(1);
    const record = JSON.parse(line) as Record<string, unknown>;
    expect(record).toMatchObject({
      timestamp_utc: expect.stringMatching(/Z$/),
      event_id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      event_type: "product_view",
      payload: { product_id: 10 }
    });
    expect(record.anonymous_id).toMatch(/^[0-9a-f]{64}$/);
    expect(line).not.toContain("private@example.invalid");
    expect(line).not.toContain("private-password");
    expect(line).not.toContain("private-hash");
    expect(line).not.toContain("do-not-store");
    expect(line).not.toContain('"token"');
    expect(line).not.toContain("bank_transfer");
    expect(line).not.toContain("4111111111111111");
  });

  it("counts searches without storing or returning search terms", async () => {
    const event = await createAnalyticsEvent({
      event_type: "search",
      anonymous_id: crypto.randomUUID(),
      payload: { term: "private-person@example.invalid wireless headphones" }
    });
    expect(event.payload).toEqual({});
    await writeAnalyticsEvent(env.ANALYTICS_BUCKET, event);

    const objects = await env.ANALYTICS_BUCKET.list({
      prefix: "events/",
      limit: 10,
      include: ["customMetadata"]
    });
    expect(objects.objects).toHaveLength(1);
    expect(objects.objects[0].customMetadata?.searchTerm).toBeUndefined();
    const stored = await env.ANALYTICS_BUCKET.get(objects.objects[0].key);
    const line = await stored!.text();
    expect(line).not.toContain("private-person");
    expect(line).not.toContain("wireless headphones");

    const report = await buildAnalyticsReport({
      DB: env.DB,
      ANALYTICS_BUCKET: env.ANALYTICS_BUCKET,
      ANALYTICS_MODE: "demo"
    }, "24h", null);
    expect(report.metrics.searches).toBe(1);
    expect(report.metrics.top_search_terms).toEqual([]);
    expect(report.events[0].payload).toEqual({});
    expect(report.events[0]).not.toHaveProperty("search_term");
  });

  it("simulates R2 put/get/list pagination and surfaces connection failures", async () => {
    const bucket = new AnalyticsR2MockAdapter();
    bucket.failNext("put");
    await expect(bucket.put("events/a.jsonl", "{\"synthetic\":true}\n"))
      .rejects.toThrow("Synthetic R2 put failure.");

    for (const key of ["events/a.jsonl", "events/b.jsonl", "events/c.jsonl"]) {
      await bucket.put(key, `{"key":"${key}"}\n`, {
        httpMetadata: { contentType: "application/x-ndjson" },
        customMetadata: { dataSource: "synthetic_demo" }
      });
    }

    const firstPage = await bucket.list({ prefix: "events/", limit: 2, include: ["customMetadata"] });
    expect(firstPage.objects).toHaveLength(2);
    expect(firstPage.truncated).toBe(true);
    expect(firstPage.cursor).toBe("mock-2");
    expect(firstPage.objects[0].customMetadata).toEqual({ dataSource: "synthetic_demo" });
    const secondPage = await bucket.list({
      prefix: "events/",
      limit: 2,
      cursor: firstPage.cursor,
      include: ["customMetadata"]
    });
    expect(secondPage.objects.map(object => object.key)).toEqual(["events/c.jsonl"]);
    expect(secondPage.truncated).toBe(false);
    expect(await (await bucket.get("events/a.jsonl"))?.text()).toBe('{"key":"events/a.jsonl"}\n');
    expect(await bucket.get("events/missing.jsonl")).toBeNull();

    bucket.failNext("get");
    await expect(bucket.get("events/a.jsonl")).rejects.toThrow("Synthetic R2 get failure.");
    bucket.failNext("list");
    await expect(bucket.list({ prefix: "events/" })).rejects.toThrow("Synthetic R2 list failure.");
  });

  it("builds clearly marked synthetic JSONL across 24-hour, 7-day, and 90-day ranges without D1", async () => {
    const now = Date.parse("2026-11-23T12:00:00Z");
    const bucket = await createSyntheticAnalyticsBucket(now);
    const storedObjects = await bucket.list({
      prefix: "events/",
      limit: 1000,
      include: ["customMetadata"]
    });
    expect(storedObjects.objects).toHaveLength(500);
    const firstStored = await bucket.get(storedObjects.objects[0].key);
    const storedLine = await firstStored!.text();
    expect(storedLine.endsWith("\n")).toBe(true);
    expect(JSON.parse(storedLine)).toMatchObject({
      data_source: "synthetic_demo",
      event_type: expect.stringMatching(/^(page_view|product_view|search|add_to_cart|checkout_started|order_created|chatbot_interaction)$/)
    });

    const blockedDatabase = new Proxy(env.DB, {
      get() {
        throw new Error("Demo analytics must not query D1.");
      }
    });
    const demoEnv = {
      DB: blockedDatabase,
      ANALYTICS_BUCKET: bucket,
      ANALYTICS_MODE: "demo" as const
    };
    const day = await buildAnalyticsReport(demoEnv, "24h", null, now);
    const week = await buildAnalyticsReport(demoEnv, "7d", null, now);
    const quarter = await buildAnalyticsReport(demoEnv, "90d", null, now);

    expect(day.data_mode).toBe("demo");
    expect(day.events).toHaveLength(14);
    expect(week.events).toHaveLength(84);
    expect(quarter.events).toHaveLength(500);
    expect(new Set(quarter.events.map(event => event.event_type))).toEqual(new Set([
      "page_view", "product_view", "search", "add_to_cart", "checkout_started", "order_created", "chatbot_interaction"
    ]));
    expect(new Set(quarter.events.map(event => event.anonymous_id)).size).toBe(150);
    expect(quarter.metrics.top_products[0].name).toMatch(/^Sản phẩm Demo /);
    expect(quarter.orders_total).toBe(
      quarter.events.filter(event => event.event_type === "order_created").length
    );
    expect(quarter.metrics.checkouts).toBe(
      quarter.events.filter(event => event.event_type === "checkout_started").length
    );
    expect(quarter.metrics.checkout_to_order_rate).toBeGreaterThan(0);
    expect(quarter.orders_by_period).not.toEqual({});
    expect(day.metrics.active_users).toBe(2);
    expect(week.metrics.active_users).toBe(12);
    expect(day.events.map(event => event.event_type)).toEqual(expect.arrayContaining([
      "checkout_started",
      "order_created"
    ]));
    expect(week.metrics.active_users).toBeGreaterThan(0);
    expect(quarter.metrics.active_users).toBe(150);
  });

  it("serves demo analytics only to Admins and rejects visitor writes in demo mode", async () => {
    const demoEnv = {
      DB: env.DB,
      ANALYTICS_MODE: "demo" as const,
      SECRET_KEY: secret,
      CORS_ORIGINS: "https://hoangdzstore.pages.dev"
    };
    const storedCounts = async () => env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM products) AS products,
      (SELECT COUNT(*) FROM orders) AS orders`).first<{
      users: number;
      products: number;
      orders: number;
    }>();
    const countsBeforeReport = await storedCounts();
    const apiRequest = (path: string, token?: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set("Origin", "https://hoangdzstore.pages.dev");
      if (token) headers.set("Authorization", `Bearer ${token}`);
      return worker.fetch(
        new Request(`https://hoangdz-store-api.test${path}`, { ...init, headers }),
        demoEnv
      );
    };

    expect((await apiRequest("/api/admin/analytics?range=24h")).status).toBe(401);
    const customerToken = await createAccessToken(1, secret);
    expect((await apiRequest("/api/admin/analytics?range=24h", customerToken)).status).toBe(403);

    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const adminToken = await createAccessToken(1, secret);
    const reportResponse = await apiRequest("/api/admin/analytics?range=90d", adminToken);
    expect(reportResponse.status).toBe(200);
    const report = await json(reportResponse);
    expect(report.data_mode).toBe("demo");
    expect(report.event_count).toBe(500);
    expect(report.orders_total).toBeGreaterThan(0);

    const visitorEventResponse = await apiRequest("/api/analytics/events", undefined, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_type: "page_view", consent: true })
    });
    expect(visitorEventResponse.status).toBe(409);
    expect((await env.ANALYTICS_BUCKET.list({ prefix: "events/", limit: 10 })).objects).toHaveLength(0);
    expect(await storedCounts()).toEqual(countsBeforeReport);
  });

  it("rejects analytics for customers and reports exact ranges using Ho Chi Minh time", async () => {
    const anonymousDenied = await request("/api/admin/analytics?range=24h");
    expect(anonymousDenied.status).toBe(401);

    const customerToken = await createAccessToken(1, secret);
    const denied = await request("/api/admin/analytics?range=24h", {}, customerToken);
    expect(denied.status).toBe(403);

    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
    const now = Date.parse("2030-11-24T00:00:00+07:00");
    const start = now - 24 * 60 * 60 * 1000;
    const anonymousId = crypto.randomUUID();
    const atStart = await createAnalyticsEvent({
      event_type: "page_view",
      anonymous_id: anonymousId,
      payload: { page: "home" }
    }, new Date(start));
    const beforeStart = await createAnalyticsEvent({
      event_type: "page_view",
      anonymous_id: crypto.randomUUID(),
      payload: { page: "home" }
    }, new Date(start - 1));
    const productView = await createAnalyticsEvent({
      event_type: "product_view",
      anonymous_id: anonymousId,
      payload: { product_id: 10 }
    }, new Date(now - 60 * 60 * 1000));
    await writeAnalyticsEvent(env.ANALYTICS_BUCKET, atStart);
    await writeAnalyticsEvent(env.ANALYTICS_BUCKET, beforeStart);
    await writeAnalyticsEvent(env.ANALYTICS_BUCKET, productView);
    await env.DB.prepare(`INSERT INTO orders (
      user_id, recipient_name, recipient_phone, shipping_address, total_amount,
      payment_method, payment_status, status, created_at
    ) VALUES (1, 'Test Recipient', '0900000000', 'Test Address', 100,
      'cod', 'unpaid', 'pending', ?)`)
      .bind(new Date(start).toISOString()).run();
    await env.DB.prepare(`INSERT INTO orders (
      user_id, recipient_name, recipient_phone, shipping_address, total_amount,
      payment_method, payment_status, status, created_at
    ) VALUES (1, 'Test Recipient', '0900000000', 'Test Address', 100,
      'cod', 'unpaid', 'pending', ?)`)
      .bind(new Date(start - 1).toISOString()).run();

    const token = await createAccessToken(1, secret);
    const response = await request("/api/admin/analytics?range=24h", {}, token);
    expect(response.status).toBe(200);
    const apiBody = await json(response);
    expect(apiBody).toMatchObject({
      range: "24h",
      timezone: "Asia/Ho_Chi_Minh"
    });
    expect(Array.isArray(apiBody.events)).toBe(true);
    const body = await buildAnalyticsReport(env, "24h", null, now);
    expect(body.timezone).toBe("Asia/Ho_Chi_Minh");
    expect(body.range_start).toBe(new Date(start).toISOString());
    expect(body.range_end).toBe(new Date(now).toISOString());
    expect(body.event_count).toBe(2);
    expect(body.metrics).toMatchObject({
      page_views: 1,
      active_users: 1,
      product_views: 1,
      cart_adds: 0,
      top_products: [{ product_id: 10, name: "Test Laptop", views: 1 }]
    });
    expect(body.orders_total).toBe(1);
    expect(body.orders_by_period).toEqual({ "2030-11-23 00:00": 1 });
    expect(body.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ event_type: "page_view", timestamp_epoch_ms: start }),
      expect.objectContaining({ event_type: "product_view", product_id: 10 })
    ]));
  });

  it("returns empty analytics as zero counts without inventing events", async () => {
    const now = Date.parse("2040-01-01T00:00:00Z");
    const analyticsEnv = {
      DB: env.DB,
      ANALYTICS_BUCKET: env.ANALYTICS_BUCKET,
      ANALYTICS_MODE: "local" as const
    };
    const empty = await buildAnalyticsReport(analyticsEnv, "90d", null, now);
    expect(empty.event_count).toBe(0);
    expect(empty.events).toEqual([]);
    expect(empty.metrics.page_views).toBe(0);
    expect(empty.metrics.active_users).toBe(0);
    expect(empty.orders_total).toBe(0);

    for (const [range, duration] of [
      ["24h", 24 * 60 * 60 * 1000],
      ["7d", 7 * 24 * 60 * 60 * 1000],
      ["90d", 90 * 24 * 60 * 60 * 1000]
    ] as const) {
      const report = await buildAnalyticsReport(analyticsEnv, range, null, now);
      expect(Date.parse(report.range_end) - Date.parse(report.range_start)).toBe(duration);
    }
  });

  it("keeps a completed checkout successful when its optional R2 tracking write fails", async () => {
    const token = await createAccessToken(1, secret);
    const checkout = await createOrder(token, "checkout-r2-failure-001", 1);
    expect(checkout.status).toBe(201);

    const event = await createAnalyticsEvent({
      event_type: "order_created",
      anonymous_id: crypto.randomUUID(),
      payload: { item_count: 1 }
    });
    const failingBucket: Pick<R2Bucket, "put"> = {
      put: async () => {
        throw new Error("Synthetic local R2 failure.");
      }
    };
    await expect(writeAnalyticsEvent(failingBucket, event)).rejects.toThrow("Synthetic local R2 failure.");
    expect(checkout.status).toBe(201);
  });
});
