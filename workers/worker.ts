import { wardsByProvince } from "./vn-wards";
import { sandboxWalletEnabled, savedMethod, WalletError, walletRequest } from "./saved-cards";
import vnProvinces from "../data/vn-provinces.json";
import { cardEnabled, stripeIntent, StripeUnavailable, validStripeSignature, type StripeConfig, type CardIntent } from "./stripe-card";
import {
  createAccessToken,
  hashPassword,
  hashResetToken,
  hmacHex,
  verifyAccessTokenClaims,
  verifyPassword
} from "./security";
import {
  attemptAiProductRecommendations,
  isAiConfigured,
  resolveAiReply,
  shouldUseAiForChat,
  type AiEnvironment,
  type AiProductCandidate
} from "./ai";
import { findChatbotFaq } from "./chatbot-faq";
import { buildAnalyticsReport, createAnalyticsEvent, writeAnalyticsEvent } from "./analytics";
import { createSyntheticAnalyticsBucket } from "./analytics-demo";
import {
  classifyVnpayResult,
  createVnpayPaymentUrl,
  readVnpayParameters,
  verifyVnpaySignature,
  type VnpayParameters,
  type VnpayPaymentState
} from "./vnpay";
import type { AnalyticsDataMode } from "./analytics";

interface Env extends AiEnvironment, StripeConfig {
  RESEARCH_CARD_3DS?: string;
  DB: D1Database;
  FRAUDGUARD_API_URL?: string;
  FRAUDGUARD_API_KEY?: string;
  ANALYTICS_BUCKET?: R2Bucket;
  ANALYTICS_MODE?: AnalyticsDataMode;
  DEMO_CHECKOUT_MODE?: string;
  CHECKOUT_WRITE_FREEZE?: string;
  VNPAY_ENABLED?: string;
  VNPAY_TMN_CODE?: string;
  VNPAY_HASH_SECRET?: string;
  VNPAY_RETURN_URL?: string;
  VNPAY_IPN_URL?: string;
  SECRET_KEY: string;
  CORS_ORIGINS: string;
}

interface UserRow {
  id: number;
  full_name: string;
  email: string;
  email_normalized: string;
  password_hash: string;
  phone: string | null;
  address: string | null;
  role: string;
  created_at: string | null;
  session_version?: number;
}

interface ProductRow {
  id: number;
  name: string;
  category: string;
  price: number;
  image: string | null;
  badge: string | null;
  brand: string;
  description: string | null;
  sale_price: number | null;
  stock: number;
  specifications: string | null;
  is_active: number;
}

const vnpayChannels = ["VNPAYQR", "VNBANK", "INTCARD"] as const;

function orderVnpayChannel(order: OrderRow) {
  return vnpayChannels.find(code => order.checkout_fingerprint?.startsWith(code + ":"));
}

function isStripeOrder(order: OrderRow) {
  return order.checkout_fingerprint?.startsWith("stripe_card:") === true;
}

interface OrderRow {
  checkout_fingerprint?: string | null;
  id: number;
  user_id: number;
  recipient_name: string;
  recipient_phone: string;
  shipping_address: string;
  shipping_details?: string | null;
  billing_address?: string | null;
  total_amount: number;
  payment_method: string;
  payment_status: string;
  status: string;
  note: string | null;
  created_at: string | null;
  demo_checkout?: number;
  shipping_method?: string | null;
  shipping_fee?: number;
  demo_payment_brand?: "visa" | "mastercard" | null;
  demo_payment_result?: "DEMO_SUCCESS" | "DEMO_FAILED" | null;
  virtual_tracking_code?: string | null;
  tracking_status?: DemoTrackingStatus | null;
  place_order_at?: string | null;
  preparing_at?: string | null;
  shipped_at?: string | null;
  delivered_at?: string | null;
  user_email?: string;
  user_name?: string;
  payment_provider?: "vnpay_sandbox" | null;
}

interface OrderItemRow {
  id: number;
  product_id: number | null;
  product_name: string;
  unit_price: number;
  quantity: number;
  subtotal: number;
  product_image: string | null;
}

interface OrderStatusHistoryRow {
  id: number;
  from_status: string | null;
  to_status: string;
  actor_role: "customer" | "admin";
  actor_name: string | null;
  changed_at: string;
  event_description: string;
}

interface VnpayTransactionRow {
  id: number;
  order_id: number;
  txn_ref: string;
  request_key: string;
  amount: number;
  status: "PENDING" | "PAID" | "FAILED" | "REVIEW";
  transaction_no: string | null;
  response_code: string | null;
  transaction_status: string | null;
  payment_state: VnpayPaymentState;
  failure_category: string | null;
  created_at: string;
  expires_at: string;
  updated_at: string;
  paid_at: string | null;
}

type VnpayTransactionSummary = Pick<VnpayTransactionRow,
  "txn_ref" | "status" | "transaction_no" | "response_code" | "payment_state" |
  "failure_category" | "created_at" | "expires_at" | "paid_at">;

class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfter?: number) {
    super(message);
  }
}

const jsonHeaders = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff"
};
const utf8Encoder = new TextEncoder();
const statuses = ["pending", "confirmed", "preparing", "shipping", "delivered", "cancelled"] as const;
const paymentStatuses = ["unpaid", "paid", "refunded"] as const;
const allowedPaymentTransitions: Record<string, readonly string[]> = {
  unpaid: ["paid"],
  paid: ["refunded"],
  refunded: []
};
const paymentMethods = ["cod", "bank_transfer"] as const;
const demoShippingMethods = {
  standard: { name: "Standard Delivery", estimate: "3–5 ngày làm việc", fee: 0 },
  express: { name: "Express Delivery", estimate: "1–2 ngày làm việc", fee: 30_000 },
  same_day: { name: "Same-day Delivery", estimate: "Trong ngày", fee: 50_000 }
} as const;
const demoTrackingStatuses = ["PLACE_ORDER", "PREPARING", "SHIPPED", "DELIVERED"] as const;
type DemoTrackingStatus = typeof demoTrackingStatuses[number];
const demoTrackingTransitions: Record<DemoTrackingStatus, readonly DemoTrackingStatus[]> = {
  PLACE_ORDER: ["PREPARING"],
  PREPARING: ["SHIPPED"],
  SHIPPED: ["DELIVERED"],
  DELIVERED: []
};
const demoTrackingOrderStatuses: Record<DemoTrackingStatus, string> = {
  PLACE_ORDER: "pending",
  PREPARING: "confirmed",
  SHIPPED: "shipping",
  DELIVERED: "delivered"
};
const orderTrackingStatuses: Record<string, DemoTrackingStatus> = {
  pending: "PLACE_ORDER",
  confirmed: "PREPARING",
  preparing: "PREPARING",
  shipping: "SHIPPED",
  delivered: "DELIVERED"
};
const orderTrackingTimestampColumns: Record<string, string> = {
  confirmed: "preparing_at",
  shipping: "shipped_at",
  delivered: "delivered_at"
};
const statusTransitions: Record<string, readonly string[]> = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["preparing", "cancelled"],
  preparing: ["shipping", "cancelled"],
  shipping: ["delivered", "cancelled"],
  delivered: [],
  cancelled: []
};
const statusLabels: Record<string, string> = {
  pending: "chờ xác nhận",
  confirmed: "đã xác nhận",
  preparing: "đang chuẩn bị",
  shipping: "đang giao",
  delivered: "đã giao",
  cancelled: "đã hủy"
};
const productSpecificationKeys = new Set([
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
  "weight"
]);
const warnedInvalidSpecificationProducts = new Set<number>();
const RATE_LIMIT_WINDOW_MS = 60_000;
let lastRateLimitCleanupAt = 0;

function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  const responseHeaders = new Headers(jsonHeaders);
  new Headers(headers).forEach((value, key) => responseHeaders.set(key, value));
  return new Response(JSON.stringify(data), {
    status,
    headers: responseHeaders
  });
}

function fail(status: number, detail: string): never {
  throw new ApiError(status, detail);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJson(request: Request, maxBytes = 32_768): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers.get("content-length") || "0");
  if (contentLength > maxBytes) fail(413, "Request body quá lớn.");

  let value: unknown;
  try {
    const reader = request.body?.getReader();
    if (!reader) fail(400, "Request body bị thiếu.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      size += chunk.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        fail(413, "Request body quá lớn.");
      }
      chunks.push(chunk);
    }
    const merged = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    value = JSON.parse(new TextDecoder().decode(merged));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    fail(400, "JSON không hợp lệ hoặc request body bị thiếu.");
  }
  if (!isRecord(value)) fail(400, "JSON body phải là object.");
  return value;
}

function requiredString(
  body: Record<string, unknown>,
  key: string,
  minLength: number,
  maxLength: number,
  label = key
): string {
  const value = body[key];
  if (typeof value !== "string") fail(422, `${label} không hợp lệ.`);
  const normalized = value.trim();
  if (normalized.length < minLength || normalized.length > maxLength) {
    fail(422, `${label} phải có từ ${minLength} đến ${maxLength} ký tự.`);
  }
  return normalized;
}

function optionalString(
  body: Record<string, unknown>,
  key: string,
  maxLength: number,
  label = key
): string | null {
  const value = body[key];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > maxLength) {
    fail(422, `${label} không hợp lệ.`);
  }
  return value.trim() || null;
}

function integer(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    fail(422, `${label} không hợp lệ.`);
  }
  return value;
}

function passwordString(
  body: Record<string, unknown>,
  key: string,
  minLength: number,
  label: string
): string {
  const value = body[key];
  if (typeof value !== "string" || value.length < minLength || value.length > 72) {
    fail(422, `${label} phải có từ ${minLength} đến 72 ký tự.`);
  }
  return value;
}

function normalizedEmail(value: unknown): { email: string; normalized: string } {
  if (typeof value !== "string") fail(422, "Email không hợp lệ.");
  const email = value.trim();
  if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    fail(422, "Email không hợp lệ.");
  }
  return { email, normalized: email.toLowerCase() };
}

function userResponse(user: UserRow): Record<string, unknown> {
  return {
    id: user.id,
    full_name: user.full_name,
    email: user.email,
    phone: user.phone,
    address: user.address,
    role: user.role
  };
}

function isSafeProductImage(image: string): boolean {
  if (image.startsWith("assets/images/")) {
    return /^[A-Za-z0-9._/-]+$/.test(image) &&
      !image.split("/").some(part => part === "" || part === "." || part === "..");
  }
  try {
    const url = new URL(image);
    return url.protocol === "https:" &&
      url.hostname === "images.unsplash.com" &&
      !url.port &&
      !url.username &&
      !url.password;
  } catch {
    return false;
  }
}

function reportInvalidProductSpecifications(productId: number): void {
  if (warnedInvalidSpecificationProducts.has(productId)) return;
  warnedInvalidSpecificationProducts.add(productId);
  console.warn("Invalid product specifications omitted", JSON.stringify({ productId }));
}

function parseProductSpecifications(
  value: string | null,
  productId: number
): Record<string, string | number | boolean> | null {
  if (!value) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    reportInvalidProductSpecifications(productId);
    return null;
  }
  if (!isRecord(parsed)) {
    reportInvalidProductSpecifications(productId);
    return null;
  }

  const specifications: Record<string, string | number | boolean> = {};
  let invalidEntry = false;
  for (const [key, entry] of Object.entries(parsed)) {
    if (!productSpecificationKeys.has(key) ||
        (typeof entry !== "string" && typeof entry !== "number" && typeof entry !== "boolean") ||
        (typeof entry === "string" && entry.length > 500) ||
        (typeof entry === "number" && !Number.isFinite(entry))) {
      invalidEntry = true;
      continue;
    }
    specifications[key] = entry;
  }
  if (invalidEntry) reportInvalidProductSpecifications(productId);
  return specifications;
}

function publicProduct(product: ProductRow): Record<string, unknown> {
  return {
    id: product.id,
    name: product.name,
    brand: product.brand,
    category: product.category,
    description: product.description,
    price: product.price,
    sale_price: product.sale_price,
    image: product.image && isSafeProductImage(product.image) ? product.image : null,
    badge: product.badge,
    stock: product.stock,
    specifications: parseProductSpecifications(product.specifications, product.id),
    is_active: Boolean(product.is_active),
  };
}

async function authenticate(request: Request, env: Env): Promise<UserRow> {
  const authorization = request.headers.get("authorization") || "";
  const match = /^Bearer\s+([^\s]+)$/i.exec(authorization);
  if (!match) fail(401, "Vui lòng đăng nhập.");
  const claims = await verifyAccessTokenClaims(match[1], env.SECRET_KEY);
  if (!claims) fail(401, "Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.");
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(claims.userId).first<UserRow>();
  if (!user) fail(401, "Vui lòng đăng nhập.");
  if (claims.sessionVersion !== (user.session_version ?? 0)) {
    fail(401, "Phiên đăng nhập đã bị thu hồi. Vui lòng đăng nhập lại.");
  }
  return user;
}

async function requireAdmin(request: Request, env: Env): Promise<UserRow> {
  const user = await authenticate(request, env);
  if (user.role !== "admin") fail(403, "Yêu cầu quyền admin.");
  return user;
}

async function checkRateLimit(
  request: Request,
  env: Env,
  scope: string,
  subject: string | null,
  limits: readonly [number, number],
  detail: string
): Promise<void> {
  const now = Date.now();
  const windowStart = Math.floor(now / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_WINDOW_MS;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const lanes = [`${scope}:ip:${ip}`, ...(subject ? [`${scope}:subject:${subject}`] : [])];
  const keys = await Promise.all(lanes.flatMap(lane => [
    hmacHex(`${lane}:${windowStart}`, env.SECRET_KEY),
    hmacHex(`${lane}:${windowStart - RATE_LIMIT_WINDOW_MS}`, env.SECRET_KEY)
  ]));
  const currentKeys = lanes.map((_, index) => keys[index * 2]);
  const previousKeys = lanes.map((_, index) => keys[index * 2 + 1]);

  if (now - lastRateLimitCleanupAt >= RATE_LIMIT_WINDOW_MS) {
    lastRateLimitCleanupAt = now;
    try {
      await env.DB.prepare("DELETE FROM auth_rate_limits WHERE window_start < ?")
        .bind(windowStart - RATE_LIMIT_WINDOW_MS).run();
    } catch (error) {
      console.warn("Rate limit cleanup failed", JSON.stringify({
        error: error instanceof Error ? error.name : "UnknownError"
      }));
    }
  }

  try {
    const insertStatements = currentKeys.map(key =>
      env.DB.prepare(`INSERT INTO auth_rate_limits (rate_key, window_start, attempts)
        VALUES (?, ?, 1)
        ON CONFLICT(rate_key) DO UPDATE SET attempts = auth_rate_limits.attempts + 1`)
        .bind(key, windowStart)
    );
    const selectedKeys = [...currentKeys, ...previousKeys];
    const placeholders = selectedKeys.map(() => "?").join(",");
    const results = await env.DB.batch([
      ...insertStatements,
      env.DB.prepare(`SELECT rate_key, attempts FROM auth_rate_limits
        WHERE rate_key IN (${placeholders})`).bind(...selectedKeys)
    ]);
    const queryResult = results[results.length - 1];
    if (!Array.isArray(queryResult?.results)) {
      throw new Error("Rate-limit query returned no result set.");
    }
    const counts = new Map<string, number>();
    for (const row of queryResult.results as Array<{ rate_key: string; attempts: number }>) {
      if (typeof row.rate_key !== "string" ||
          !Number.isSafeInteger(Number(row.attempts)) ||
          Number(row.attempts) < 1) {
        throw new Error("Rate-limit query returned invalid counters.");
      }
      counts.set(row.rate_key, Number(row.attempts));
    }
    if (currentKeys.some(key => !counts.has(key))) {
      throw new Error("Rate-limit counter was not persisted.");
    }
    const attempts = currentKeys.map((key, index) =>
      (counts.get(key) || 0) + (counts.get(previousKeys[index]) || 0)
    );
    if (attempts[0] > limits[0] || (subject && attempts[1] > limits[1])) {
      // A fresh attempt adds one. At the next boundary only this bucket survives.
      const windows = currentKeys.some((key, index) => (counts.get(key) || 0) >= limits[index]) ? 2 : 1;
      const retryAfter = Math.max(1, Math.ceil((windowStart + windows * RATE_LIMIT_WINDOW_MS - Date.now()) / 1000));
      throw new ApiError(429, detail.replace(/Vui lòng thử lại sau một phút\.?/i, "").trim(), retryAfter);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    console.error("Rate limit unavailable", JSON.stringify({
      error: error instanceof Error ? error.name : "UnknownError"
    }));
    fail(503, "Dịch vụ tạm thời không khả dụng. Vui lòng thử lại sau.");
  }
}

async function checkAuthRateLimit(
  request: Request,
  env: Env,
  email: string,
  action: "login" | "register"
): Promise<void> {
  const limits = action === "login" ? [30, 8] as const : [10, 4] as const;
  await checkRateLimit(
    request,
    env,
    `auth:${action}`,
    email,
    limits,
    "Quá nhiều yêu cầu. Vui lòng thử lại sau một phút."
  );
}

async function checkAdminRateLimit(
  request: Request,
  env: Env,
  admin: UserRow,
  write: boolean
): Promise<void> {
  await checkRateLimit(
    request,
    env,
    `admin:${write ? "write" : "read"}`,
    String(admin.id),
    write ? [60, 30] : [120, 60],
    "Quá nhiều yêu cầu quản trị. Vui lòng thử lại sau một phút."
  );
}

function parsePage(url: URL, maxPageSize: number, defaultPageSize: number): {
  page: number;
  pageSize: number;
} {
  const page = integer(Number(url.searchParams.get("page") || "1"), 1, 1_000_000, "page");
  const pageSize = integer(
    Number(url.searchParams.get("page_size") || String(defaultPageSize)),
    1,
    maxPageSize,
    "page_size"
  );
  return { page, pageSize };
}

function pagination(total: number, page: number, pageSize: number): Record<string, number> {
  return { total, page, page_size: pageSize, total_pages: Math.ceil(total / pageSize) };
}

function boundedSearch(value: string): string {
  let result = "";
  let bytes = 0;
  for (const character of value.trim()) {
    const characterBytes = utf8Encoder.encode(character).byteLength;
    if (bytes + characterBytes > 48) break;
    result += character;
    bytes += characterBytes;
  }
  return result;
}

async function orderItems(env: Env, orderId: number): Promise<Record<string, unknown>[]> {
  const result = await env.DB.prepare(`SELECT
      oi.id, oi.product_id, oi.product_name, oi.unit_price, oi.quantity, oi.subtotal,
      p.image AS product_image
    FROM order_items oi
    LEFT JOIN products p ON p.id = oi.product_id
    WHERE oi.order_id = ?
    ORDER BY oi.id`).bind(orderId).all<OrderItemRow>();
  return result.results.map(item => ({
    ...item,
    product_image: item.product_image && isSafeProductImage(item.product_image)
      ? item.product_image
      : null
  }));
}

async function orderItemsForOrders(
  env: Env,
  orderIds: number[]
): Promise<Map<number, Record<string, unknown>[]>> {
  const grouped = new Map<number, Record<string, unknown>[]>();
  if (orderIds.length === 0) return grouped;
  const placeholders = orderIds.map(() => "?").join(",");
  const result = await env.DB.prepare(`SELECT
      oi.order_id, oi.id, oi.product_id, oi.product_name, oi.unit_price, oi.quantity, oi.subtotal,
      p.image AS product_image
    FROM order_items oi
    LEFT JOIN products p ON p.id = oi.product_id
    WHERE oi.order_id IN (${placeholders})
    ORDER BY oi.order_id, oi.id`).bind(...orderIds).all<OrderItemRow & { order_id: number }>();
  for (const item of result.results) {
    const items = grouped.get(item.order_id) || [];
    items.push({
      id: item.id,
      product_id: item.product_id,
      product_name: item.product_name,
      unit_price: item.unit_price,
      quantity: item.quantity,
      subtotal: item.subtotal,
      product_image: item.product_image && isSafeProductImage(item.product_image)
        ? item.product_image
        : null
    });
    grouped.set(item.order_id, items);
  }
  return grouped;
}

function trackingTimestamps(order: OrderRow): Record<DemoTrackingStatus, string | null> {
  return {
    PLACE_ORDER: order.place_order_at ?? order.created_at ?? null,
    PREPARING: order.preparing_at ?? null,
    SHIPPED: order.shipped_at ?? null,
    DELIVERED: order.delivered_at ?? null
  };
}

type CheckoutGate = "ready" | "challenge" | "review" | "denied";

const devWorkerOrigin = "https://hoangdz-store-api-dev.hoangdz0283.workers.dev";

// Only the original, validated checkout method is authoritative. Hosted
// payments are also stored as bank_transfer for compatibility with old orders.
function isOfflinePayment(method: string): boolean {
  return method === "cod" || method === "bank_transfer";
}

async function checkoutGate(env: Env, orderId: number): Promise<{
  gate: CheckoutGate;
  authenticationStatus: string;
  authenticationMethod: string;
  reviewStatus: string;
}> {
  const assessment = await env.DB.prepare(`SELECT adaptive_decision, authentication_status,
      authentication_method, review_status, enforcement_action, risk_level, gnn_status,
      o.checkout_fingerprint AS fingerprint, o.payment_method, o.payment_provider
    FROM fraud_assessments f JOIN orders o ON o.id=f.order_id WHERE f.order_id = ?`)
    .bind(orderId).first<{
      enforcement_action: string | null;
      fingerprint: string | null;
      payment_method: string;
      payment_provider: string | null;
      risk_level: string;
      gnn_status: string;
      adaptive_decision: string;
      authentication_status: string;
      authentication_method: string;
      review_status: string;
    }>();
  if (!assessment) {
    return { gate: "ready", authenticationStatus: "none", authenticationMethod: "none", reviewStatus: "not_required" };
  }
  const state = {
    authenticationStatus: assessment.authentication_status,
    authenticationMethod: assessment.authentication_method,
    reviewStatus: assessment.review_status
  };
  if (assessment.adaptive_decision === "DENY" || assessment.review_status === "rejected") {
    return { gate: "denied", ...state };
  }
  // Never infer an exemption for a legacy pending order from its method alone.
  if (assessment.enforcement_action === "monitor_only" && assessment.review_status === "not_required" &&
      isOfflinePayment(assessment.payment_method) && !assessment.payment_provider &&
      !assessment.fingerprint?.includes(":") && assessment.gnn_status === "complete") {
    return { gate: "ready", ...state };
  }
  if (assessment.fingerprint?.startsWith("VNPAYQR:")) {
    if (assessment.risk_level === "critical" || assessment.gnn_status !== "complete")
      return { gate: "denied", ...state };
    if (assessment.enforcement_action === "reconcile") return { gate: "review", ...state };
    if (assessment.enforcement_action === "monitor_only" && assessment.review_status === "not_required" &&
        ["CHALLENGE", "REVIEW"].includes(assessment.adaptive_decision)) return { gate: "ready", ...state };
  }
  if (assessment.review_status === "pending" ||
      (assessment.adaptive_decision === "REVIEW" && assessment.review_status !== "approved")) {
    return { gate: "review", ...state };
  }
  if (assessment.adaptive_decision === "CHALLENGE" && assessment.authentication_status !== "verified") {
    return { gate: "challenge", ...state };
  }
  return { gate: "ready", ...state };
}

function requireCheckoutReady(gate: CheckoutGate): void {
  if (gate === "challenge") fail(409, "Vui lòng hoàn tất xác thực bổ sung trước khi thanh toán.");
  if (gate === "review") fail(409, "Đơn hàng đang chờ Admin kiểm duyệt.");
  if (gate === "denied") fail(403, "Đơn hàng không được phép tiếp tục.");
}

async function orderResponse(
  env: Env,
  order: OrderRow,
  includeUser = false,
  includedItems?: Record<string, unknown>[],
  includedVnpayTransaction?: VnpayTransactionSummary | null
): Promise<Record<string, unknown>> {
  const checkout = await checkoutGate(env, order.id);
  const simulation = isStripeOrder(order) ? await env.DB.prepare("SELECT research_completed_at FROM stripe_card_orders WHERE order_id=? AND research_only=1")
    .bind(order.id).first<{research_completed_at:number|null}>() : null;
  const vnpayTransaction = includedVnpayTransaction === undefined
    ? await env.DB.prepare(`SELECT txn_ref, status, transaction_no,
        response_code, payment_state, failure_category, created_at, expires_at, paid_at
      FROM vnpay_transactions WHERE order_id = ?
      ORDER BY id DESC LIMIT 1`)
      .bind(order.id).first<VnpayTransactionSummary>()
    : includedVnpayTransaction;
  const vnpayRetryable = order.payment_provider === "vnpay_sandbox" &&
    order.payment_status === "unpaid" &&
    order.status !== "cancelled" &&
    checkout.gate === "ready" &&
    (!vnpayTransaction ||
      vnpayTransaction.status === "FAILED" ||
      Boolean(vnpayTransaction.expires_at && Date.parse(vnpayTransaction.expires_at) <= Date.now()));
  const paymentEvents = includeUser && vnpayTransaction
    ? (await env.DB.prepare(`SELECT event_type, response_code, transaction_status, created_at,
          callback_source, vnp_card_type, vnp_bank_code
        FROM vnpay_payment_events
        WHERE transaction_id = (
          SELECT id FROM vnpay_transactions WHERE order_id = ?
          ORDER BY id DESC LIMIT 1
        )
        ORDER BY created_at DESC, id DESC LIMIT 20`)
      .bind(order.id)
      .all<{
        event_type: string;
        callback_source: string | null;
        vnp_card_type: string | null;
        vnp_bank_code: string | null;
        response_code: string;
        transaction_status: string;
        created_at: string;
      }>()).results
    : [];
  return {
    id: order.id,
    ...(includeUser ? {
      user_id: order.user_id,
      user_email: order.user_email || "",
      user_name: order.user_name || ""
    } : {}),
    recipient_name: order.recipient_name,
    recipient_phone: order.recipient_phone,
    shipping_address: order.shipping_address,
    shipping_details: order.shipping_details ? JSON.parse(order.shipping_details) : null,
    billing_address: order.billing_address ?? null,
    total_amount: order.total_amount,
    payment_method: isStripeOrder(order) ? "stripe_card" : order.demo_payment_result === "DEMO_SUCCESS" || order.demo_payment_brand
      ? "simulation"
      : order.payment_provider === "vnpay_sandbox" || vnpayTransaction
        ? "vnpay"
        : order.payment_method,
    payment_provider: order.payment_provider ?? (vnpayTransaction ? "vnpay_sandbox" : null),
    vnpay_channel: orderVnpayChannel(order) ?? null,
    vnpay_retryable: vnpayRetryable,
    vnpay_transaction: vnpayTransaction ? {
      txn_ref: vnpayTransaction.txn_ref,
      status: vnpayTransaction.status,
      transaction_no: vnpayTransaction.transaction_no,
      response_code: vnpayTransaction.response_code,
      payment_state: vnpayTransaction.payment_state,
      failure_category: vnpayTransaction.failure_category,
      created_at: vnpayTransaction.created_at,
      expires_at: vnpayTransaction.expires_at,
      paid_at: vnpayTransaction.paid_at
    } : null,
    ...(includeUser ? { payment_events: paymentEvents } : {}),
    research_payment: simulation ? (simulation.research_completed_at === null ? "pending" : "completed") : null,
    payment_status: order.payment_status,
    status: order.status,
    checkout_gate: checkout.gate,
    checkout_denied: checkout.gate === "denied",
    checkout_authentication_status: checkout.authenticationStatus,
    checkout_authentication_method: checkout.authenticationMethod,
    checkout_review_status: checkout.reviewStatus,
    demo_checkout: Boolean(order.demo_checkout),
    shipping_method: order.shipping_method ?? null,
    shipping_fee: order.shipping_fee ?? 0,
    demo_payment_brand: order.demo_payment_brand ?? null,
    demo_payment_result: order.demo_payment_result ?? null,
    virtual_tracking_code: order.virtual_tracking_code ?? null,
    tracking_status: order.tracking_status ?? orderTrackingStatuses[order.status] ?? null,
    tracking_timestamps: trackingTimestamps(order),
    note: order.note,
    created_at: order.created_at,
    items: includedItems || await orderItems(env, order.id)
  };
}

async function orderStatusHistory(
  env: Env,
  orderId: number
): Promise<OrderStatusHistoryRow[]> {
  const result = await env.DB.prepare(`SELECT
      h.id, h.from_status, h.to_status, h.actor_role,
      u.full_name AS actor_name, h.changed_at, h.event_description
    FROM order_status_history h
    LEFT JOIN users u ON u.id = h.actor_user_id
    WHERE h.order_id = ?
    ORDER BY h.id`)
    .bind(orderId).all<OrderStatusHistoryRow>();
  return result.results.map(event => ({
    ...event,
    actor_name: event.actor_name || (event.actor_role === "admin" ? "Quản trị viên" : "Khách hàng")
  }));
}

function normalizedActorRole(role: string): "customer" | "admin" {
  return role === "admin" ? "admin" : "customer";
}

function statusHistoryDescription(
  fromStatus: string | null,
  toStatus: string,
  actorRole: "customer" | "admin"
): string {
  if (fromStatus === null) return "Đơn hàng được tạo.";
  if (toStatus === "cancelled") {
    return actorRole === "admin" ? "Quản trị viên đã hủy đơn hàng." : "Khách hàng đã hủy đơn hàng.";
  }
  return `Trạng thái chuyển từ ${statusLabels[fromStatus] || fromStatus} sang ${statusLabels[toStatus] || toStatus}.`;
}

function statusHistoryInsert(
  env: Env,
  orderId: number,
  fromStatus: string,
  toStatus: string,
  actor: UserRow,
  changedAt: string,
  eventKey: string
): D1PreparedStatement {
  const actorRole = normalizedActorRole(actor.role);
  return env.DB.prepare(`INSERT INTO order_status_history (
      order_id, from_status, to_status, actor_user_id, actor_role, changed_at, event_description, event_key
    )
    SELECT id, ?, ?, ?, ?, ?, ?, ?
    FROM orders
    WHERE id = ? AND status = ?
    ON CONFLICT(event_key) DO NOTHING`)
    .bind(
      fromStatus,
      toStatus,
      actor.id,
      actorRole,
      changedAt,
      statusHistoryDescription(fromStatus, toStatus, actorRole),
      eventKey,
      orderId,
      toStatus
    );
}

function initialStatusHistoryInsert(
  env: Env,
  checkoutKey: string,
  actor: UserRow,
  changedAt: string
): D1PreparedStatement {
  return env.DB.prepare(`INSERT INTO order_status_history (
      order_id, from_status, to_status, actor_user_id, actor_role, changed_at, event_description, event_key
    )
    SELECT id, NULL, 'pending', ?, ?, ?, 'Đơn hàng được tạo.', printf('order:%d:created', id)
    FROM orders
    WHERE checkout_key = ? AND status = 'pending'
    ON CONFLICT(event_key) DO NOTHING`)
    .bind(actor.id, normalizedActorRole(actor.role), changedAt, checkoutKey);
}

async function getOrder(env: Env, orderId: number, includeUser = false): Promise<OrderRow | null> {
  const query = includeUser
    ? `SELECT o.*, u.email AS user_email, u.full_name AS user_name
       FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?`
    : "SELECT * FROM orders WHERE id = ?";
  return env.DB.prepare(query).bind(orderId).first<OrderRow>();
}

async function restoreOrderInventory(
  env: Env,
  orderId: number,
  cancelKey: string
): Promise<D1PreparedStatement[]> {
  return [
    env.DB.prepare(`UPDATE products
      SET stock = stock + (
        SELECT COALESCE(SUM(oi.quantity), 0)
        FROM order_items oi
        WHERE oi.order_id = ? AND oi.product_id = products.id AND oi.stock_deducted = 1
      )
      WHERE id IN (
        SELECT product_id FROM order_items
        WHERE order_id = ? AND product_id IS NOT NULL AND stock_deducted = 1
      )
      AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND cancel_key = ?)`)
      .bind(orderId, orderId, orderId, cancelKey),
    env.DB.prepare(`UPDATE order_items
      SET stock_deducted = 0
      WHERE order_id = ? AND stock_deducted = 1
      AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND cancel_key = ?)`)
      .bind(orderId, orderId, cancelKey)
  ];
}

async function transitionOrderStatus(
  env: Env,
  order: OrderRow,
  nextStatus: string,
  actor: UserRow,
  options: { note?: string | null } = {}
): Promise<{ status: string; tracking_status: DemoTrackingStatus | null; tracking_timestamps: Record<DemoTrackingStatus, string | null>; status_history: OrderStatusHistoryRow[] }> {
  if (nextStatus === order.status) {
    return {
      status: order.status,
      tracking_status: order.tracking_status ?? null,
      tracking_timestamps: trackingTimestamps(order),
      status_history: await orderStatusHistory(env, order.id)
    };
  }
  if (!statusTransitions[order.status]?.includes(nextStatus)) {
    fail(order.demo_checkout ? 409 : 400, `Không thể chuyển trạng thái từ '${order.status}' sang '${nextStatus}'.`);
  }
  let cancelIntentId: string | null = null;
  if (isStripeOrder(order)) {
    if (nextStatus === "cancelled") {
      if (order.payment_status === "paid") fail(409, "Đơn thẻ đã thanh toán.");
      const row = await env.DB.prepare("SELECT intent_id FROM stripe_card_orders WHERE order_id=? AND research_only=0")
        .bind(order.id).first<{intent_id:string|null}>();
      if (row && !row.intent_id) fail(409, "Đang tạo phiên thẻ. Hãy kiểm tra lại sau.");
      cancelIntentId = row?.intent_id || null;
      if (row?.intent_id) {
        const intent = await stripeIntent(env, "/" + row.intent_id);
        await syncCardIntent(env, order, intent);
        if (intent.status !== "canceled") {
          if (!["requires_confirmation","requires_action","requires_payment_method"].includes(intent.status))
            fail(409, "Stripe đang xử lý hoặc đã thu tiền. Hãy kiểm tra trạng thái đơn.");
          const cancelled = await stripeIntent(env, "/" + intent.id + "/cancel", {}, "cancel-" + intent.id);
          if (cancelled.status !== "canceled") fail(409, "Stripe chưa xác nhận hủy phiên thanh toán.");
        }
      }
    }
    if (nextStatus !== "cancelled" && order.payment_status !== "paid") fail(409, "Đơn thẻ đang chờ thanh toán.");
  }
  if (order.payment_provider === "vnpay_sandbox") {
    if (nextStatus !== "cancelled" && orderVnpayChannel(order) === "VNPAYQR") {
      requireCheckoutReady((await checkoutGate(env, order.id)).gate);
      const eligible = await env.DB.prepare(`SELECT 1 FROM fraud_assessments f WHERE f.order_id=?
        AND (f.enforcement_action IS NULL OR (f.enforcement_action='monitor_only' AND EXISTS (
          SELECT 1 FROM vnpay_transactions t JOIN vnpay_payment_events e ON e.transaction_id=t.id
          WHERE t.order_id=f.order_id AND t.status='PAID' AND t.payment_state='PAYMENT_SUCCEEDED'
            AND t.paid_at IS NOT NULL AND e.callback_source='IPN' AND e.vnp_card_type='QRCODE'
            AND e.event_type='PAYMENT_SUCCEEDED' AND e.response_code='00' AND e.transaction_status='00'
        )))`).bind(order.id).first();
      if (!eligible) fail(409, "Cần đối soát giao dịch VNPAY QR trước khi giao hàng.");
    }
    if (["confirmed", "preparing", "shipping", "delivered"].includes(nextStatus) &&
        order.payment_status !== "paid") {
      fail(409, "Không thể xử lý đơn VNPAY trước khi giao dịch được xác nhận.");
    }
    if (nextStatus === "cancelled") {
      if (order.payment_status === "paid") {
        fail(409, "Đơn VNPAY đã thanh toán cần được xử lý hoàn tiền trước khi hủy.");
      }
      const activePayment = await env.DB.prepare(`SELECT id, expires_at
        FROM vnpay_transactions WHERE order_id = ? AND status = 'PENDING'
        ORDER BY id DESC LIMIT 1`)
        .bind(order.id).first<{ id: number; expires_at: string }>();
      if (activePayment && activePayment.expires_at > new Date().toISOString()) {
        fail(409, "Không thể hủy đơn khi VNPAY vẫn đang xử lý thanh toán.");
      }
      if (activePayment) {
        await env.DB.prepare(`UPDATE vnpay_transactions SET status = 'FAILED',
            payment_state = 'PAYMENT_EXPIRED', failure_category = 'expired', updated_at = ?
          WHERE id = ? AND status = 'PENDING'`)
          .bind(new Date().toISOString(), activePayment.id).run();
      }
    }
  }

  const changedAt = new Date().toISOString();
  const eventKey = `order:${order.id}:${order.status}:${nextStatus}`;
  const cancelKey = nextStatus === "cancelled" ? crypto.randomUUID() : null;
  const shouldRestoreInventory = nextStatus === "cancelled" &&
    ["pending", "confirmed", "preparing"].includes(order.status);
  const supportsTrackingColumns = order.tracking_status !== undefined;
  const trackingStatus = supportsTrackingColumns
    ? nextStatus === "cancelled"
      ? order.tracking_status ?? orderTrackingStatuses[order.status] ?? null
      : orderTrackingStatuses[nextStatus] ?? null
    : null;
  const timestampColumn = supportsTrackingColumns && nextStatus !== "cancelled"
    ? orderTrackingTimestampColumns[nextStatus]
    : null;
  const assignments = ["status = ?", "cancel_key = ?"];
  const bindings: (string | number | null)[] = [nextStatus, cancelKey];
  if (options.note !== undefined) {
    assignments.push("note = ?");
    bindings.push(options.note);
  }
  const shouldUpdateTracking = supportsTrackingColumns && Boolean(trackingStatus) &&
    (Boolean(timestampColumn) || (nextStatus === "cancelled" && !order.demo_checkout));
  if (shouldUpdateTracking && trackingStatus) {
    assignments.push("tracking_status = ?");
    bindings.push(trackingStatus);
    if (timestampColumn) {
      assignments.push(`${timestampColumn} = ?`);
      bindings.push(changedAt);
    }
  }
  bindings.push(order.id, order.status, eventKey);

  const cardCancelGuard = isStripeOrder(order) && nextStatus === "cancelled"
    ? " AND payment_status='unpaid' AND NOT EXISTS (SELECT 1 FROM stripe_card_orders WHERE order_id=orders.id AND research_completed_at IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM stripe_card_orders WHERE order_id=orders.id AND research_only=0 AND (intent_id IS NULL OR intent_id IS NOT ?))"
    : "";
  const updateStatement = env.DB.prepare(`UPDATE orders
    SET ${assignments.join(", ")}
    WHERE id = ? AND status = ?
      AND NOT EXISTS (SELECT 1 FROM order_status_history WHERE event_key = ?)${cardCancelGuard}
      ${nextStatus === "cancelled" ? "AND payment_status <> 'paid' AND NOT EXISTS (SELECT 1 FROM vnpay_transactions v WHERE v.order_id=orders.id AND v.status='PENDING')" : ""}`)
    .bind(...bindings, ...(cardCancelGuard ? [cancelIntentId] : []));
  const statements = [
    updateStatement,
    statusHistoryInsert(env, order.id, order.status, nextStatus, actor, changedAt, eventKey),
    ...(cancelKey && shouldRestoreInventory
      ? await restoreOrderInventory(env, order.id, cancelKey)
      : [])
  ];
  const results = await env.DB.batch(statements);
  if (Number(results[0].meta.changes) !== 1) {
    fail(409, "Trạng thái đơn hàng vừa thay đổi. Hãy tải lại.");
  }

  const updatedOrder: OrderRow = { ...order, status: nextStatus };
  if (shouldUpdateTracking && trackingStatus) updatedOrder.tracking_status = trackingStatus;
  if (timestampColumn === "preparing_at") updatedOrder.preparing_at = changedAt;
  if (timestampColumn === "shipped_at") updatedOrder.shipped_at = changedAt;
  if (timestampColumn === "delivered_at") updatedOrder.delivered_at = changedAt;
  return {
    status: nextStatus,
    tracking_status: updatedOrder.tracking_status ?? null,
    tracking_timestamps: trackingTimestamps(updatedOrder),
    status_history: await orderStatusHistory(env, order.id)
  };
}

async function cancelOrder(
  env: Env,
  orderId: number,
  user: UserRow,
  reason: string | null
): Promise<Record<string, unknown>> {
  const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
    .bind(orderId, user.id).first<OrderRow>();
  if (!order) fail(404, "Không tìm thấy đơn hàng.");
  if (order.status !== "pending") fail(400, "Chỉ có thể hủy đơn hàng đang chờ xác nhận.");
  if (order.payment_status === "paid") fail(409, "Đơn đã thanh toán cần được xử lý hoàn tiền trước khi hủy.");
  if ((await checkoutGate(env, orderId)).gate === "denied") fail(403, "Đơn bị từ chối theo chính sách bảo mật.");

  const note = reason ? `${order.note || ""}\n[Lý do hủy]: ${reason}`.trim() : order.note;
  const result = await transitionOrderStatus(env, order, "cancelled", user, { note });
  return {
    message: "Hủy đơn hàng thành công",
    order_id: orderId,
    status: result.status,
    status_history: result.status_history
  };
}

async function evaluateAdaptiveRisk(
  request: Request,
  env: Env,
  user: UserRow,
  totalAmount: number,
  shippingAddress: string,
  recipientPhone: string,
  paymentMethod: string,
  checkoutId: string,
  productIds: number[]
): Promise<{
  gnnProbability: number;
  gnnModelVersion: string;
  gnnStatus: string;
  monitorOnly: boolean;
  riskScore: number;
  riskLevel: "low" | "medium" | "high" | "critical";
  adaptiveDecision: "ALLOW" | "CHALLENGE" | "REVIEW" | "DENY";
  authenticationStatus: string;
  reasons: string[];
  features: Record<string, number>;
  entities: Record<string, string | string[]>;
  riskFactors: Array<{ code: string; points: number }>;
  gnnFactors: unknown[];
  inferenceMs: number;
  graphNeighbors: number;
}> {
  const baseUrl = String(env.FRAUDGUARD_API_URL || "").trim().replace(/\/+$/, "");
  const integrationKey = env.FRAUDGUARD_API_KEY?.trim() || "";
  if (!baseUrl || !integrationKey) {
    fail(503, "Dịch vụ đánh giá giao dịch chưa được cấu hình.");
  }

  const userRef = await hmacHex(`user:${user.id}`, env.SECRET_KEY);
  const addressRef = await hmacHex(`address:${shippingAddress.normalize("NFKC").trim().toLowerCase()}`, env.SECRET_KEY);
  const installation = request.headers.get("X-Device-ID");
  const hasInstallation = installation && /^[a-f0-9-]{36}$/i.test(installation);
  const deviceSource = hasInstallation ? installation : `unknown:${user.id}`;

  const deviceRef = await hmacHex(`device:${deviceSource.slice(0, 512)}`, env.SECRET_KEY);
  const ip = request.headers.get("CF-Connecting-IP");
  const entities: Record<string, string | string[]> = {
    user: userRef,
    device: deviceRef,
    shipping_address: addressRef,
    email: await hmacHex(`email:${user.email_normalized}`, env.SECRET_KEY),
    phone: await hmacHex(`phone:${recipientPhone}`, env.SECRET_KEY),
    product: [...new Set(productIds)].slice(0, 12).map(String),
    session: checkoutId
  };
  if (ip) entities.ip = await hmacHex(`ip:${ip.slice(0, 128)}`, env.SECRET_KEY);

  const contextKinds = ["user", "device", "ip", "shipping_address", "email", "phone"] as const;
  const contextEntries = contextKinds.flatMap(kind => {
    const value = entities[kind];
    return typeof value === "string" ? [{ kind, value }] : [];
  });
  const linkedRows = contextEntries.length
    ? (await env.DB.prepare(`SELECT assessment.risk_score, assessment.adaptive_decision, assessment.risk_level,
          assessment.features_json, assessment.entities_json, orders.user_id
        FROM fraud_assessments AS assessment
        JOIN orders ON orders.id = assessment.order_id
        WHERE ${contextEntries.map(({ kind }) => `json_extract(assessment.entities_json, '$.${kind}') = ?`).join(" OR ")}
        ORDER BY assessment.created_at DESC LIMIT 100`)
      .bind(...contextEntries.map(entry => entry.value))
      .all<{
        risk_score: number;
        adaptive_decision: string;
        risk_level: string;
        features_json: string;
        entities_json: string;
        user_id: number;
      }>()).results
    : [];
  const priorDevices = new Set<string>();
  const priorIps = new Set<string>();
  const deviceAccounts = new Set<number>([user.id]);
  const addressAccounts = new Set<number>([user.id]);
  let linkedRisk = 0;
  for (const row of linkedRows) {
    const priorEntities = JSON.parse(row.entities_json) as Record<string, unknown>;
    if (typeof priorEntities.device === "string") {
      if (row.user_id === user.id) priorDevices.add(priorEntities.device);
      if (hasInstallation && priorEntities.device === deviceRef) deviceAccounts.add(row.user_id);
    }
    if (typeof priorEntities.ip === "string" && row.user_id === user.id) priorIps.add(priorEntities.ip);
    if (priorEntities.shipping_address === addressRef) addressAccounts.add(row.user_id);
    linkedRisk += Math.max(0, Math.min(100, row.risk_score)) / 100;
  }
  linkedRisk = linkedRows.length ? linkedRisk / linkedRows.length : 0;

  const [history, failedPayments, failedAuthentications] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS previous_transactions,
        SUM(CASE WHEN datetime(created_at) BETWEEN datetime('now', '-1 hour') AND datetime('now') THEN 1 ELSE 0 END) AS recent_transactions,
        MAX(created_at) AS last_created_at
      FROM orders WHERE user_id = ?`).bind(user.id).first<{
      previous_transactions: number;
      recent_transactions: number | null;
      last_created_at: string | null;
    }>(),
    env.DB.prepare(`SELECT COUNT(DISTINCT payment.id) + (SELECT COUNT(*) FROM stripe_card_failures sf JOIN orders so ON so.id = sf.order_id WHERE so.user_id = ?) AS total
      FROM vnpay_transactions AS payment
      JOIN orders ON orders.id = payment.order_id
      WHERE orders.user_id = ? AND payment.status = 'FAILED'
        AND COALESCE(payment.failure_category, '') NOT IN ('customer_cancelled', 'expired')`)
      .bind(user.id, user.id).first<{ total: number }>(),
    env.DB.prepare(`SELECT COALESCE(SUM(failed_attempts), 0)
      + (SELECT COUNT(*) FROM card_research_attempts a JOIN orders o ON o.id=a.order_id WHERE o.user_id=? AND a.outcome IN ('failed','cancelled'))
      + (SELECT COUNT(*) FROM stripe_card_failures f JOIN orders o ON o.id=f.order_id WHERE o.user_id=? AND f.authentication_failed=1)
      AS total FROM checkout_challenges
      WHERE user_id = ? AND method = 'passkey'`).bind(user.id,user.id,user.id).first<{ total: number }>()
  ]);
  const accountCreatedAt = user.created_at ? Date.parse(user.created_at) : Number.NaN;
  const lastOrderAt = history?.last_created_at ? Date.parse(history.last_created_at) : Number.NaN;
  const features: Record<string, number> = {
    account_age_days: Number.isFinite(accountCreatedAt) ? Math.max(0, (Date.now() - accountCreatedAt) / 86_400_000) : 0,
    amount: totalAmount,
    recent_transactions: Number(history?.recent_transactions || 0),
    failed_payments: Number(failedPayments?.total || 0),
    known_devices: priorDevices.size,
    new_device: Number(!hasInstallation || !priorDevices.has(deviceRef)),
    device_accounts: deviceAccounts.size,
    location_anomaly: Number(priorIps.size > 0 && (!ip || !priorIps.has(entities.ip as string))),
    previous_transactions: Number(history?.previous_transactions || 0),
    failed_authentications: Number(failedAuthentications?.total || 0),
    hours_since_last: Number.isFinite(lastOrderAt) ? Math.max(0, (Date.now() - lastOrderAt) / 3_600_000) : 720,
    linked_risk: linkedRisk,
    shared_address_accounts: addressAccounts.size
  };
  if (Object.values(features).some(value => !Number.isFinite(value) || value < 0)) {
    fail(503, "Không thể tạo dữ liệu đánh giá rủi ro hợp lệ.");
  }

  let response: Response;
  try {
    response = await fetch(baseUrl + "/api/integration/evaluate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Integration-Key": integrationKey
      },
      body: JSON.stringify({
        checkout_id: checkoutId,
        amount: totalAmount,
        payment_method: paymentMethod,
        features,
        entities
      }),
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    fail(503, "Không thể kết nối dịch vụ đánh giá giao dịch.");
  }

  if (!response.ok) {
    console.error("FraudGuard AI returned HTTP", response.status);
    fail(503, "Dịch vụ đánh giá giao dịch không khả dụng.");
  }
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    fail(503, "Dịch vụ đánh giá giao dịch trả về dữ liệu không hợp lệ.");
  }
  if (!isRecord(result) || !isRecord(result.gnn) || !isRecord(result.risk)) {
    fail(503, "Dịch vụ đánh giá giao dịch trả về dữ liệu không hợp lệ.");
  }
  const gnn = result.gnn;
  const risk = result.risk;
  const decision = result.adaptive_decision;
  const riskLevel = risk.level;
  const riskScore = risk.score;
  const probability = gnn.probability;
  const modelVersion = gnn.version;
  const inferenceMs = gnn.inference_ms;
  const graphNeighbors = gnn.neighbors;
  const offline = isOfflinePayment(paymentMethod);
  // Only a complete, matching GraphSAGE response can exempt a cash or transfer order.
  if (offline && (
    result.checkout_id !== checkoutId ||
    gnn.model !== "GraphSAGE" ||
    (decision === "CHALLENGE" && result.authentication_status !== "challenge") ||
    (typeof modelVersion === "string" && !modelVersion.trim()) ||
    (typeof inferenceMs === "number" && inferenceMs < 0) ||
    (risk.reasons !== undefined && (!Array.isArray(risk.reasons) || risk.reasons.some(item => typeof item !== "string"))) ||
    (risk.factors !== undefined && (!Array.isArray(risk.factors) || risk.factors.some(item =>
      !isRecord(item) || typeof item.code !== "string" || !Number.isFinite(item.points)))) ||
    (gnn.factors !== undefined && (!Array.isArray(gnn.factors) || gnn.factors.some(item =>
      !isRecord(item) || typeof item.feature !== "string" || !Number.isFinite(item.impact))))
  )) fail(503, "Dịch vụ đánh giá giao dịch trả về dữ liệu không hợp lệ.");
  const factorLimit = offline ? undefined : 20;
  const riskFactors = Array.isArray(risk.factors)
    ? risk.factors.filter(isRecord).map(factor => ({
      code: String(factor.code),
      points: Number(factor.points)
    })).slice(0, factorLimit)
    : [];
  if (
    gnn.status !== "complete" || typeof probability !== "number" || !Number.isFinite(probability) ||
    probability < 0 || probability > 1 || typeof modelVersion !== "string" || !modelVersion ||
    typeof inferenceMs !== "number" || !Number.isFinite(inferenceMs) ||
    typeof graphNeighbors !== "number" || !Number.isInteger(graphNeighbors) || graphNeighbors < 0 ||
    typeof riskScore !== "number" || !Number.isInteger(riskScore) || riskScore < 0 || riskScore > 100 ||
    typeof riskLevel !== "string" || !["low", "medium", "high", "critical"].includes(riskLevel) ||
    typeof decision !== "string" || !["ALLOW", "CHALLENGE", "REVIEW", "DENY"].includes(decision) ||
    (decision === "REVIEW" && result.authentication_status !== "manual_review") ||
    (decision === "ALLOW" && result.authentication_status !== "none")
  ) {
    fail(503, "Dịch vụ đánh giá giao dịch trả về kết quả không hợp lệ.");
  }
  const monitorOnly = (offline && decision !== "DENY") ||
    (paymentMethod === "VNPAYQR" && riskLevel !== "critical" && (decision === "CHALLENGE" || decision === "REVIEW"));
  const needsReview = !monitorOnly && decision === "CHALLENGE" && !(paymentMethod === "stripe_card" && researchCardMode(request, env));
  return {
    gnnProbability: probability,
    gnnModelVersion: modelVersion,
    gnnStatus: "complete",
    monitorOnly,
    riskScore,
    riskLevel: riskLevel as "low" | "medium" | "high" | "critical",
    adaptiveDecision: needsReview ? "REVIEW" : decision as "ALLOW" | "CHALLENGE" | "REVIEW" | "DENY",
    authenticationStatus: monitorOnly ? "none" : needsReview ? "manual_review" : decision === "CHALLENGE" ? "research_3ds" : String(result.authentication_status),
    reasons: [...(Array.isArray(risk.reasons) ? risk.reasons.map(String).slice(0, factorLimit) : []), ...(needsReview ? ["challenge_requires_review"] : [])],
    features,
    entities,
    riskFactors,
    gnnFactors: Array.isArray(gnn.factors) ? gnn.factors.slice(0, factorLimit) : [],
    inferenceMs,
    graphNeighbors
  };
}

type AdaptiveRiskAssessment = Awaited<ReturnType<typeof evaluateAdaptiveRisk>>;

function fraudAssessmentStatement(
  env: Env,
  orderIdOrKey: number | string,
  checkoutId: string,
  assessment: AdaptiveRiskAssessment,
  createdAt: string,
  priorQrCheckout?: string
): D1PreparedStatement {
  const authenticationStatus = !assessment.monitorOnly && assessment.adaptiveDecision === "CHALLENGE" ? "required" : "none";
  const reviewStatus = !assessment.monitorOnly && assessment.adaptiveDecision === "REVIEW" ? "pending" : "not_required";
  return env.DB.prepare(`INSERT OR REPLACE INTO fraud_assessments (
      order_id, checkout_id, gnn_probability, gnn_model_version, gnn_status,
      risk_score, risk_level, adaptive_decision, authentication_status, reasons_json, created_at,
      features_json, entities_json, risk_factors_json, gnn_factors_json, inference_ms, graph_neighbors,
      authentication_method, review_status, enforcement_action
    ) SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM orders
      WHERE ${typeof orderIdOrKey === "number" ? "id" : "checkout_key"} = ?
      ${priorQrCheckout ? `AND payment_status='unpaid' AND status='pending' AND EXISTS (
        SELECT 1 FROM fraud_assessments f WHERE f.order_id=orders.id AND f.checkout_id=?
        AND f.review_status NOT IN ('pending','rejected') AND f.adaptive_decision <> 'DENY'
        AND f.risk_level <> 'critical' AND f.gnn_status='complete')` : ""}`)
    .bind(
      checkoutId,
      assessment.gnnProbability,
      assessment.gnnModelVersion,
      assessment.gnnStatus,
      assessment.riskScore,
      assessment.riskLevel,
      assessment.adaptiveDecision,
      authenticationStatus,
      JSON.stringify(assessment.reasons),
      createdAt,
      JSON.stringify(assessment.features),
      JSON.stringify(assessment.entities),
      JSON.stringify(assessment.riskFactors),
      JSON.stringify(assessment.gnnFactors),
      assessment.inferenceMs,
      assessment.graphNeighbors,
      assessment.authenticationStatus,
      reviewStatus,
      assessment.monitorOnly ? "monitor_only" : null,
      orderIdOrKey,
      ...(priorQrCheckout ? [priorQrCheckout] : [])
    );
}

const adminRiskSource = `SELECT assessment.*, orders.status AS order_status, orders.payment_status,
  orders.payment_method, orders.payment_provider, orders.total_amount, orders.created_at AS order_created_at,
  users.full_name AS customer_name, users.email AS customer_email
FROM fraud_assessments AS assessment
JOIN orders ON orders.id = assessment.order_id
JOIN users ON users.id = orders.user_id`;

const pendingBasketQuery = `SELECT o.id FROM orders o
    JOIN fraud_assessments f ON f.order_id = o.id
    WHERE o.user_id = ? AND o.status = 'pending' AND o.payment_status = 'unpaid'
      AND (f.review_status IN ('pending','rejected') OR f.adaptive_decision = 'DENY'
        OR (o.payment_method = 'cod' AND f.enforcement_action = 'monitor_only')
        OR (f.adaptive_decision = 'CHALLENGE' AND f.authentication_status <> 'verified')
        OR o.payment_method = 'bank_transfer' OR o.payment_provider = 'vnpay_sandbox' OR o.checkout_fingerprint LIKE 'stripe_card:%')
      AND NOT EXISTS (SELECT 1 FROM stripe_card_orders s WHERE s.order_id=o.id AND s.research_completed_at IS NOT NULL)
      AND (SELECT COUNT(*) FROM order_items WHERE order_id = o.id) = ?
      AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id
        AND NOT EXISTS (SELECT 1 FROM json_each(?) item
          WHERE json_extract(item.value, '$.product_id') = i.product_id
            AND json_extract(item.value, '$.quantity') = i.quantity))
    ORDER BY o.id DESC LIMIT 1`;

function normalizeBasket(items: unknown) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
    fail(422, "Đơn hàng phải có từ 1 đến 50 dòng sản phẩm.");
  }

  const quantities = new Map<number, number>();
  for (const rawItem of items) {
    if (!isRecord(rawItem)) fail(422, "Dòng sản phẩm không hợp lệ.");
    const productId = integer(rawItem.product_id, 1, Number.MAX_SAFE_INTEGER, "product_id");
    const quantity = integer(rawItem.quantity, 1, 100, "quantity");
    const nextQuantity = (quantities.get(productId) || 0) + quantity;
    if (nextQuantity > 100) fail(400, "Số lượng mỗi sản phẩm không được vượt quá 100.");
    quantities.set(productId, nextQuantity);
  }

  return [...quantities.entries()]
    .sort(([left], [right]) => left - right)
    .map(([product_id, quantity]) => ({ product_id, quantity }));
}

function checkoutPostalRule(country:string) {
    const rules: Record<string, {required:boolean; pattern:RegExp}> = {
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

function checkoutStateRequired(country:string) {
    return ["AU", "CA", "CN", "ID", "IN", "JP", "KR", "MY", "TH", "US", "VN"].includes(country);
}

function parseShippingDetails(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(422,"Địa chỉ giao hàng không hợp lệ.");
  const data = value as Record<string, unknown>;
  const country = requiredString(data,"country",2,2,"Quốc gia");
  const rule = checkoutPostalRule(country);
  if (!rule) fail(422,"Quốc gia không được hỗ trợ.");
  const email = requiredString(data,"email",3,254,"Email");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(422,"Email không hợp lệ.");
  const text = (key:string, min:number, max:number) => requiredString({...data,[key]:data[key] ?? ""},key,min,max,key);
  const postalCode = text("postalCode",rule.required ? 1 : 0,20);
  if (postalCode && !rule.pattern.test(postalCode)) fail(422,"Mã bưu chính không hợp lệ.");
  const details = {email,country,postalCode,line1:text("line1",5,300),line2:text("line2",0,300),
    city:text("city",1,100),state:text("state",checkoutStateRequired(country) ? 1 : 0,100)};
  if (country !== "VN") return details;
  const province = vnProvinces.find(p => p.code === data.provinceCode && p.name === details.state);
  if (!province) fail(422, "Vui lòng chọn tỉnh/thành phố hợp lệ.");
  const ward = wardsByProvince[province.code].find(w => w.code === data.wardCode && w.name === details.city);
  if (!ward) fail(422, "Phường/xã/đặc khu không thuộc tỉnh/thành phố đã chọn.");
  return {...details, provinceCode:province.code, wardCode:ward.code};
}

async function createOrder(
  request: Request,
  env: Env,
  user: UserRow,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const recipientName = requiredString(body, "recipient_name", 2, 150, "Tên người nhận");
  const recipientPhone = requiredString(body, "recipient_phone", 9, 20, "Số điện thoại");
  const details = body.shipping_details === undefined ? null : parseShippingDetails(body.shipping_details);
  if (details?.country === "VN") {
    if (!/^(?:0|\+84)[0-9]{9}$/.test(recipientPhone)) fail(422, "Số điện thoại Việt Nam không hợp lệ.");
  }
  const shippingAddress = details
    ? [details.line1,details.line2,details.city,details.state,details.postalCode,details.country].filter(Boolean).join(", ")
    : requiredString(body, "shipping_address", 5, 1000, "Địa chỉ nhận hàng");
  if (body.demo_checkout !== undefined && typeof body.demo_checkout !== "boolean") {
    fail(422, "Cấu hình checkout demo không hợp lệ.");
  }
  const demoCheckout = body.demo_checkout === true;
  if (demoCheckout && env.DEMO_CHECKOUT_MODE !== "true") {
    fail(403, "Checkout demo hiện không được bật.");
  }
  if (!demoCheckout && ["shipping_method", "demo_card_case"].some(key => body[key] !== undefined)) {
    fail(403, "Phương thức giao hàng và thanh toán demo chỉ dùng trong môi trường demo.");
  }
  const forbiddenCardFields = new Set([
    "pan",
    "cardpan",
    "cardnumber",
    "primaryaccountnumber",
    "cardcvv",
    "cvv",
    "cvc",
    "securitycode",
    "expiry",
    "expirydate",
    "cardexpiry",
    "expirymonth",
    "expiryyear",
    "expiration",
    "expirationdate",
    "cardholder",
    "cardholdername"
  ]);
  if (Object.keys(body).some(key =>
    forbiddenCardFields.has(key.toLowerCase().replace(/[^a-z]/g, ""))
  )) {
    fail(422, "Không gửi thông tin số thẻ, ngày hết hạn hoặc CVV tới máy chủ.");
  }

  let shippingMethod: keyof typeof demoShippingMethods | null = null;
  let shippingFee = 0;
  if (demoCheckout) {
    const requestedShippingMethod = body.shipping_method ?? "standard";
    if (
      typeof requestedShippingMethod !== "string" ||
      !Object.prototype.hasOwnProperty.call(demoShippingMethods, requestedShippingMethod)
    ) {
      fail(422, "Phương thức giao hàng không hợp lệ.");
    }
    shippingMethod = requestedShippingMethod as keyof typeof demoShippingMethods;
    shippingFee = demoShippingMethods[shippingMethod].fee;
  }

  const requestedPaymentMethod = body.payment_method ?? "cod";
  if (typeof requestedPaymentMethod !== "string") {
    fail(422, "Phương thức thanh toán không hợp lệ.");
  }
  const channel = vnpayChannels.find(code => requestedPaymentMethod === code);
  const vnpayPayment = requestedPaymentMethod === "vnpay" || Boolean(channel);
  const cardPayment = requestedPaymentMethod === "stripe_card";
  const billingAddress = cardPayment
    ? body.billing_same_as_shipping === true || (body.billing_same_as_shipping === undefined && body.billing_address === undefined)
      ? shippingAddress
      : requiredString(body, "billing_address", 5, 1000, "Địa chỉ thanh toán")
    : null;
  if (cardPayment && !cardEnabled(env) && !researchCardMode(request,env)) fail(503, "Thanh toán thẻ hiện chưa khả dụng.");
  const simulatedPayment = requestedPaymentMethod === "simulation";
  if (requestedPaymentMethod === "credit_card_demo") {
    fail(422, "Phương thức thanh toán này không còn được hỗ trợ.");
  }
  if (simulatedPayment) {
    fail(422, "Thanh toán mô phỏng không còn được hỗ trợ.");
  }
  if (vnpayPayment && !getVnpayCredentials(env)) {
    fail(503, "Thanh toán VNPAY Sandbox chưa được cấu hình.");
  }
  if (!cardPayment && !vnpayPayment && !paymentMethods.includes(requestedPaymentMethod as typeof paymentMethods[number])) {
    fail(422, "Phương thức thanh toán không hợp lệ.");
  }
  const paymentMethod = vnpayPayment || cardPayment ? "bank_transfer" : requestedPaymentMethod;
  const paymentProvider = vnpayPayment ? "vnpay_sandbox" : null;
  const demoPaymentBrand: "visa" | "mastercard" | null = null;
  const demoPaymentResult: "DEMO_SUCCESS" | "DEMO_FAILED" | null = null;
  if (body.demo_card_case !== undefined) {
    fail(422, "Không hỗ trợ dữ liệu thẻ thử nghiệm.");
  }
  const note = optionalString(body, "note", 1000, "Ghi chú");
  const normalizedItems = normalizeBasket(body.items);
  const fingerprint = await (async () => {
    const fingerprintData: Record<string, unknown> = {
      user_id: user.id,
      recipient_name: recipientName,
      recipient_phone: recipientPhone,
      shipping_address: shippingAddress,
      payment_method: requestedPaymentMethod,
      note,
      items: normalizedItems
    };
    if (details) fingerprintData.shipping_details = details;
    if (cardPayment) fingerprintData.billing_address = billingAddress;
    if (demoCheckout) {
      Object.assign(fingerprintData, {
        demo_checkout: true,
        shipping_method: shippingMethod,
        shipping_fee: shippingFee,
        demo_payment_brand: demoPaymentBrand,
        demo_payment_result: demoPaymentResult
      });
    }
    const canonical = JSON.stringify(fingerprintData);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
    const digest = [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    // Bind the hosted channel to the immutable order fingerprint. Older orders have a plain digest.
    if (cardPayment) return "stripe_card:" + digest;
    return channel ? `${channel}:${digest}` : digest;
  })();

  const suppliedKey = request.headers.get("Idempotency-Key") || "";
  if (!/^[\w.:-]{8,128}$/.test(suppliedKey)) fail(400, "Idempotency-Key không hợp lệ.");
  const checkoutKey = `${user.id}:${suppliedKey}`;
  const previousQuery = demoCheckout
    ? `SELECT id, total_amount, payment_method, payment_provider, payment_status, status, checkout_fingerprint,
        demo_checkout, shipping_method, shipping_fee, demo_payment_brand, demo_payment_result,
        virtual_tracking_code, tracking_status, place_order_at, preparing_at, shipped_at, delivered_at
      FROM orders WHERE checkout_key = ?`
    : `SELECT id, total_amount, payment_method, payment_provider, payment_status, status, checkout_fingerprint
      FROM orders WHERE checkout_key = ?`;
  const findPrevious = () => env.DB.prepare(previousQuery)
    .bind(checkoutKey).first<OrderRow & { checkout_fingerprint: string | null }>();
  const replayPrevious = (previous: OrderRow & { checkout_fingerprint: string | null }) => {
    if (previous.checkout_fingerprint !== fingerprint) {
      fail(409, "Idempotency-Key đã được dùng cho nội dung đơn hàng khác.");
    }
    return {
      message: "Đơn hàng đã được tạo trước đó",
      order_id: previous.id,
      total_amount: previous.total_amount,
      payment_method: isStripeOrder(previous) ? "stripe_card" : previous.demo_payment_result === "DEMO_SUCCESS" || previous.demo_payment_brand
        ? "simulation"
        : previous.payment_provider === "vnpay_sandbox"
          ? "vnpay"
          : previous.payment_method,
      payment_status: previous.payment_status,
      status: previous.status,
      demo_checkout: Boolean(previous.demo_checkout),
      shipping_method: previous.shipping_method ?? null,
      shipping_fee: previous.shipping_fee ?? 0,
      demo_payment_brand: previous.demo_payment_brand ?? null,
      demo_payment_result: previous.demo_payment_result ?? null,
      virtual_tracking_code: previous.virtual_tracking_code ?? null,
      tracking_status: previous.tracking_status ?? null,
      tracking_timestamps: previous.demo_checkout ? trackingTimestamps(previous) : null
    };
  };
  const previous = await findPrevious();
  if (previous) {
    return replayPrevious(previous);
  }

  // A new attempt key or payment channel must not replace an unresolved assessment for this basket.
  const basketParams = [user.id, normalizedItems.length, JSON.stringify(normalizedItems)];
  const findPendingBasket = () => env.DB.prepare(pendingBasketQuery).bind(...basketParams).first<{id: number}>();
  const existing = await findPendingBasket();
  if (existing) return { resume_required: true, order_id: existing.id };

  const placeholders = normalizedItems.map(() => "?").join(",");
  const productResult = await env.DB.prepare(
    `SELECT * FROM products WHERE id IN (${placeholders})`
  ).bind(...normalizedItems.map(item => item.product_id)).all<ProductRow>();
  const productMap = new Map(productResult.results.map(product => [product.id, product]));
  if (productMap.size !== normalizedItems.length) {
    fail(404, "Không tìm thấy một hoặc nhiều sản phẩm đang kinh doanh.");
  }

  let totalAmount = 0;
  const reservedItems = normalizedItems.map(item => {
    const product = productMap.get(item.product_id);
    if (!product || !product.is_active) {
      fail(404, `Không tìm thấy sản phẩm đang kinh doanh ID ${item.product_id}.`);
    }
    if (product.stock < item.quantity) fail(409, `Sản phẩm '${product.name}' không đủ tồn kho.`);
    const unitPrice = product.sale_price !== null &&
      product.sale_price > 0 &&
      product.sale_price < product.price
      ? product.sale_price
      : product.price;
    const subtotal = unitPrice * item.quantity;
    if (!Number.isSafeInteger(subtotal)) fail(422, "Tổng tiền vượt giới hạn hỗ trợ.");
    totalAmount += subtotal;
    return {
      ...item,
      expected_price: product.price,
      expected_sale_price: product.sale_price,
      product_name: product.name,
      unit_price: unitPrice,
      subtotal
    };
  });
  if (!Number.isSafeInteger(totalAmount)) fail(422, "Tổng tiền vượt giới hạn hỗ trợ.");
  totalAmount += shippingFee;
  if (!Number.isSafeInteger(totalAmount)) fail(422, "Tổng tiền vượt giới hạn hỗ trợ.");

  const checkoutId = await hmacHex(`checkout:${checkoutKey}`, env.SECRET_KEY);
  const offlinePayment = isOfflinePayment(requestedPaymentMethod);
  // Keep denials binding across retries with the same checkout key.
  async function rejectDeniedRetry() {
    if (offlinePayment && await env.DB.prepare("SELECT 1 FROM fraud_denials WHERE checkout_id=?").bind(checkoutId).first()) {
      fail(403, "Giao dịch không thể tiếp tục theo chính sách bảo mật.");
    }
  }
  await rejectDeniedRetry();
  // Evaluation errors propagate as 503 before any stock reservation or order write.
  const fraudAssessment = await evaluateAdaptiveRisk(
    request, env, user, totalAmount, shippingAddress, recipientPhone, requestedPaymentMethod,
    checkoutId, normalizedItems.map(item => item.product_id)
  );
  const blockCritical = channel === "VNPAYQR";
  if (fraudAssessment.adaptiveDecision === "DENY" || (blockCritical && fraudAssessment.riskLevel === "critical")) {
    await env.DB.prepare(`INSERT OR REPLACE INTO fraud_denials (
        checkout_id, user_id, gnn_probability, gnn_model_version, gnn_status,
        risk_score, risk_level, adaptive_decision, reasons_json, features_json, entities_json,
        risk_factors_json, gnn_factors_json, inference_ms, graph_neighbors, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'DENY', ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(
        checkoutId,
        user.id,
        fraudAssessment.gnnProbability,
        fraudAssessment.gnnModelVersion,
        fraudAssessment.gnnStatus,
        fraudAssessment.riskScore,
        fraudAssessment.riskLevel,
        JSON.stringify(blockCritical ? [...fraudAssessment.reasons, "original_decision:" + fraudAssessment.adaptiveDecision] : fraudAssessment.reasons),
        JSON.stringify(fraudAssessment.features),
        JSON.stringify(fraudAssessment.entities),
        JSON.stringify(fraudAssessment.riskFactors),
        JSON.stringify(fraudAssessment.gnnFactors),
        fraudAssessment.inferenceMs,
        fraudAssessment.graphNeighbors,
        new Date().toISOString()
      ).run();
    fail(403, "Giao dịch không thể tiếp tục theo chính sách bảo mật.");
  }

  const reservationJson = JSON.stringify(reservedItems.map(item => ({
    product_id: item.product_id,
    quantity: item.quantity,
    price: item.expected_price,
    sale_price: item.expected_sale_price
  })));
  const now = new Date().toISOString();
  const trackingCode = demoCheckout
    ? `HDZ-${crypto.randomUUID().replace(/-/g, "").toUpperCase()}`
    : null;
  const orderInsert = demoCheckout
    ? env.DB.prepare(`INSERT INTO orders (
        user_id, recipient_name, recipient_phone, shipping_address, shipping_details, billing_address, total_amount,
        payment_method, payment_status, status, note, created_at, checkout_key, checkout_fingerprint,
        demo_checkout, shipping_method, shipping_fee, demo_payment_brand, demo_payment_result,
        virtual_tracking_code, tracking_status, place_order_at, preparing_at, shipped_at, delivered_at,
        payment_provider
      )
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PLACE_ORDER', ?, NULL, NULL, NULL, ?
      WHERE changes() = ? OR EXISTS (SELECT 1 FROM orders WHERE checkout_key = ?)`)
      .bind(
        user.id,
        recipientName,
        recipientPhone,
        shippingAddress,
        details ? JSON.stringify(details) : null,
        billingAddress,
        totalAmount,
        paymentMethod,
        note,
        now,
        checkoutKey,
        fingerprint,
        1,
        shippingMethod,
        shippingFee,
        demoPaymentBrand,
        demoPaymentResult,
        trackingCode,
        now,
        paymentProvider,
        normalizedItems.length,
        checkoutKey
      )
    : env.DB.prepare(`INSERT INTO orders (
        user_id, recipient_name, recipient_phone, shipping_address, shipping_details, billing_address, total_amount,
        payment_method, payment_status, status, note, created_at, checkout_key, checkout_fingerprint,
        payment_provider
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', 'pending', ?, ?, ?, ?, ?
      WHERE changes() = ? OR EXISTS (SELECT 1 FROM orders WHERE checkout_key = ?)`)
      .bind(
        user.id,
        recipientName,
        recipientPhone,
        shippingAddress,
        details ? JSON.stringify(details) : null,
        billingAddress,
        totalAmount,
        paymentMethod,
        note,
        now,
        checkoutKey,
        fingerprint,
        paymentProvider,
        normalizedItems.length,
        checkoutKey
      );
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(`UPDATE products
      SET stock = products.stock - CAST(json_extract(requested.value, '$.quantity') AS INTEGER)
      FROM json_each(?) AS requested
      WHERE products.id = CAST(json_extract(requested.value, '$.product_id') AS INTEGER)
        AND products.is_active = 1
        AND products.price = CAST(json_extract(requested.value, '$.price') AS INTEGER)
        AND (
          (products.sale_price IS NULL AND json_type(requested.value, '$.sale_price') = 'null')
          OR products.sale_price = CAST(json_extract(requested.value, '$.sale_price') AS INTEGER)
        )
        AND products.stock >= CAST(json_extract(requested.value, '$.quantity') AS INTEGER)
        AND (
          SELECT COUNT(*)
          FROM json_each(?) AS check_item
          JOIN products p ON p.id = CAST(json_extract(check_item.value, '$.product_id') AS INTEGER)
          WHERE p.is_active = 1
            AND p.price = CAST(json_extract(check_item.value, '$.price') AS INTEGER)
            AND (
              (p.sale_price IS NULL AND json_type(check_item.value, '$.sale_price') = 'null')
              OR p.sale_price = CAST(json_extract(check_item.value, '$.sale_price') AS INTEGER)
            )
            AND p.stock >= CAST(json_extract(check_item.value, '$.quantity') AS INTEGER)
        ) = (SELECT COUNT(*) FROM json_each(?))
        AND NOT EXISTS (${pendingBasketQuery})
        AND NOT EXISTS (SELECT 1 FROM fraud_denials WHERE checkout_id=?)`)
      .bind(reservationJson, reservationJson, reservationJson, ...basketParams,
        offlinePayment ? checkoutId : null),
    orderInsert,
    initialStatusHistoryInsert(env, checkoutKey, user, now)
  ];
  for (const item of reservedItems) {
    statements.push(env.DB.prepare(`INSERT INTO order_items (
        order_id, product_id, product_name, unit_price, quantity, subtotal, stock_deducted
      )
      SELECT id, ?, ?, ?, ?, ?, 1 FROM orders WHERE checkout_key = ?`)
      .bind(item.product_id, item.product_name, item.unit_price, item.quantity, item.subtotal, checkoutKey));
  }

  if (cardPayment && researchCardMode(request,env)) {
    statements.push(env.DB.prepare(`INSERT INTO stripe_card_orders(order_id,started_at,research_only)
      SELECT id,?,1 FROM orders WHERE checkout_key=?`).bind(now,checkoutKey));
  }

  statements.push(fraudAssessmentStatement(env, checkoutKey, checkoutId, fraudAssessment, now));

  let results: D1Result[];
  try {
    results = await env.DB.batch(statements);
  } catch (error) {
    if (!/UNIQUE constraint failed: orders\.checkout_key/i.test(String(error))) {
      throw error;
    }
    const raced = await findPrevious();
    if (!raced) throw error;
    return replayPrevious(raced);
  }
  if (Number(results[0].meta.changes) !== normalizedItems.length) {
    await rejectDeniedRetry();
    const pending = await findPendingBasket();
    if (pending) return { resume_required: true, order_id: pending.id };
    fail(409, "Tồn kho hoặc giá sản phẩm vừa thay đổi. Vui lòng kiểm tra giỏ hàng và thử lại.");
  }
  const created = await env.DB.prepare("SELECT id FROM orders WHERE checkout_key = ?")
    .bind(checkoutKey).first<{ id: number }>();
  if (!created) fail(500, "Không thể xác nhận đơn hàng vừa tạo.");
  const authenticationStatus = !fraudAssessment.monitorOnly && fraudAssessment.adaptiveDecision === "CHALLENGE" ? "required" : "none";
  const reviewStatus = !fraudAssessment.monitorOnly && fraudAssessment.adaptiveDecision === "REVIEW" ? "pending" : "not_required";
  return {
    message: "Tạo đơn hàng thành công",
    order_id: created.id,
    total_amount: totalAmount,
    payment_method: cardPayment ? "stripe_card" : vnpayPayment ? "vnpay" : paymentMethod,
    payment_provider: paymentProvider,
    payment_status: "unpaid",
    status: "pending",
    checkout_authentication_status: authenticationStatus,
    checkout_authentication_method: fraudAssessment.authenticationStatus,
    checkout_review_status: reviewStatus,
    demo_checkout: demoCheckout,
    shipping_method: shippingMethod,
    shipping_fee: shippingFee,
    demo_payment_brand: demoPaymentBrand,
    demo_payment_result: demoPaymentResult,
    virtual_tracking_code: trackingCode,
    tracking_status: demoCheckout ? "PLACE_ORDER" : null,
    tracking_timestamps: demoCheckout
      ? { PLACE_ORDER: now, PREPARING: null, SHIPPED: null, DELIVERED: null }
      : null
  };
}

function getVnpayCredentials(env: Env): { tmnCode: string; hashSecret: string } | null {
  if (env.VNPAY_ENABLED !== "true") return null;
  const tmnCode = env.VNPAY_TMN_CODE?.trim() || "";
  const hashSecret = env.VNPAY_HASH_SECRET?.trim() || "";
  const ipnUrl = env.VNPAY_IPN_URL?.trim() || "";
  let validIpnUrl = false;
  try {
    const parsed = new URL(ipnUrl);
    validIpnUrl = parsed.protocol === "https:" &&
      parsed.pathname === "/api/payments/vnpay/ipn" &&
      !["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  } catch {
    validIpnUrl = false;
  }
  return /^[a-z\d]{8}$/i.test(tmnCode) && hashSecret && validIpnUrl
    ? { tmnCode, hashSecret }
    : null;
}

function hanoiDate(value: Date): string {
  return new Date(value.getTime() + 7 * 60 * 60 * 1000)
    .toISOString()
    .replace(/[-:T.Z]/g, "")
    .slice(0, 14);
}

function vnpayIpnResponse(code: string, message: string): Response {
  return json({ RspCode: code, Message: message });
}

async function syncCardIntent(env: Env, order: OrderRow, intent: CardIntent) {
  if (intent.metadata.order_id !== String(order.id) || (intent.metadata.store_customer_id !== undefined && intent.metadata.store_customer_id !== String(order.user_id)) || intent.currency !== "vnd" || intent.amount !== order.total_amount) {
    fail(409, "Thông tin thanh toán thẻ không khớp với đơn hàng.");
  }
  const error = intent.last_payment_error;
  const authenticationFailed = error?.code === "payment_intent_authentication_failure" ||
    error?.decline_code === "authentication_not_handled";
  if (error?.payment_method?.id && intent.status === "requires_payment_method") {
    await env.DB.prepare("INSERT OR IGNORE INTO stripe_card_failures VALUES (?, ?, ?)")
      .bind(order.id, error.payment_method.id, Number(authenticationFailed)).run();
  }
  if (intent.status === "succeeded") {
    if (intent.amount_received !== order.total_amount) fail(409, "Số tiền đã thu không khớp.");
    await env.DB.prepare("UPDATE orders SET payment_status='paid' WHERE id=? AND payment_status='unpaid' AND status <> 'cancelled'")
      .bind(order.id).run();
  }
  return { status: intent.status, authentication_failed: authenticationFailed, failed: Boolean(error),
    ...(intent.status === "requires_action" ? {client_secret: intent.client_secret} : {}) };
}

function researchCardMode(request: Request, env: Env) {
  if (env.RESEARCH_CARD_3DS !== "true") return false;
  const api = new URL(request.url);
  const origin = request.headers.get("Origin") || api.origin;
  if (!env.CORS_ORIGINS.split(",").map(x => x.trim()).includes(origin)) return false;
  const secure = (url: URL) => url.protocol === "https:" ||
    (url.protocol === "http:" && ["127.0.0.1","localhost"].includes(url.hostname));
  return secure(api) && secure(new URL(origin));
}

async function researchAuthentication(request: Request, env: Env, order: OrderRow, action: string, body: Record<string,unknown>) {
  const id = order.id;
  const session = await hmacHex("research-session:" + request.headers.get("Authorization"),env.SECRET_KEY);
  const pending = (attempt: string) => json({status:"research_pending",attempt_id:attempt,order_id:id,amount:order.total_amount});
  const now = Date.now();
  // A saved Stripe method is reusable. Bind each explicit selection to one short-lived,
  // single-use reference, still protected by card_research_single_method.
  const selectionMac = (nonce:string) => hmacHex(
    JSON.stringify(["local-card-selection",id,session,body.saved_card_id,nonce]),env.SECRET_KEY);
  const finish = `UPDATE stripe_card_orders SET research_completed_at=? WHERE order_id=? AND research_only=1
    AND intent_id IS NULL AND research_completed_at IS NULL
    AND EXISTS (SELECT 1 FROM orders WHERE id=? AND status='pending' AND payment_status='unpaid')`;
  if (action === "prepare") {
    const active = await env.DB.prepare("SELECT attempt_id FROM card_research_attempts WHERE order_id=? AND session_digest=? AND outcome='pending' AND started_at>?")
      .bind(id,session,now-300000).first<{attempt_id:string}>();
    if (active) return pending(active.attempt_id);
    if (body.saved_card_id !== undefined && sandboxWalletEnabled(request,env)) {
      if (typeof body.saved_card_id !== "string" || !/^[a-f0-9-]{36}$/.test(body.saved_card_id))
        fail(422,"Lựa chọn thẻ không hợp lệ.");
      const nonce = now+"."+crypto.randomUUID();
      return json({status:"research_card_required", selection:nonce+"."+await selectionMac(nonce)});
    }
    return json({status:"research_card_required"});
  }
  if (action === "research-start") {
    let pm: string;
    if (body.saved_card_id !== undefined) {
      if (!sandboxWalletEnabled(request,env) || body.payment_method_id !== undefined) fail(422,"Lựa chọn thẻ không hợp lệ.");
      const ticket = typeof body.selection === "string" && /^(\d{13}\.[a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(body.selection);
      if (!ticket || Number(ticket[1].slice(0,13)) <= now-300000 || ticket[2] !== await selectionMac(ticket[1]))
        fail(409,"Phiên chọn thẻ đã hết hạn hoặc không hợp lệ. Vui lòng chọn lại thẻ.");
      const method = await savedMethod(env,order.user_id,body.saved_card_id);
      pm = "saved:"+method+":"+ticket[1];
    } else {
      const input = body.payment_method_id;
      if (typeof input !== "string" || !/^pm_[A-Za-z0-9]+$/.test(input) || !env.STRIPE_SECRET_KEY?.startsWith("sk_test_"))
        fail(422,"Vui lòng nhập lại thẻ thử nghiệm.");
      const provider = await fetch("https://api.stripe.com/v1/payment_methods/" + input, {
        headers:{Authorization:"Bearer " + env.STRIPE_SECRET_KEY}, signal:AbortSignal.timeout(12000)
      });
      if (!provider.ok) fail(422,"Không thể xác minh thẻ thử nghiệm.");
      const method = await provider.json() as {id:string; type:string; livemode:boolean; created:number; customer?:string|null};
      if (method.id !== input || method.type !== "card" || method.livemode !== false || !(method.created*1000 > now-300000) ||
          (sandboxWalletEnabled(request,env) && method.customer))
        fail(422,"Vui lòng nhập lại thẻ thử nghiệm.");
      pm = input;
    }
    const attempt = crypto.randomUUID();
    const rows = await env.DB.batch([
      env.DB.prepare("UPDATE card_research_attempts SET outcome='expired' WHERE order_id=? AND outcome='pending' AND started_at<=?").bind(id,now-300000),
      env.DB.prepare(`INSERT OR IGNORE INTO card_research_attempts(attempt_id,order_id,outcome,started_at,session_digest,method_digest)
        SELECT ?,?,'pending',?,?,? WHERE (SELECT COUNT(*) FROM card_research_attempts WHERE order_id=? AND started_at>?)<5
        AND EXISTS (SELECT 1 FROM orders o JOIN stripe_card_orders s ON s.order_id=o.id WHERE o.id=? AND o.status='pending' AND s.research_completed_at IS NULL)`).bind(attempt,id,now,session,await hmacHex(pm,env.SECRET_KEY),id,now-900000,id)
    ]);
    if (!rows[1].meta.changes) fail(409,"Đã có phiên đang mở hoặc đã đạt giới hạn 5 lần trong 15 phút. Phiên mở hết hạn sau 5 phút.");
    return pending(attempt);
  }
  if (action !== "research" || typeof body.attempt_id !== "string") fail(409,"Phiên thanh toán nghiên cứu không hợp lệ.");
  const outcome = body.code === null ? "cancelled" : body.code === "00000" ? "verified" : "failed";
  const consume = env.DB.prepare(`UPDATE card_research_attempts SET outcome=? WHERE attempt_id=? AND order_id=? AND session_digest=?
    AND outcome='pending' AND started_at>? AND EXISTS (
      SELECT 1 FROM orders o JOIN fraud_assessments f ON f.order_id=o.id
      JOIN stripe_card_orders s ON s.order_id=o.id
      WHERE o.id=? AND o.status='pending' AND o.payment_status='unpaid'
        AND s.research_only=1 AND s.intent_id IS NULL AND s.research_completed_at IS NULL
        AND f.review_status NOT IN ('pending','rejected') AND (
          f.adaptive_decision='ALLOW' OR (f.adaptive_decision='REVIEW' AND f.review_status='approved')
          OR (f.adaptive_decision='CHALLENGE' AND (f.authentication_method='research_3ds' OR f.authentication_status='verified'))
        ))`).bind(outcome,body.attempt_id,id,session,now-300000,id);
  const results = await env.DB.batch(outcome === "verified" ? [consume,env.DB.prepare(finish+" AND changes()=1").bind(now,id,id),
    env.DB.prepare("UPDATE fraud_assessments SET authentication_status='verified' WHERE order_id=? AND authentication_method='research_3ds' AND changes()=1").bind(id)] : [consume]);
  if (!results[0].meta.changes || (results[1] && !results[1].meta.changes)) fail(409,"Phiên xác thực đã kết thúc hoặc hết hạn.");
  return json({status:outcome === "verified" ? "research_completed" : "research_"+outcome});
}

async function cardCheckout(request: Request, env: Env, action: string) {
  const user = await authenticate(request, env);
  await checkRateLimit(request, env, "stripe:card", String(user.id), [60, 20], "Vui lòng thử lại sau.");

  const body = await readJson(request, 1024);
  const accepted = action === "research" ? ["order_id","attempt_id","code"] : ["order_id","payment_method_id"];
  if (sandboxWalletEnabled(request,env)) {
    if (action==="prepare") accepted.push("saved_card_id");
    if (action==="research-start") accepted.push("saved_card_id","selection");
  }
  if (Object.keys(body).some(k => !accepted.includes(k))) fail(422, "Dữ liệu thanh toán không hợp lệ.");
  const id = integer(body.order_id, 1, Number.MAX_SAFE_INTEGER, "order_id");
  const order = await env.DB.prepare("SELECT * FROM orders WHERE id=? AND user_id=?").bind(id, user.id).first<OrderRow>();
  if (!order || !isStripeOrder(order)) fail(404, "Không tìm thấy đơn thanh toán thẻ.");
  if (order.payment_status === "paid") return json({status: "succeeded"});
  if (order.status !== "pending") fail(409, "Đơn hàng không thể thanh toán.");
  const assessment = await env.DB.prepare("SELECT checkout_id FROM fraud_assessments WHERE order_id=?").bind(id).first<{checkout_id: string}>();
  if (!assessment) fail(409, "Đơn hàng đang chờ đánh giá.");
  const gate = await checkoutGate(env,id);
  let row = await env.DB.prepare("SELECT intent_id, started_at, research_only, research_completed_at FROM stripe_card_orders WHERE order_id=?").bind(id).first<{intent_id: string|null; started_at: string; research_only:number;research_completed_at:number|null}>();
  if (!(row?.research_only && gate.gate === "challenge" && gate.authenticationMethod === "research_3ds")) requireCheckoutReady(gate.gate);
  if (!row && action !== "prepare") fail(409, "Hãy mở lại phiên thanh toán thẻ.");
  if (!row) {
    await env.DB.prepare("INSERT OR IGNORE INTO stripe_card_orders(order_id,intent_id,started_at,research_only) SELECT id,NULL,?,? FROM orders WHERE id=? AND status='pending' AND payment_status='unpaid'")
      .bind(new Date().toISOString(), 0, id).run();
    row = await env.DB.prepare("SELECT intent_id, started_at, research_only, research_completed_at FROM stripe_card_orders WHERE order_id=?").bind(id).first<{intent_id:string|null;started_at:string; research_only:number;research_completed_at:number|null}>();
  }
  if (!row) fail(409, "Phiên thanh toán chưa sẵn sàng.");
  if (row.research_only) {
    if (!researchCardMode(request,env)) fail(409,"Chế độ nghiên cứu đã tắt.");
    if (row.research_completed_at !== null) {
      if (action === "prepare" || action === "status") return json({status:"research_completed"});
      fail(409,"Phiên thanh toán đã hoàn tất.");
    }
    return researchAuthentication(request,env,order,action,body);
  }
  if (!cardEnabled(env)) fail(503,"Stripe Sandbox chưa được cấu hình.");
  if (action.startsWith("research")) fail(409,"Đơn này sử dụng Stripe.");
  if (!row.intent_id && Date.now() - Date.parse(row.started_at) >= 23 * 3600000) fail(409, "Phiên thẻ cần được đối soát.");
  const createKey = "fg-card-" + await hmacHex(id + ":" + row.started_at, env.SECRET_KEY);
  let intent = row.intent_id ? await stripeIntent(env, "/" + row.intent_id) : await stripeIntent(env, "", {
    amount: String(order.total_amount), currency: "vnd", "payment_method_types[]": "card", confirmation_method: "manual",
    "metadata[order_id]": String(id), "metadata[store_customer_id]": String(user.id)
  }, createKey);
  if (!row.intent_id) await env.DB.prepare("UPDATE stripe_card_orders SET intent_id=? WHERE order_id=? AND intent_id IS NULL").bind(intent.id,id).run();
  const state = await syncCardIntent(env, order, intent);
  if (action === "prepare" && intent.status === "requires_action") return json({...state, publishable_key: env.STRIPE_PUBLISHABLE_KEY});
  if (action === "status" || !["requires_confirmation", "requires_payment_method"].includes(intent.status)) return json(state);
  const failureCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM stripe_card_failures WHERE order_id=?").bind(id).first<{n:number}>();
  if (failureCount?.n) {
    const attemptId = await hmacHex("stripe-retry:" + id + ":" + failureCount.n, env.SECRET_KEY);
    if (attemptId !== assessment.checkout_id) {
      const items = await env.DB.prepare("SELECT product_id FROM order_items WHERE order_id=?").bind(id).all<{product_id:number}>();
      const risk = await evaluateAdaptiveRisk(request, env, user, order.total_amount, order.shipping_address, order.recipient_phone,
        "stripe_card", attemptId, items.results.map(item => item.product_id));
      await fraudAssessmentStatement(env, id, attemptId, risk, new Date().toISOString()).run();
      requireCheckoutReady((await checkoutGate(env,id)).gate);
    }
  }
  if (action === "prepare") return json({status: intent.status, amount: order.total_amount, publishable_key: env.STRIPE_PUBLISHABLE_KEY});
  const origin = request.headers.get("Origin") || "";
  if (!env.CORS_ORIGINS.split(",").map(x => x.trim()).includes(origin)) fail(403, "Miền thanh toán không hợp lệ.");
  const fields: Record<string,string> = {use_stripe_sdk:"true", return_url: origin + "/?card_return=" + id + "#checkout"};
  if (action === "confirm") {
    if (intent.status !== "requires_payment_method" || typeof body.payment_method_id !== "string" || !/^pm_[A-Za-z0-9]+$/.test(body.payment_method_id)) fail(409, "Phiên nhập thẻ không hợp lệ.");
    const gate = await checkoutGate(env,id);
    requireCheckoutReady(gate.gate);
    if (gate.authenticationStatus === "verified" || gate.reviewStatus === "approved") {
      fields["payment_method_options[card][request_three_d_secure]"] = "challenge";
    }
    fields.payment_method = body.payment_method_id;
  } else if (intent.status !== "requires_confirmation") return json(state);
  const confirmationKey = await hmacHex(intent.id + ":" + action + ":" + (fields.payment_method || failureCount?.n || 0), env.SECRET_KEY);
  intent = await stripeIntent(env, "/" + intent.id + "/confirm", fields, confirmationKey);
  return json(await syncCardIntent(env, order, intent));
}

async function createVnpayPayment(
  request: Request,
  env: Env,
  user: UserRow,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const credentials = getVnpayCredentials(env);
  if (!credentials) fail(503, "VNPAY Sandbox chưa được cấu hình.");
  const orderId = integer(body.order_id, 1, Number.MAX_SAFE_INTEGER, "order_id");
  const suppliedKey = request.headers.get("Idempotency-Key") || "";
  if (!/^[\w.:-]{8,128}$/.test(suppliedKey)) fail(400, "Idempotency-Key không hợp lệ.");
  const origin = request.headers.get("Origin") || "";
  const allowedOrigins = env.CORS_ORIGINS.split(",").map(value => value.trim()).filter(Boolean);
  if (!allowedOrigins.includes(origin)) fail(403, "Miền thanh toán không được phép.");

  const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
    .bind(orderId, user.id).first<OrderRow>();
  if (!order) fail(404, "Không tìm thấy đơn hàng.");
  const channel = orderVnpayChannel(order);

  if (order.payment_provider === "vnpay_sandbox" &&
      !await env.DB.prepare("SELECT 1 FROM fraud_assessments WHERE order_id = ?").bind(order.id).first()) {
    fail(409, "Đơn hàng cần được kiểm tra trước khi thanh toán.");
  }
  requireCheckoutReady((await checkoutGate(env, order.id)).gate);
  if (order.payment_status !== "unpaid" || order.status === "cancelled" ||
      order.payment_provider !== "vnpay_sandbox" ||
      order.payment_method !== "bank_transfer" || order.demo_payment_brand) {
    fail(409, "Đơn hàng không thể thanh toán qua VNPAY Sandbox.");
  }
  if (order.total_amount <= 0 || order.total_amount > Math.floor(999_999_999_999 / 100)) {
    fail(422, "Tổng tiền không được VNPAY Sandbox hỗ trợ.");
  }

  const requestKey = `${user.id}:${suppliedKey}`;
  let transaction = await env.DB.prepare("SELECT * FROM vnpay_transactions WHERE request_key = ?")
    .bind(requestKey).first<VnpayTransactionRow>();
  if (transaction && transaction.order_id !== orderId) {
    fail(409, "Idempotency-Key đã được dùng cho một giao dịch VNPAY khác.");
  }
  if (transaction && transaction.status !== "PENDING") {
    fail(409, "Giao dịch VNPAY này đã được xử lý.");
  }
  const nowIso = new Date().toISOString();
  if (transaction && transaction.expires_at <= nowIso) {
    await env.DB.prepare(`UPDATE vnpay_transactions SET status = 'FAILED',
        payment_state = 'PAYMENT_EXPIRED', failure_category = 'expired', updated_at = ?
      WHERE id = ? AND status = 'PENDING'`)
      .bind(nowIso, transaction.id).run();
    fail(409, "Giao dịch VNPAY đã hết hạn. Hãy tạo một lượt thanh toán mới.");
  }
  if (!transaction) {
    await env.DB.prepare(`UPDATE vnpay_transactions SET status = 'FAILED',
        payment_state = 'PAYMENT_EXPIRED', failure_category = 'expired', updated_at = ?
      WHERE order_id = ? AND status = 'PENDING' AND expires_at <= ?`)
      .bind(nowIso, orderId, nowIso).run();
    const pending = await env.DB.prepare(`SELECT id FROM vnpay_transactions
      WHERE order_id = ? AND status = 'PENDING' AND expires_at > ?`)
      .bind(orderId, nowIso).first<{ id: number }>();
    if (pending) fail(409, "Đơn hàng đã có một giao dịch VNPAY đang chờ.");

    const failedAttempts = await env.DB.prepare(`SELECT COUNT(*) AS total
      FROM vnpay_transactions WHERE order_id = ? AND status = 'FAILED'`)
      .bind(orderId).first<{ total: number }>();
    if (Number(failedAttempts?.total || 0) > 0) {
      const orderItems = await env.DB.prepare(
        "SELECT product_id FROM order_items WHERE order_id = ? ORDER BY id"
      ).bind(orderId).all<{ product_id: number }>();
      const retryCheckoutId = await hmacHex(
        `checkout:vnpay-retry:${order.id}:${failedAttempts?.total}`,
        env.SECRET_KEY
      );
      const savedRetryAssessment = await env.DB.prepare(`SELECT checkout_id, adaptive_decision, enforcement_action,
          authentication_status, review_status
        FROM fraud_assessments WHERE order_id = ?`)
        .bind(orderId).first<{
          checkout_id: string | null;
          enforcement_action: string | null;
          adaptive_decision: string;
          authentication_status: string;
          review_status: string;
        }>();
      const retryAssessmentCleared = savedRetryAssessment?.checkout_id === retryCheckoutId && (
        (channel === "VNPAYQR" && savedRetryAssessment.enforcement_action === "monitor_only") ||
        savedRetryAssessment.adaptive_decision === "ALLOW" ||
        (savedRetryAssessment.adaptive_decision === "CHALLENGE" &&
          savedRetryAssessment.authentication_status === "verified") ||
        (savedRetryAssessment.adaptive_decision === "REVIEW" &&
          savedRetryAssessment.review_status === "approved")
      );
      if (!retryAssessmentCleared) {
        const assessment = await evaluateAdaptiveRisk(
          request,
          env,
          user,
          order.total_amount,
          order.shipping_address,
          order.recipient_phone,
          orderVnpayChannel(order) ?? "vnpay",
          retryCheckoutId,
          orderItems.results.map(item => item.product_id)
        );
        if (channel === "VNPAYQR") {
          const prior = savedRetryAssessment?.checkout_id;
          if (!prior) fail(409, "Thiếu đánh giá trước của đơn QR.");
          // An ALLOW on retry must not release an earlier QR-only fulfillment restriction.
          if (savedRetryAssessment.enforcement_action === "monitor_only" && assessment.adaptiveDecision === "ALLOW")
            assessment.monitorOnly = true;
          const [, saved] = await env.DB.batch([
            env.DB.prepare(`INSERT INTO checkout_policy_history
              (order_id,checkout_id,old_decision,old_method,old_status,old_review,reasons_json,risk_score,new_decision)
              SELECT order_id,checkout_id,adaptive_decision,authentication_method,authentication_status,
                review_status,COALESCE(reasons_json,'[]'),risk_score,? FROM fraud_assessments
              WHERE order_id=? AND checkout_id=? AND review_status NOT IN ('pending','rejected')`)
              .bind(assessment.adaptiveDecision, order.id, prior),
            fraudAssessmentStatement(env, order.id, retryCheckoutId, assessment, nowIso, prior)
          ]);
          if (!saved.meta.changes) fail(409, "Trạng thái đơn QR đã thay đổi.");
        } else {
          await fraudAssessmentStatement(env, order.id, retryCheckoutId, assessment, nowIso).run();
        }
        if (assessment.adaptiveDecision === "DENY" || (channel === "VNPAYQR" && assessment.riskLevel === "critical")) {
          await env.DB.prepare(`INSERT OR REPLACE INTO fraud_denials (
              checkout_id, user_id, gnn_probability, gnn_model_version, gnn_status,
              risk_score, risk_level, adaptive_decision, reasons_json, features_json, entities_json,
              risk_factors_json, gnn_factors_json, inference_ms, graph_neighbors, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'DENY', ?, ?, ?, ?, ?, ?, ?, ?)`)
            .bind(
              retryCheckoutId,
              user.id,
              assessment.gnnProbability,
              assessment.gnnModelVersion,
              assessment.gnnStatus,
              assessment.riskScore,
              assessment.riskLevel,
              JSON.stringify(assessment.reasons),
              JSON.stringify(assessment.features),
              JSON.stringify(assessment.entities),
              JSON.stringify(assessment.riskFactors),
              JSON.stringify(assessment.gnnFactors),
              assessment.inferenceMs,
              assessment.graphNeighbors,
              nowIso
            ).run();
          fail(403, "Giao dịch không thể tiếp tục theo chính sách bảo mật.");
        }
        if (!assessment.monitorOnly && assessment.adaptiveDecision === "CHALLENGE") {
          fail(409, "Vui lòng hoàn tất xác thực bổ sung trước khi thanh toán.");
        }
        if (!assessment.monitorOnly && assessment.adaptiveDecision === "REVIEW") {
          fail(409, "Đơn hàng đang chờ Admin kiểm duyệt.");
        }
      }
    }

    const expiresAt = new Date(Date.parse(nowIso) + 15 * 60 * 1000).toISOString();
    const txnRef = `HDZ${orderId}${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
    try {
      await env.DB.prepare(`INSERT INTO vnpay_transactions (
          order_id, txn_ref, request_key, amount, status, created_at, expires_at, updated_at
        ) SELECT id, ?, ?, ?, 'PENDING', ?, ?, ? FROM orders WHERE id=? AND status='pending' AND payment_status='unpaid'
        ON CONFLICT(request_key) DO NOTHING`)
        .bind(txnRef, requestKey, order.total_amount, nowIso, expiresAt, nowIso, orderId).run();
    } catch (error) {
      if (/UNIQUE constraint failed: vnpay_transactions\.order_id/i.test(String(error))) {
        fail(409, "Đơn hàng đã có một giao dịch VNPAY đang chờ.");
      }
      throw error;
    }
    transaction = await env.DB.prepare("SELECT * FROM vnpay_transactions WHERE request_key = ?")
      .bind(requestKey).first<VnpayTransactionRow>();
    if (!transaction) fail(409, "Đơn hàng không còn chờ thanh toán.");
    if (transaction.order_id !== orderId || transaction.status !== "PENDING") {
      fail(409, "Giao dịch VNPAY đã được xử lý hoặc không khớp đơn hàng.");
    }
  }

  const createdAt = new Date(transaction.created_at);
  const expiresAt = new Date(transaction.expires_at);
  if (Number.isNaN(createdAt.getTime()) || Number.isNaN(expiresAt.getTime())) {
    fail(500, "Thời hạn giao dịch VNPAY không hợp lệ.");
  }
  let returnUrl: URL;
  try {
    returnUrl = env.VNPAY_RETURN_URL?.trim()
      ? new URL(env.VNPAY_RETURN_URL.trim())
      : new URL("/", origin);
  } catch {
    fail(503, "Địa chỉ quay lại từ VNPAY chưa được cấu hình hợp lệ.");
  }
  if (returnUrl.protocol !== "https:" &&
      !(returnUrl.protocol === "http:" && ["localhost", "127.0.0.1"].includes(returnUrl.hostname))) {
    fail(503, "Địa chỉ quay lại từ VNPAY phải sử dụng HTTPS.");
  }
  returnUrl.searchParams.set("vnpay", "return");
  returnUrl.searchParams.set("order_id", String(order.id));
  const storefrontOrigin = new URL(origin);
  if (returnUrl.protocol === "http:" && storefrontOrigin.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(returnUrl.hostname) &&
      ["localhost", "127.0.0.1"].includes(storefrontOrigin.hostname) &&
      returnUrl.port === storefrontOrigin.port) {
    returnUrl.hostname = storefrontOrigin.hostname;
  }
  returnUrl.hash = "checkout";
  const clientIp = request.headers.get("CF-Connecting-IP") || "127.0.0.1";
  if (!/^[\da-f:.]{7,45}$/i.test(clientIp)) fail(400, "Địa chỉ mạng không hợp lệ.");
  const parameters = {
    vnp_Version: "2.1.0",
    vnp_Command: "pay",
    vnp_TmnCode: credentials.tmnCode,
    vnp_Amount: String(order.total_amount * 100),
    vnp_CurrCode: "VND",
    vnp_TxnRef: transaction.txn_ref,
    vnp_OrderInfo: `Thanh toan don hang HOANGDZ ${order.id}`,
    vnp_OrderType: "other",
    vnp_Locale: "vn",
    vnp_CreateDate: hanoiDate(createdAt),
    vnp_ExpireDate: hanoiDate(expiresAt),
    vnp_IpAddr: clientIp,
    // Sandbox rejects VNPAYQR (76). Let the hosted gateway offer eligible methods.
    ...(channel && channel !== "VNPAYQR" ? { vnp_BankCode: channel } : {}),
    vnp_ReturnUrl: returnUrl.toString()
  };
  return {
    order_id: order.id,
    txn_ref: transaction.txn_ref,
    payment_url: await createVnpayPaymentUrl(parameters, credentials.hashSecret)
  };
}

function vnpayChannelCode(value?: string): string | null {
  return value && /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(value) ? value : null;
}

async function handleVnpayCallback(request: Request, env: Env, browserReturn?: { orderId: number; query: string }): Promise<Response> {
  const credentials = getVnpayCredentials(env);
  if (!credentials) return vnpayIpnResponse("99", "VNPAY is not configured");
  if (request.url.length > 8192) return vnpayIpnResponse("97", "Invalid signature");
  const parameters = readVnpayParameters(browserReturn
    ? new URLSearchParams(browserReturn.query)
    : new URL(request.url).searchParams);
  if (!parameters || !(await verifyVnpaySignature(parameters, credentials.hashSecret)) ||
      parameters.vnp_TmnCode !== credentials.tmnCode) {
    return vnpayIpnResponse("97", "Invalid signature");
  }
  const txnRef = parameters.vnp_TxnRef || "";
  const amount = parameters.vnp_Amount || "";
  const orderInfo = parameters.vnp_OrderInfo || "";
  if (!/^[\w-]{1,100}$/.test(txnRef) || !/^\d{1,12}$/.test(amount) ||
      orderInfo.length < 1 || orderInfo.length > 255 ||
      !/^\d{2}$/.test(parameters.vnp_ResponseCode || "") ||
      !/^\d{2}$/.test(parameters.vnp_TransactionStatus || "")) {
    return vnpayIpnResponse("03", "Invalid transaction data");
  }
  const transaction = await env.DB.prepare("SELECT * FROM vnpay_transactions WHERE txn_ref = ?")
    .bind(txnRef).first<VnpayTransactionRow>();
  if (!transaction) return vnpayIpnResponse("01", "Order not found");
  if (Number(amount) !== transaction.amount * 100) {
    return vnpayIpnResponse("04", "Invalid amount");
  }
  const responseCode = parameters.vnp_ResponseCode || "";
  const transactionStatus = parameters.vnp_TransactionStatus || "";
  const transactionNo = parameters.vnp_TransactionNo || "";
  const result = classifyVnpayResult(responseCode, transactionStatus);
  if (!/^\d{1,15}$/.test(transactionNo)) {
    return vnpayIpnResponse("03", "Invalid transaction data");
  }
  const cardType = vnpayChannelCode(parameters.vnp_CardType);
  const bankCode = vnpayChannelCode(parameters.vnp_BankCode);
  if (browserReturn) {
    if (transaction.order_id !== browserReturn.orderId) return vnpayIpnResponse("01", "Order not found");
    // Return records an observation only. Its fingerprint must never consume the IPN.
    const fingerprint = await hmacHex("return:" + parameters.vnp_SecureHash.toLowerCase(), env.SECRET_KEY);
    await env.DB.prepare(`INSERT INTO vnpay_payment_events (
      transaction_id, event_fingerprint, event_type, response_code, transaction_status,
      created_at, callback_source, vnp_card_type, vnp_bank_code
    ) VALUES (?, ?, 'UNKNOWN', ?, ?, ?, 'RETURN', ?, ?)
    ON CONFLICT(event_fingerprint) DO NOTHING`)
      .bind(transaction.id, fingerprint, responseCode, transactionStatus, new Date().toISOString(), cardType, bankCode).run();
    return json({ recorded: true });
  }
  if ((transaction.status === "PAID" || transaction.status === "REVIEW") ||
      (transaction.status === "FAILED" && !result.captured)) {
    return vnpayIpnResponse("02", "Order already confirmed");
  }
  const now = new Date().toISOString();
  const eventCanonical = Object.keys(parameters).sort()
    .map(key => `${key}=${parameters[key]}`).join("&");
  const eventDigest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(eventCanonical)
  );
  const eventFingerprint = [...new Uint8Array(eventDigest)]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
  const eventCategory = result.state === "PAYMENT_AUTH_FAILED"
    ? "authentication_failed"
    : result.state === "PAYMENT_CANCELLED"
      ? "customer_cancelled"
      : result.state === "PAYMENT_EXPIRED"
        ? "expired"
        : result.state === "PAYMENT_PROCESSING"
          ? "processing"
          : result.state === "UNDER_REVIEW"
            ? "under_review"
            : result.state === "UNKNOWN"
              ? "unknown"
              : result.state === "PAYMENT_FAILED"
                ? "payment_declined"
                : null;
  const order = await env.DB.prepare(`SELECT o.status, f.enforcement_action FROM orders o
    LEFT JOIN fraud_assessments f ON f.order_id=o.id WHERE o.id=?`)
    .bind(transaction.order_id).first<{status: string; enforcement_action: string | null}>();
  if (!order) return vnpayIpnResponse("01", "Order not found");
  const isLateSuccess = result.captured && (
    transaction.expires_at <= now ||
    order.status === "cancelled" ||
    transaction.status !== "PENDING"
  );
  const channelMismatch = order.enforcement_action === "monitor_only" && cardType !== "QRCODE";
  const reviewResult = channelMismatch || isLateSuccess || result.state === "UNDER_REVIEW" ||
    result.state === "UNKNOWN";
  const nextStatus = reviewResult
    ? "REVIEW"
    : result.transactionStatus;
  const nextPaymentState: VnpayPaymentState = reviewResult
    ? "UNDER_REVIEW"
    : result.state;
  const paid = result.captured ? 1 : 0;
  const existingFingerprint = await env.DB.prepare(
    "SELECT id FROM vnpay_payment_events WHERE event_fingerprint = ?"
  ).bind(eventFingerprint).first<{ id: number }>();
  if (existingFingerprint) return vnpayIpnResponse("02", "Order already confirmed");

  let update: D1Result[];
  try {
    update = await env.DB.batch([
      env.DB.prepare(`UPDATE vnpay_transactions SET
        status = CASE
          WHEN ? = 1 OR (? = 1 AND (
            status != 'PENDING' OR expires_at <= ? OR
            EXISTS (SELECT 1 FROM orders WHERE id = vnpay_transactions.order_id AND status = 'cancelled')
          )) THEN 'REVIEW'
          ELSE ?
        END,
        payment_state = CASE
          WHEN ? = 1 OR (? = 1 AND (
            status != 'PENDING' OR expires_at <= ? OR
            EXISTS (SELECT 1 FROM orders WHERE id = vnpay_transactions.order_id AND status = 'cancelled')
          )) THEN 'UNDER_REVIEW'
          ELSE ?
        END,
        failure_category = CASE
          WHEN ? = 1 OR (? = 1 AND (
            status != 'PENDING' OR expires_at <= ? OR
            EXISTS (SELECT 1 FROM orders WHERE id = vnpay_transactions.order_id AND status = 'cancelled')
          )) THEN 'under_review'
          ELSE ?
        END,
        transaction_no = ?,
        response_code = ?,
        transaction_status = ?,
        updated_at = ?,
        paid_at = CASE WHEN ? = 1 THEN COALESCE(paid_at, ?) ELSE paid_at END
      WHERE id = ? AND (
        status = 'PENDING' OR
        (status = 'FAILED' AND ? = 1)
      )`)
        .bind(
          Number(reviewResult),
          paid,
          now,
          nextStatus,
          Number(reviewResult),
          paid,
          now,
          nextPaymentState,
          Number(reviewResult),
          paid,
          now,
          eventCategory,
          transactionNo,
          responseCode,
          transactionStatus,
          now,
          paid,
          now,
          transaction.id,
          paid
        ),
      env.DB.prepare(`INSERT INTO vnpay_payment_events (
        transaction_id, event_fingerprint, event_type, response_code, transaction_status, created_at,
        callback_source, vnp_card_type, vnp_bank_code
      )
      SELECT ?, ?, payment_state, ?, ?, ?, 'IPN', ?, ?
      FROM vnpay_transactions WHERE id = ? AND changes() = 1`)
        .bind(
          transaction.id,
          eventFingerprint,
          responseCode,
          transactionStatus,
          now,
          cardType,
          bankCode,
          transaction.id
        ),
      env.DB.prepare(`UPDATE orders SET payment_status = 'paid'
      WHERE id = ? AND payment_status = 'unpaid' AND EXISTS (
        SELECT 1 FROM vnpay_transactions
        WHERE id = ? AND paid_at IS NOT NULL AND payment_state IN ('PAYMENT_SUCCEEDED', 'UNDER_REVIEW')
      )`)
        .bind(transaction.order_id, transaction.id),
      env.DB.prepare(`UPDATE fraud_assessments SET
        adaptive_decision = CASE WHEN enforcement_action IS NULL THEN 'REVIEW' ELSE adaptive_decision END,
        enforcement_action = CASE WHEN enforcement_action IS NOT NULL THEN 'reconcile' END,
        review_status = 'pending',
        reasons_json = json_insert(reasons_json, '$[#]', 'VNPAY payment result requires manual review')
      WHERE order_id = ? AND review_status <> 'rejected' AND adaptive_decision <> 'DENY' AND EXISTS (
        SELECT 1 FROM vnpay_transactions WHERE id = ? AND status = 'REVIEW'
      )`)
        .bind(transaction.order_id, transaction.id)
    ]);
  } catch (error) {
    if (/UNIQUE constraint failed: vnpay_payment_events\.event_fingerprint/i.test(String(error))) {
      return vnpayIpnResponse("02", "Order already confirmed");
    }
    throw error;
  }
  if (Number(update[0].meta.changes) !== 1) {
    return vnpayIpnResponse("02", "Order already confirmed");
  }
  return vnpayIpnResponse("00", "Confirm Success");
}

async function listOrders(
  url: URL,
  env: Env,
  user: UserRow,
  admin: boolean
): Promise<Record<string, unknown>> {
  const { page, pageSize } = parsePage(url, admin ? 100 : 50, admin ? 20 : 10);
  const statusFilter = url.searchParams.get("status_filter");
  const paymentFilter = url.searchParams.get("payment_status_filter");
  const search = boundedSearch(url.searchParams.get("search") || "");
  if (statusFilter && !statuses.includes(statusFilter as typeof statuses[number])) fail(422, "Trạng thái đơn hàng không hợp lệ.");
  if (paymentFilter && !paymentStatuses.includes(paymentFilter as typeof paymentStatuses[number])) fail(422, "Trạng thái thanh toán không hợp lệ.");

  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (!admin) {
    conditions.push("o.user_id = ?");
    values.push(user.id);
  }
  if (statusFilter) {
    conditions.push("o.status = ?");
    values.push(statusFilter);
  }
  if (paymentFilter && admin) {
    conditions.push("o.payment_status = ?");
    values.push(paymentFilter);
  }
  if (search) {
    if (/^\d+$/.test(search)) {
      const orderId = Number(search);
      if (Number.isSafeInteger(orderId)) {
        conditions.push("o.id = ?");
        values.push(orderId);
      } else {
        conditions.push("0 = 1");
      }
    } else if (admin) {
      conditions.push("(u.full_name LIKE ? OR u.email LIKE ? OR o.recipient_name LIKE ?)");
      values.push(`%${search}%`, `%${search}%`, `%${search}%`);
    } else {
      conditions.push("0 = 1");
    }
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const from = admin ? "FROM orders o JOIN users u ON u.id = o.user_id" : "FROM orders o";
  const count = await env.DB.prepare(`SELECT COUNT(*) AS total ${from} ${where}`)
    .bind(...values).first<{ total: number }>();
  const total = Number(count?.total || 0);
  const rows = await env.DB.prepare(`SELECT o.*${admin ? ", u.email AS user_email, u.full_name AS user_name" : ""}
    ${from} ${where}
    ORDER BY o.created_at DESC, o.id DESC
    LIMIT ? OFFSET ?`)
    .bind(...values, pageSize, (page - 1) * pageSize).all<OrderRow>();
  const orderIds = rows.results.map(order => order.id);
  const itemsByOrder = await orderItemsForOrders(env, orderIds);
  const vnpayByOrder = new Map<number, VnpayTransactionSummary>();
  if (orderIds.length) {
    const placeholders = orderIds.map(() => "?").join(",");
    const transactions = await env.DB.prepare(`SELECT t.order_id, t.txn_ref, t.status,
        t.transaction_no, t.response_code, t.payment_state, t.failure_category,
        t.created_at, t.expires_at, t.paid_at
      FROM vnpay_transactions t
      JOIN (
        SELECT order_id, MAX(id) AS latest_id
        FROM vnpay_transactions
        WHERE order_id IN (${placeholders})
        GROUP BY order_id
      ) latest ON latest.latest_id = t.id`)
      .bind(...orderIds)
      .all<VnpayTransactionSummary & { order_id: number }>();
    transactions.results.forEach(transaction => {
      vnpayByOrder.set(transaction.order_id, transaction);
    });
  }
  const orders = await Promise.all(rows.results.map(order =>
    orderResponse(
      env,
      order,
      admin,
      itemsByOrder.get(order.id) || [],
      vnpayByOrder.get(order.id) || null
    )
  ));
  return { orders, ...pagination(total, page, pageSize) };
}

function validProductWrite(body: Record<string, unknown>): {
  name: string;
  brand: string;
  category: string;
  description: string | null;
  price: number;
  sale_price: number | null;
  image: string | null;
  badge: string | null;
  stock: number;
  specifications: string | null;
  is_active: number;
} {
  const name = requiredString(body, "name", 2, 255, "Tên sản phẩm");
  const brand = requiredString(body, "brand", 1, 100, "Thương hiệu");
  const category = requiredString(body, "category", 1, 100, "Danh mục");
  const price = integer(body.price, 1, Number.MAX_SAFE_INTEGER, "Giá");
  const stock = integer(body.stock, 0, Number.MAX_SAFE_INTEGER, "Tồn kho");
  const salePrice = body.sale_price === null || body.sale_price === undefined
    ? null
    : integer(body.sale_price, 1, Number.MAX_SAFE_INTEGER, "Giá khuyến mãi");
  if (salePrice !== null && salePrice >= price) fail(422, "Giá khuyến mãi phải nhỏ hơn giá gốc.");
  if (body.is_active !== undefined && typeof body.is_active !== "boolean") fail(422, "Trạng thái sản phẩm không hợp lệ.");
  const rawSpecifications = body.specifications;
  if (rawSpecifications !== null && rawSpecifications !== undefined && !isRecord(rawSpecifications)) {
    fail(422, "Thông số kỹ thuật phải là JSON object.");
  }
  const specifications: Record<string, string | number | boolean> | null =
    rawSpecifications === null || rawSpecifications === undefined
      ? null
      : {};
  if (specifications && isRecord(rawSpecifications)) {
    for (const [key, value] of Object.entries(rawSpecifications)) {
      if (!productSpecificationKeys.has(key) ||
          (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") ||
          (typeof value === "string" && value.length > 500) ||
          (typeof value === "number" && !Number.isFinite(value))) {
        fail(422, `Thông số kỹ thuật không hợp lệ: ${key}.`);
      }
      specifications[key] = value;
    }
  }
  const image = optionalString(body, "image", 2048, "Ảnh");
  if (image !== null && !isSafeProductImage(image)) {
    fail(422, "Ảnh phải là đường dẫn nội bộ hợp lệ hoặc URL HTTPS từ images.unsplash.com.");
  }
  return {
    name,
    brand,
    category,
    description: optionalString(body, "description", 10_000, "Mô tả"),
    price,
    sale_price: salePrice,
    image,
    badge: optionalString(body, "badge", 100, "Nhãn"),
    stock,
    specifications: specifications ? JSON.stringify(specifications) : null,
    is_active: body.is_active === false ? 0 : 1
  };
}

async function adminProductList(url: URL, env: Env): Promise<Record<string, unknown>> {
  const { page, pageSize } = parsePage(url, 100, 20);
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  const search = boundedSearch(url.searchParams.get("search") || "");
  if (search) {
    conditions.push("(name LIKE ? OR brand LIKE ? OR category LIKE ?)");
    values.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  const brand = url.searchParams.get("brand");
  const category = url.searchParams.get("category");
  const active = url.searchParams.get("active");
  if (brand) {
    conditions.push("brand = ?");
    values.push(brand.slice(0, 100));
  }
  if (category) {
    conditions.push("category = ?");
    values.push(category.slice(0, 100));
  }
  if (active !== null && active !== "") {
    if (active !== "true" && active !== "false") fail(422, "Bộ lọc trạng thái sản phẩm không hợp lệ.");
    conditions.push("is_active = ?");
    values.push(active === "true" ? 1 : 0);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const count = await env.DB.prepare(`SELECT COUNT(*) AS total FROM products ${where}`)
    .bind(...values).first<{ total: number }>();
  const total = Number(count?.total || 0);
  const rows = await env.DB.prepare(`SELECT * FROM products ${where} ORDER BY id LIMIT ? OFFSET ?`)
    .bind(...values, pageSize, (page - 1) * pageSize).all<ProductRow>();
  return {
    items: rows.results.map(publicProduct),
    ...pagination(total, page, pageSize)
  };
}

async function adminCustomerList(url: URL, env: Env): Promise<Record<string, unknown>> {
  const { page, pageSize } = parsePage(url, 100, 20);
  const search = boundedSearch(url.searchParams.get("search") || "");
  const where = search
    ? "WHERE u.role = 'customer' AND (u.full_name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)"
    : "WHERE u.role = 'customer'";
  const params = search ? [`%${search}%`, `%${search}%`, `%${search}%`] : [];
  const count = await env.DB.prepare(`SELECT COUNT(*) AS total FROM users u ${where}`)
    .bind(...params).first<{ total: number }>();
  const total = Number(count?.total || 0);
  const rows = await env.DB.prepare(`SELECT u.id, u.full_name, u.email, u.phone, u.address, u.created_at,
      COUNT(o.id) AS order_count
    FROM users u LEFT JOIN orders o ON o.user_id = u.id
    ${where}
    GROUP BY u.id
    ORDER BY u.created_at DESC, u.id DESC
    LIMIT ? OFFSET ?`)
    .bind(...params, pageSize, (page - 1) * pageSize).all();
  return { items: rows.results, ...pagination(total, page, pageSize) };
}

async function adminCustomerDetail(env: Env, customerId: number): Promise<Record<string, unknown>> {
  const customer = await env.DB.prepare(`SELECT id, full_name, email, phone, address, created_at
    FROM users WHERE id = ? AND role = 'customer'`).bind(customerId).first<Record<string, unknown>>();
  if (!customer) fail(404, "Không tìm thấy khách hàng.");
  const orders = await env.DB.prepare(`SELECT id, status, payment_status, total_amount, created_at
    FROM orders WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 20`)
    .bind(customerId).all();
  const count = await env.DB.prepare("SELECT COUNT(*) AS order_count FROM orders WHERE user_id = ?")
    .bind(customerId).first<{ order_count: number }>();
  return { ...customer, order_count: Number(count?.order_count || 0), orders: orders.results };
}

function productSearchTerms(message: string): string[] {
  const stopWords = new Set([
    "toi", "muon", "tim", "mua", "cho", "shop", "co", "khong", "gia", "bao", "nhieu",
    "san", "pham", "hang", "tu", "van", "giup", "ve", "la", "cua", "can", "xin",
    "goi", "nen", "nao", "phu", "hop", "sinh", "vien", "de", "xuat",
    "hoc", "tap", "trieu", "duoi", "tren", "ngan", "sach", "tot", "choi"
  ]);
  return [...new Set(
    message.normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase("vi")
      .match(/[\p{L}\p{N}]+/gu) || []
  )].filter(term => term.length >= 2 && !stopWords.has(term)).slice(0, 5);
}

const aiRecommendationTerms = new Set([
  "apple", "asus", "camera", "dell", "dien", "dong", "gaming", "game", "hp", "iphone",
  "laptop", "lenovo", "may", "man", "macbook", "phone", "samsung", "sony", "tablet",
  "tai", "tinh", "xiaomi", "nghe", "watch", "bluetooth", "ram", "ssd", "pin", "wifi",
  "iphone", "ipad", "airpods", "smartwatch", "headphones"
]);

function safeAiRecommendationPreferences(terms: string[]): string {
  return [...new Set(terms.filter(term => aiRecommendationTerms.has(term)))].slice(0, 5).join(", ");
}

function isProductRecommendationRequest(message: string): boolean {
  const normalized = normalizeAdvisorText(message);
  return /\b(tu van|goi y|nen mua|phu hop|recommend|suggest|may nao|laptop nao|sinh vien|hoc tap|lap trinh|thiet ke|gaming|van phong|pin tot|man hinh dep|de mang)\b/.test(normalized)
    || /\bchon\b.*\b(gi|nao)\b/.test(normalized);
}

function normalizeAdvisorText(value: string): string {
  return value.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("vi");
}

function advisorBudget(value: string): number | null {
  const normalized = normalizeAdvisorText(value);
  const millions = [...normalized.matchAll(/(\d+(?:[.,]\d+)?)\s*(trieu|tr|m)\b/g)]
    .map(match => Number(match[1].replace(",", ".")) * 1_000_000)
    .filter(amount => Number.isSafeInteger(amount) && amount > 0);
  if (millions.length) return Math.max(...millions);

  const formattedAmounts = [...normalized.matchAll(/(\d{1,3}(?:[.,]\d{3}){1,2})\s*(?:dong|vnd|d)?\b/g)]
    .map(match => Number(match[1].replace(/[.,]/g, "")))
    .filter(amount => Number.isSafeInteger(amount) && amount > 0);
  return formattedAmounts.length ? Math.max(...formattedAmounts) : null;
}

function advisorUseCase(value: string): string | null {
  const normalized = normalizeAdvisorText(value);
  if (/\b(lap trinh|coding|code|developer|dev)\b/.test(normalized)) return "lập trình";
  if (/\b(thiet ke|do hoa|photoshop|illustrator|edit video|dung video)\b/.test(normalized)) {
    return "thiết kế / đồ họa";
  }
  if (/\b(gaming|game|choi game)\b/.test(normalized)) return "gaming";
  if (/\b(sinh vien|hoc tap|di hoc|hoc sinh|office|van phong|soan thao)\b/.test(normalized)) {
    return "học tập / văn phòng";
  }
  if (/\b(pin|thoi luong|battery)\b/.test(normalized)) return "ưu tiên pin";
  if (/\b(mang di|nhe|di chuyen|portable)\b/.test(normalized)) return "ưu tiên gọn nhẹ";
  if (/\b(nghe nhac|am thanh|phu kien|tai nghe)\b/.test(normalized)) return "phụ kiện / âm thanh";
  if (/\b(choi game|hieu nang|man hinh)\b/.test(normalized)) return "hiệu năng / giải trí";
  return null;
}

function isComparisonRequest(message: string): boolean {
  return /\b(so sanh|compare|khac nhau)\b/.test(normalizeAdvisorText(message));
}

function isUpgradeRequest(message: string): boolean {
  return /\b(nang cap|may cu|may dang dung|may hien tai|doi may)\b/.test(normalizeAdvisorText(message));
}

function validatedChatHistory(value: unknown): Array<{ role: "user" | "assistant"; content: string }> {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 6) fail(422, "Lịch sử hội thoại không hợp lệ.");
  return value.map(turn => {
    if (!isRecord(turn) || !["user", "assistant"].includes(String(turn.role)) ||
        typeof turn.content !== "string" || turn.content.length > 1200) {
      fail(422, "Lịch sử hội thoại không hợp lệ.");
    }
    return { role: turn.role as "user" | "assistant", content: turn.content };
  });
}

function productPrice(product: ProductRow): number {
  return product.sale_price !== null && product.sale_price > 0 && product.sale_price < product.price
    ? product.sale_price
    : product.price;
}

function specificProductTerms(terms: string[], products: ProductRow[]): string[] {
  const generalTerms = new Set([
    "laptop", "phone", "smartphone", "tablet", "may", "gaming", "game", "office",
    "study", "coding", "design", "accessory", "audio", "pin", "man", "hinh",
    "hieu", "nang", "nhe", "sinh", "vien", "hoc", "tap", "van", "phong",
    "lap", "trinh", "thiet", "ke", "do", "hoa"
  ]);
  const knownProductTerms = new Set(aiRecommendationTerms);
  for (const product of products) {
    for (const token of normalizeAdvisorText(`${product.name} ${product.brand}`)
      .match(/[\p{L}\p{N}]+/gu) || []) {
      knownProductTerms.add(token);
    }
  }
  return terms.filter(term =>
    !generalTerms.has(term) && !/^\d+$/.test(term) && knownProductTerms.has(term)
  );
}

function comparisonProducts(message: string, products: ProductRow[]): ProductRow[] {
  const normalized = normalizeAdvisorText(message);
  const words = new Set(normalized.match(/[\p{L}\p{N}]+/gu) || []);
  const genericWords = new Set([
    "so", "sanh", "giua", "voi", "va", "hai", "san", "pham", "trong", "danh", "muc",
    "gi", "nao", "giup", "toi", "may", "laptop", "phone", "apple", "samsung", "asus",
    "lenovo", "sony", "lg"
  ]);
  return products.map(product => {
    const name = normalizeAdvisorText(product.name);
    if (normalized.includes(name)) return { product, score: 100 };
    const tokens = name.match(/[\p{L}\p{N}]+/gu) || [];
    const specificTokens = tokens.filter(token => token.length > 1 && !genericWords.has(token));
    const matched = specificTokens.filter(token => words.has(token));
    const score = matched.length + matched.filter(token => /\d/.test(token)).length * 3;
    return { product, score };
  }).filter(item => item.score >= 2)
    .sort((left, right) => right.score - left.score || left.product.id - right.product.id)
    .slice(0, 3)
    .map(item => item.product);
}

function recommendationScore(product: ProductRow, useCase: string): number {
  const text = normalizeAdvisorText([
    product.name,
    product.category,
    product.description || "",
    JSON.stringify(parseProductSpecifications(product.specifications, product.id) || {})
  ].join(" "));
  const category = normalizeAdvisorText(product.category);
  const terms: Record<string, string[]> = {
    "lập trình": ["lap trinh", "processor", "memory", "ram", "chip", "storage"],
    "thiết kế / đồ họa": ["thiet ke", "graphics", "gpu", "display", "memory", "ram"],
    gaming: ["gaming", "game", "graphics", "gpu", "refresh rate"],
    "học tập / văn phòng": ["laptop", "battery", "battery life", "weight", "memory"],
    "ưu tiên pin": ["battery", "battery life", "pin"],
    "ưu tiên gọn nhẹ": ["weight", "nhe", "portable"],
    "phụ kiện / âm thanh": ["accessory", "audio", "headphones", "earbuds", "tai nghe"],
    "hiệu năng / giải trí": ["processor", "graphics", "display", "refresh rate", "chip"]
  };
  const matchedTerms = terms[useCase] || [];
  return (category === "laptop" && ["lập trình", "thiết kế / đồ họa", "gaming", "học tập / văn phòng"].includes(useCase)
      ? 2
      : 0)
    + matchedTerms.filter(term => text.includes(normalizeAdvisorText(term))).length;
}

function chatProductCard(product: ProductRow, tier = "", reason = ""): Record<string, unknown> {
  return {
    id: product.id,
    name: product.name,
    brand: product.brand,
    category: product.category,
    price: productPrice(product),
    original_price: product.price,
    sale_price: product.sale_price,
    image: product.image,
    stock: product.stock,
    specifications: parseProductSpecifications(product.specifications, product.id) || {},
    tier,
    reason
  };
}

function formatChatProducts(products: ProductRow[]): string {
  if (!products.length) {
    return "Tôi chưa tìm thấy sản phẩm phù hợp trong danh mục hiện tại. Bạn có thể thử tên hoặc thương hiệu khác.";
  }
  return products.map(product => {
    const price = product.sale_price && product.sale_price > 0 && product.sale_price < product.price
      ? product.sale_price
      : product.price;
    const specificationObject = parseProductSpecifications(product.specifications, product.id);
    const specifications = Object.entries(specificationObject || {})
      .slice(0, 4)
      .map(([name, value]) => `${name.replace(/_/g, " ")}: ${String(value).slice(0, 100)}`);
    const details = [
      `${product.name} (${product.brand}) · ${price.toLocaleString("vi-VN")}₫ · ${
      product.stock > 0 ? `còn ${product.stock}` : "hết hàng"
      }`,
      product.description ? product.description.slice(0, 180) : "",
      ...specifications.map(value => `• ${value}`)
    ].filter(Boolean);
    return details.join("\n");
  }).join("\n");
}

async function handleChatbotMessage(request: Request, env: Env): Promise<Record<string, unknown>> {
  const body = await readJson(request, 12 * 1024);
  const message = requiredString(body, "message", 1, 1200, "Tin nhắn");
  const history = validatedChatHistory(body.history);
  const combinedMessage = [...history.map(turn => turn.content), message].join(" ");
  await checkRateLimit(
    request,
    env,
    "chatbot",
    null,
    [20, 0],
    "Bạn gửi tin nhắn quá nhanh. Vui lòng thử lại sau một phút."
  );

  const orderMatch = /(?:đơn(?:\s*hàng)?\s*(?:mã\s*)?#?|#)\s*(\d{1,12})/i.exec(message);
  if (orderMatch) {
    const authorization = request.headers.get("authorization");
    if (!authorization) {
      return {
        reply: "Vui lòng đăng nhập để tra cứu đơn hàng. Tôi chỉ có thể xem đơn thuộc tài khoản của bạn.",
        mode: "faq"
      };
    }
    let user: UserRow;
    try {
      user = await authenticate(request, env);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        return { reply: "Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại để tra cứu đơn.", mode: "faq" };
      }
      throw error;
    }
    const orderId = Number(orderMatch[1]);
    const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
      .bind(orderId, user.id).first<OrderRow>();
    if (!order) {
      return { reply: "Không tìm thấy đơn hàng này trong tài khoản của bạn.", mode: "faq" };
    }
    const statusLabels: Record<string, string> = {
      pending: "Đã đặt",
      confirmed: "Đã xác nhận",
      preparing: "Đang chuẩn bị",
      shipping: "Đang giao",
      delivered: "Đã giao",
      cancelled: "Đã hủy"
    };
    return {
      reply: `Đơn hàng #${order.id}: ${statusLabels[order.status] || order.status}. Tổng tiền ${order.total_amount.toLocaleString("vi-VN")}₫.`,
      mode: "account"
    };
  }

  const faq = findChatbotFaq(message);
  const recommendationRequest = isProductRecommendationRequest(combinedMessage);
  const comparisonRequest = isComparisonRequest(message);
  if (faq && faq.id !== "greeting") {
    return { reply: faq.answer, mode: "faq" };
  }

  const terms = productSearchTerms(message);
  let matches: ProductRow[] = [];
  if (recommendationRequest || comparisonRequest) {
    const result = await env.DB.prepare(`SELECT id, name, category, price, sale_price, image, brand, stock,
        description, specifications, is_active
      FROM products WHERE is_active = 1
      ORDER BY CASE WHEN stock > 0 THEN 0 ELSE 1 END, id`)
      .all<ProductRow>();
    matches = result.results;
  } else if (terms.length) {
    const conditions = terms.map(() =>
      "(name LIKE ? COLLATE NOCASE OR brand LIKE ? COLLATE NOCASE OR category LIKE ? COLLATE NOCASE OR description LIKE ? COLLATE NOCASE OR specifications LIKE ? COLLATE NOCASE)"
    );
    const values = terms.flatMap(term => Array(5).fill(`%${term}%`));
    const result = await env.DB.prepare(`SELECT id, name, category, price, sale_price, image, brand, stock,
        description, specifications, is_active
      FROM products WHERE is_active = 1 AND (${conditions.join(" OR ")})
      ORDER BY CASE WHEN stock > 0 THEN 0 ELSE 1 END, id LIMIT 5`)
      .bind(...values).all<ProductRow>();
    matches = result.results;
  }

  if (comparisonRequest) {
    const selected = comparisonProducts(message, matches);
    if (selected.length < 2) {
      return {
        reply: "Bạn muốn so sánh những mẫu nào? Hãy gửi tên hoặc mã của ít nhất hai sản phẩm trong catalog.",
        mode: "clarification",
        recommendations: []
      };
    }
    return {
      reply: `Dưới đây là thông tin lấy từ catalog D1 để bạn đối chiếu:\n${formatChatProducts(selected)}`,
      mode: "comparison",
      recommendations: selected.map(product => chatProductCard(product, "So sánh", "Thông tin hiển thị theo catalog hiện tại."))
    };
  }

  if (recommendationRequest) {
    const specificTerms = specificProductTerms(terms, matches);
    if (specificTerms.length) {
      matches = matches.filter(product => {
        const searchable = normalizeAdvisorText([
          product.name,
          product.brand,
          product.category
        ].join(" "));
        return specificTerms.some(term => searchable.includes(term));
      });
      if (!matches.length) {
        return {
          reply: "Tôi chưa tìm thấy sản phẩm phù hợp với mẫu hoặc thương hiệu đó trong catalog HOANGDZ STORE hiện tại.",
          mode: "fallback",
          recommendations: []
        };
      }
    }
    const budget = advisorBudget(combinedMessage);
    const useCase = advisorUseCase(combinedMessage);
    if (isUpgradeRequest(combinedMessage) &&
        !/\b(may cu|may dang dung|may hien tai|model|dang dung)\b/.test(normalizeAdvisorText(combinedMessage))) {
      return {
        reply: "Bạn đang dùng mẫu máy nào, và vấn đề chính cần cải thiện là gì?",
        mode: "clarification",
        recommendations: []
      };
    }
    if (budget === null) {
      return {
        reply: "Để chọn đúng sản phẩm đang có, bạn dự kiến ngân sách tối đa khoảng bao nhiêu?",
        mode: "clarification",
        recommendations: []
      };
    }
    if (!useCase) {
      return {
        reply: "Bạn sẽ dùng máy chủ yếu cho việc gì: học tập/văn phòng, lập trình, thiết kế hay gaming?",
        mode: "clarification",
        recommendations: []
      };
    }

    const laptopUseCase = ["lập trình", "thiết kế / đồ họa", "gaming", "học tập / văn phòng"]
      .includes(useCase);
    const useCaseCandidates = laptopUseCase
      ? matches.filter(product =>
        product.category.toLowerCase() === "laptop" &&
        !/\bmac mini\b/i.test(product.name)
      )
      : matches;
    if (!useCaseCandidates.length && laptopUseCase) {
      return {
        reply: "Catalog hiện chưa có laptop phù hợp để đối chiếu. Tôi không muốn đề xuất nhầm phụ kiện hoặc thiết bị khác.",
        mode: "fallback",
        recommendations: []
      };
    }

    const eligible = useCaseCandidates.filter(product => productPrice(product) <= budget);
    if (!eligible.length) {
      return {
        reply: `Tôi chưa thấy ${laptopUseCase ? "laptop" : "sản phẩm"} nào trong catalog có giá tối đa ${budget.toLocaleString("vi-VN")}₫. Có thể tăng ngân sách hoặc cho biết nhu cầu khác để tôi lọc lại.`,
        mode: "fallback",
        recommendations: []
      };
    }

    const ranked = eligible.map(product => ({
      product,
      score: recommendationScore(product, useCase)
    })).sort((left, right) =>
      right.score - left.score ||
      Number(right.product.stock > 0) - Number(left.product.stock > 0) ||
      productPrice(left.product) - productPrice(right.product)
    ).slice(0, 4);
    const tiers = ["Tiết kiệm", "Cân bằng", "Cấu hình cao hơn", "Lựa chọn thêm"];
    const candidateProducts = ranked.map((item, index) => ({
      ...item.product,
      recommendationTier: tiers[index],
      recommendationReason: item.score > 0
        ? `Được xếp vào nhóm ${useCase} theo các trường dữ liệu hiện có; giá nằm trong ngân sách.`
        : `Giá nằm trong ngân sách; catalog chưa có đủ dữ liệu để kết luận sâu về ${useCase}.`
    }));
    const productReply = `Trong ngân sách tối đa ${budget.toLocaleString("vi-VN")}₫ cho nhu cầu ${useCase}, các lựa chọn phù hợp nhất trong catalog:\n${formatChatProducts(candidateProducts)}`;
    if (!isAiConfigured(env)) {
      return {
        reply: productReply,
        mode: "fallback",
        recommendations: candidateProducts.map(product =>
          chatProductCard(product, product.recommendationTier, product.recommendationReason))
      };
    }

    const candidates: AiProductCandidate[] = candidateProducts.map(product => ({
      id: product.id,
      name: product.name,
      category: product.category,
      brand: product.brand,
      price: product.price,
      sale_price: product.sale_price,
      stock: product.stock,
      specifications: JSON.stringify(
        parseProductSpecifications(product.specifications, product.id) || {}
      ).slice(0, 80)
    }));
    const attempt = await attemptAiProductRecommendations(
      env,
      safeAiRecommendationPreferences(productSearchTerms(combinedMessage)),
      candidates
    );
    if (attempt.failure) {
      console.error("AI provider invocation failed", JSON.stringify({ failure: attempt.failure }));
      return {
        reply: `AI hiện tạm thời không khả dụng. ${productReply}`,
        mode: "fallback",
        recommendations: candidateProducts.map(product =>
          chatProductCard(product, product.recommendationTier, product.recommendationReason))
      };
    }

    const candidateById = new Map(candidateProducts.map(product => [product.id, product]));
    const recommended = (attempt.productIds || [])
      .map(id => candidateById.get(id))
      .filter((product): product is typeof candidateProducts[number] => product !== undefined);
    if (!recommended.length) {
      return {
        reply: productReply,
        mode: "fallback",
        recommendations: candidateProducts.map(product =>
          chatProductCard(product, product.recommendationTier, product.recommendationReason))
      };
    }
    return {
      reply: `Dựa trên catalog D1 và nhu cầu ${useCase}, tôi gợi ý:\n${formatChatProducts(recommended)}`,
      mode: "ai",
      recommendations: recommended.map(product =>
        chatProductCard(product, product.recommendationTier, product.recommendationReason))
    };
  }

  if (faq) return { reply: faq.answer, mode: "faq" };
  if (terms.length) {
    return {
      reply: matches.length
        ? `Thông tin sản phẩm theo catalog hiện tại:\n${formatChatProducts(matches)}`
        : "Tôi chưa tìm thấy sản phẩm phù hợp trong danh mục hiện tại. Bạn có thể thử tên hoặc thương hiệu khác.",
      mode: "fallback",
      recommendations: matches.map(product => chatProductCard(product))
    };
  }

  const fallbackReply = "Tôi có thể tra cứu sản phẩm theo tên/thương hiệu và trả lời câu hỏi về giao hàng, thanh toán, bảo hành hoặc đổi trả. Thông tin chính sách chưa cấu hình sẽ được chuyển tới cửa hàng.";
  if (!isAiConfigured(env) || !shouldUseAiForChat(message, false, false)) {
    return { reply: fallbackReply, mode: "fallback" };
  }

  const aiReply = await resolveAiReply(
    env,
    "A customer sent a short greeting. Reply with a brief greeting in Vietnamese.",
    fallbackReply
  );
  if (aiReply.failure) {
    console.error("AI provider invocation failed", JSON.stringify({ failure: aiReply.failure }));
  }
  if (aiReply.mode === "ai") return { reply: aiReply.reply, mode: "ai" };
  if (aiReply.failure) {
    return {
      reply: `AI hiện tạm thời không khả dụng. ${aiReply.reply}`,
      mode: "fallback"
    };
  }
  return { reply: aiReply.reply, mode: "fallback" };
}

async function dispatch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();

  if (path === "/health" && method === "GET") return json({ status: "ok" });
  const wallet = /^\/api\/account\/cards(?:\/(setup|sync|cancel|default|remove))?$/.exec(path);
  if (wallet) {
    if (!sandboxWalletEnabled(request,env)) fail(404,"Không tìm thấy chức năng này.");
    const action = wallet[1] || "list";
    if (method !== (action==="list" ? "GET" : "POST")) fail(405,"Phương thức không hợp lệ.");
    const user = await authenticate(request,env);
    await checkRateLimit(request,env,"wallet:"+action,String(user.id),
      action==="setup" ? [24,8] : [120,60],"Vui lòng chờ trước khi thử lại.");
    let body: Record<string,unknown> = {};
    if (method==="POST") {
      try { body=await readJson(request,4096); }
      catch (err) {
        if (err instanceof ApiError && err.status===400) throw new WalletError(400,"BAD_INPUT","Dữ liệu biểu mẫu không hợp lệ.");
        throw err;
      }
    }
    return json(await walletRequest(env,user,action,body,checkoutPostalRule,checkoutStateRequired));
  }
  if (path === "/api/payments/card/status" && method === "GET") return json({
    enabled: cardEnabled(env) || researchCardMode(request,env),
    research: researchCardMode(request,env),
    wallet_enabled: sandboxWalletEnabled(request,env),
    publishable_key: cardEnabled(env) ? env.STRIPE_PUBLISHABLE_KEY : undefined
  });
  if (path === "/api/payments/card/webhook" && method === "POST") {
    if (!cardEnabled(env)) fail(503, "Stripe Sandbox chưa được cấu hình.");
    const payload = await request.text();
    if (payload.length > 262144 || !await validStripeSignature(payload, request.headers.get("Stripe-Signature") || "", env.STRIPE_WEBHOOK_SECRET!)) fail(400, "Chữ ký không hợp lệ.");
    const event = JSON.parse(payload);
    if (event.livemode === false && ["payment_intent.succeeded","payment_intent.payment_failed"].includes(event.type)) {
      const intent = event.data.object as CardIntent;
      const order = await env.DB.prepare("SELECT o.* FROM orders o JOIN stripe_card_orders s ON o.id=s.order_id WHERE s.intent_id=?").bind(intent.id).first<OrderRow>();
      if (order && isStripeOrder(order) && intent.livemode === false) await syncCardIntent(env,order,intent);
    }
    return json({received:true});
  }
  const stripeAction = /^\/api\/payments\/card\/(prepare|confirm|finish|check|research|research-start)$/.exec(path);
  if (stripeAction && method === "POST") return cardCheckout(request,env,stripeAction[1] === "check" ? "status" : stripeAction[1]);

  if (path === "/api/payments/vnpay/status" && method === "GET") {
    const enabled = Boolean(getVnpayCredentials(env));
    return json({
      enabled,
      channels: enabled ? vnpayChannels : [],
      environment: "sandbox",
      message: enabled
        ? "VNPAY Sandbox đã được cấu hình."
        : "VNPAY Sandbox chưa sẵn sàng; cần thông tin merchant và IPN HTTPS hợp lệ."
    });
  }

  if (path === "/api/payments/vnpay/ipn" && method === "GET") {
    return handleVnpayCallback(request, env);
  }

  if (path === "/api/payments/vnpay/return" && method === "POST") {
    await checkRateLimit(request, env, "vnpay:return", null, [60, 60], "Vui lòng thử lại sau.");
    const body = await readJson(request, 12288);
    const orderId = Number(body.order_id);
    if (!Number.isSafeInteger(orderId) || orderId < 1 || typeof body.query !== "string" || body.query.length > 8192) {
      fail(400, "Dữ liệu trả về không hợp lệ.");
    }
    return handleVnpayCallback(request, env, { orderId, query: body.query });
  }

  if (path === "/api/payments/vnpay/create" && method === "POST") {
    const user = await authenticate(request, env);
    await checkRateLimit(
      request,
      env,
      "vnpay:create",
      String(user.id),
      [10, 4],
      "Đã vượt giới hạn tạo giao dịch VNPAY. Vui lòng thử lại sau."
    );
    return json(await createVnpayPayment(request, env, user, await readJson(request, 4096)), 201);
  }

  if (path === "/api/demo/checkout-config" && method === "GET") {
    return json({
      enabled: env.DEMO_CHECKOUT_MODE === "true",
      shipping_methods: Object.entries(demoShippingMethods).map(([id, method]) => ({
        id,
        ...method
      }))
    });
  }

  if ((path === "/api/products" || path === "/api/products/") && method === "GET") {
    const rows = await env.DB.prepare("SELECT * FROM products WHERE is_active = 1 ORDER BY id")
      .all<ProductRow>();
    return json(rows.results.map(publicProduct));
  }

  if (path === "/api/auth/register" && method === "POST") {
    const body = await readJson(request);
    const { email, normalized } = normalizedEmail(body.email);
    const fullName = requiredString(body, "full_name", 2, 150, "Họ và tên");
    const password = passwordString(body, "password", 8, "Mật khẩu");
    const phone = optionalString(body, "phone", 20, "Số điện thoại");
    await checkAuthRateLimit(request, env, normalized, "register");
    const existing = await env.DB.prepare("SELECT id FROM users WHERE email_normalized = ?")
      .bind(normalized).first<{ id: number }>();
    if (existing) fail(400, "Email đã được đăng ký.");
    const passwordHash = await hashPassword(password);
    try {
      const created = await env.DB.prepare(`INSERT INTO users (
        full_name, email, email_normalized, password_hash, phone, address, role, created_at
      ) VALUES (?, ?, ?, ?, ?, NULL, 'customer', ?) RETURNING id`)
        .bind(fullName, email, normalized, passwordHash, phone, new Date().toISOString())
        .first<{ id: number }>();
      if (!created) fail(500, "Không thể tạo tài khoản.");
      return json({ message: "Đăng ký thành công", user_id: created.id }, 201);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (String(error).includes("UNIQUE constraint failed: users.email_normalized")) {
        fail(400, "Email đã được đăng ký.");
      }
      throw error;
    }
  }

  if ((path === "/api/auth/login" || path === "/api/auth/token") && method === "POST") {
    let body: Record<string, unknown>;
    if (path.endsWith("/token")) {
      const form = await request.formData();
      body = { email: form.get("username"), password: form.get("password") };
    } else {
      body = await readJson(request);
    }
    const { normalized } = normalizedEmail(body.email);
    const password = passwordString(body, "password", 1, "Mật khẩu");
    await checkAuthRateLimit(request, env, normalized, "login");
    const user = await env.DB.prepare("SELECT * FROM users WHERE email_normalized = ?")
      .bind(normalized).first<UserRow>();
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      fail(401, "Email hoặc mật khẩu không đúng.");
    }
    const accessToken = await createAccessToken(user.id, env.SECRET_KEY, user.session_version ?? 0);
    return json({
      access_token: accessToken,
      token_type: "bearer",
      ...(path.endsWith("/login") ? { user: userResponse(user) } : {})
    });
  }

  if (path === "/api/auth/reset-legacy-password" && method === "POST") {
    const body = await readJson(request);
    const { normalized } = normalizedEmail(body.email);
    await checkRateLimit(
      request,
      env,
      "auth:password-reset",
      normalized,
      [10, 5],
      "Quá nhiều yêu cầu khôi phục mật khẩu. Vui lòng thử lại sau một phút."
    );
    const token = requiredString(body, "token", 32, 256, "Mã khôi phục");
    const newPassword = passwordString(body, "new_password", 8, "Mật khẩu mới");
    const tokenHash = await hashResetToken(token);
    const now = Date.now();
    const usedAt = new Date(now).toISOString();
    const reset = await env.DB.prepare(`SELECT t.token_hash FROM password_reset_tokens t
      JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = ? AND u.email_normalized = ? AND t.used_at IS NULL AND t.expires_at > ?`)
      .bind(tokenHash, normalized, now).first<{ token_hash: string }>();
    if (!reset) fail(400, "Mã khôi phục không hợp lệ, đã dùng hoặc hết hạn.");
    const passwordHash = await hashPassword(newPassword);
    const results = await env.DB.batch([
      env.DB.prepare(`UPDATE password_reset_tokens SET used_at = ?
        WHERE token_hash = ?
          AND user_id = (SELECT id FROM users WHERE email_normalized = ?)
          AND used_at IS NULL AND expires_at > ?`)
        .bind(usedAt, tokenHash, normalized, now),
      env.DB.prepare(`UPDATE users SET password_hash = ?, session_version = session_version + 1
        WHERE email_normalized = ?
          AND id = (SELECT user_id FROM password_reset_tokens WHERE token_hash = ? AND used_at = ?)
          AND changes() = 1`)
        .bind(passwordHash, normalized, tokenHash, usedAt)
    ]);
    if (Number(results[0].meta.changes) !== 1 || Number(results[1].meta.changes) !== 1) {
      fail(400, "Mã khôi phục không hợp lệ, đã dùng hoặc hết hạn.");
    }
    return json({ message: "Đặt lại mật khẩu thành công. Hãy đăng nhập bằng mật khẩu mới." });
  }

  if (path === "/api/auth/me" && method === "GET") {
    return json(userResponse(await authenticate(request, env)));
  }

  if (path === "/api/auth/logout" && method === "POST") {
    const user = await authenticate(request, env);
    const result = await env.DB.prepare(`UPDATE users
      SET session_version = session_version + 1
      WHERE id = ? AND session_version = ?`)
      .bind(user.id, user.session_version ?? 0).run();
    if (Number(result.meta.changes) !== 1) {
      fail(409, "Phiên đăng nhập đã thay đổi. Vui lòng tải lại trang.");
    }
    return json({ message: "Đăng xuất thành công." });
  }

  if (path === "/api/auth/me" && method === "PUT") {
    const user = await authenticate(request, env);
    await checkRateLimit(
      request,
      env,
      "auth:profile-update",
      String(user.id),
      [30, 10],
      "Quá nhiều yêu cầu cập nhật hồ sơ. Vui lòng thử lại sau một phút."
    );
    const body = await readJson(request);
    const fullName = requiredString(body, "full_name", 2, 150, "Họ và tên");
    const phone = optionalString(body, "phone", 20, "Số điện thoại");
    const address = optionalString(body, "address", 1000, "Địa chỉ");
    await env.DB.prepare("UPDATE users SET full_name = ?, phone = ?, address = ? WHERE id = ?")
      .bind(fullName, phone, address, user.id).run();
    return json(userResponse({
      ...user,
      full_name: fullName,
      phone,
      address
    }));
  }

  if (path === "/api/auth/password" && method === "PATCH") {
    const user = await authenticate(request, env);
    await checkRateLimit(
      request,
      env,
      "auth:password-change",
      String(user.id),
      [15, 8],
      "Quá nhiều yêu cầu đổi mật khẩu. Vui lòng thử lại sau một phút."
    );
    const body = await readJson(request);
    const currentPassword = passwordString(body, "current_password", 1, "Mật khẩu hiện tại");
    const newPassword = passwordString(body, "new_password", 8, "Mật khẩu mới");
    if (!(await verifyPassword(currentPassword, user.password_hash))) fail(400, "Mật khẩu hiện tại không đúng.");
    if (newPassword === currentPassword) fail(400, "Mật khẩu mới phải khác mật khẩu hiện tại.");
    const result = await env.DB.prepare(`UPDATE users
      SET password_hash = ?, session_version = session_version + 1
      WHERE id = ? AND session_version = ?`)
      .bind(await hashPassword(newPassword), user.id, user.session_version ?? 0).run();
    if (Number(result.meta.changes) !== 1) {
      fail(409, "Phiên đăng nhập đã thay đổi. Vui lòng đăng nhập lại.");
    }
    return json({ message: "Đổi mật khẩu thành công. Hãy đăng nhập lại bằng mật khẩu mới." });
  }

  if (path === "/api/orders/checkout/pending" && method === "GET") {
    const user = await authenticate(request, env);
    await checkRateLimit(request, env, "orders:read", String(user.id), [120, 60], "Vui lòng thử lại sau.");
    const rawBasket = url.searchParams.get("items");
    if (!rawBasket) return json({order_id:null});
    let items: unknown;
    try { items = JSON.parse(rawBasket); } catch { fail(422,"Giỏ hàng không hợp lệ."); }
    const basket = normalizeBasket(items);
    const pending = await env.DB.prepare(pendingBasketQuery).bind(user.id,basket.length,JSON.stringify(basket)).first<{id:number}>();
    return json({ order_id: pending?.id ?? null });
  }

  if (path === "/api/orders" || path === "/api/orders/") {
    const user = await authenticate(request, env);
    if (method === "POST") {
      const key = request.headers.get("Idempotency-Key") || "";
      const replay = /^[\w.:-]{8,128}$/.test(key) && await env.DB.prepare(
        "SELECT id FROM orders WHERE checkout_key = ? AND user_id = ?"
      ).bind(`${user.id}:${key}`, user.id).first();
      await checkRateLimit(request, env, replay ? "orders:replay" : "orders:create", String(user.id),
        replay ? [120, 60] : [30, 10], replay ? "Đã vượt giới hạn tra cứu đơn hàng." : "Đã vượt giới hạn tạo đơn hàng.");
      const order = await createOrder(request, env, user, await readJson(request));
      return json(order, order.resume_required ? 409 : 201);
    }
    if (method === "GET") {
      await checkRateLimit(
        request,
        env,
        "orders:read",
        String(user.id),
        [120, 60],
        "Đã vượt giới hạn tra cứu đơn hàng. Vui lòng thử lại sau một phút."
      );
      return json(await listOrders(url, env, user, false));
    }
  }

  const customerCancel = /^\/api\/orders\/(\d+)\/cancel$/.exec(path);
  if (customerCancel && method === "PATCH") {
    const user = await authenticate(request, env);
    await checkRateLimit(
      request,
      env,
      "orders:cancel",
      String(user.id),
      [30, 10],
      "Đã vượt giới hạn hủy đơn hàng. Vui lòng thử lại sau một phút."
    );
    const body = await readJson(request);
    return json(await cancelOrder(
      env,
      integer(Number(customerCancel[1]), 1, Number.MAX_SAFE_INTEGER, "order_id"),
      user,
      optionalString(body, "reason", 500, "Lý do hủy")
    ));
  }

  const adminSummary = path === "/api/orders/admin/summary";
  if (adminSummary && method === "GET") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, false);
    const rows = await env.DB.prepare("SELECT status, COUNT(*) AS count FROM orders GROUP BY status").all<{ status: string; count: number }>();
    const counts = new Map(rows.results.map(row => [row.status, Number(row.count)]));
    const revenue = await env.DB.prepare("SELECT COALESCE(SUM(total_amount), 0) AS total FROM orders WHERE status != 'cancelled' AND payment_status = 'paid'")
      .first<{ total: number }>();
    return json({
      total_orders: [...counts.values()].reduce((sum, count) => sum + count, 0),
      pending_orders: counts.get("pending") || 0,
      active_orders: ["confirmed", "preparing", "shipping"].reduce((sum, status) => sum + (counts.get(status) || 0), 0),
      delivered_orders: counts.get("delivered") || 0,
      revenue_total: Number(revenue?.total || 0)
    });
  }

  if (path === "/api/orders/admin/all" && method === "GET") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, false);
    return json(await listOrders(url, env, admin, true));
  }

  const adminTracking = /^\/api\/orders\/admin\/(\d+)\/tracking$/.exec(path);
  if (adminTracking && method === "PATCH") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, true);
    if (env.DEMO_CHECKOUT_MODE !== "true") fail(404, "Không tìm thấy API.");
    const orderId = integer(Number(adminTracking[1]), 1, Number.MAX_SAFE_INTEGER, "order_id");
    const body = await readJson(request);
    const nextTrackingStatus = body.tracking_status;
    if (
      typeof nextTrackingStatus !== "string" ||
      !demoTrackingStatuses.includes(nextTrackingStatus as DemoTrackingStatus)
    ) {
      fail(422, "Trạng thái tracking không hợp lệ.");
    }
    const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?")
      .bind(orderId).first<OrderRow>();
    if (!order || !order.demo_checkout || !order.virtual_tracking_code) {
      fail(404, "Không tìm thấy đơn hàng demo.");
    }
    if (order.status === "cancelled") fail(400, "Không thể cập nhật tracking cho đơn đã hủy.");
    const currentTrackingStatus = order.tracking_status;
    if (!currentTrackingStatus) {
      fail(409, "Đơn hàng chưa có trạng thái tracking đã được nâng cấp.");
    }
    if (nextTrackingStatus === currentTrackingStatus) {
      return json({
        message: "Trạng thái tracking không thay đổi",
        order_id: orderId,
        tracking_status: nextTrackingStatus,
        tracking_timestamps: trackingTimestamps(order),
        status_history: await orderStatusHistory(env, orderId)
      });
    }
    if (!demoTrackingTransitions[currentTrackingStatus].includes(nextTrackingStatus as DemoTrackingStatus)) {
      fail(400, "Chỉ được chuyển tracking sang trạng thái kế tiếp.");
    }
    const nextOrderStatus = demoTrackingOrderStatuses[nextTrackingStatus as DemoTrackingStatus];
    const result = await transitionOrderStatus(env, order, nextOrderStatus, admin);
    return json({
      message: "Cập nhật tracking demo thành công",
      order_id: orderId,
      status: nextOrderStatus,
      tracking_status: result.tracking_status ?? nextTrackingStatus,
      tracking_timestamps: result.tracking_timestamps,
      status_history: result.status_history
    });
  }

  const adminOrderStatus = /^\/api\/orders\/admin\/(\d+)\/status$/.exec(path);
  if (adminOrderStatus && method === "PATCH") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, true);
    const orderId = integer(Number(adminOrderStatus[1]), 1, Number.MAX_SAFE_INTEGER, "order_id");
    const body = await readJson(request);
    const nextStatus = body.status;
    if (typeof nextStatus !== "string" || !statuses.includes(nextStatus as typeof statuses[number])) {
      fail(422, "Trạng thái đơn hàng không hợp lệ.");
    }
    const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(orderId).first<OrderRow>();
    if (!order) fail(404, "Không tìm thấy đơn hàng.");
    if (nextStatus !== "cancelled") {
      requireCheckoutReady((await checkoutGate(env, orderId)).gate);
    }
    const result = await transitionOrderStatus(env, order, nextStatus, admin);
    return json({
      message: nextStatus === order.status ? "Trạng thái không thay đổi" : "Cập nhật trạng thái thành công",
      order_id: orderId,
      status: result.status,
      tracking_status: result.tracking_status,
      tracking_timestamps: result.tracking_timestamps,
      status_history: result.status_history
    });
  }

  const adminPayment = /^\/api\/orders\/admin\/(\d+)\/payment$/.exec(path);
  if (adminPayment && method === "PATCH") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, true);
    const orderId = integer(Number(adminPayment[1]), 1, Number.MAX_SAFE_INTEGER, "order_id");
    const body = await readJson(request);
    const paymentStatus = body.payment_status;
    if (typeof paymentStatus !== "string" || !paymentStatuses.includes(paymentStatus as typeof paymentStatuses[number])) {
      fail(422, "Trạng thái thanh toán không hợp lệ.");
    }
    const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?")
      .bind(orderId).first<OrderRow>();
    if (!order) fail(404, "Không tìm thấy đơn hàng.");
    if (paymentStatus !== "unpaid") {
      requireCheckoutReady((await checkoutGate(env, orderId)).gate);
    }
    const vnpayTransaction = await env.DB.prepare(
      "SELECT id FROM vnpay_transactions WHERE order_id = ? LIMIT 1"
    ).bind(orderId).first<{ id: number }>();
    if (isStripeOrder(order)) fail(409, "Stripe xác nhận trạng thái thanh toán thẻ.");
    if (order.payment_provider === "vnpay_sandbox" || vnpayTransaction) {
      fail(400, "Trạng thái VNPAY Sandbox chỉ được cập nhật bằng IPN đã xác minh.");
    }
    if (paymentStatus === order.payment_status) {
      return json({
        message: "Trạng thái thanh toán không thay đổi",
        order_id: orderId,
        payment_status: order.payment_status
      });
    }
    if (order.demo_checkout && (order.demo_payment_result || order.demo_payment_brand)) {
      fail(400, "Thanh toán mô phỏng không thể ghi nhận là đã thu tiền hoặc hoàn tiền thật.");
    }
    if (!allowedPaymentTransitions[order.payment_status]?.includes(paymentStatus)) {
      fail(400, "Trạng thái thanh toán chỉ được cập nhật tuần tự.");
    }
    const result = await env.DB.prepare(`UPDATE orders SET payment_status = ?
      WHERE id = ? AND payment_status = ?`)
      .bind(paymentStatus, orderId, order.payment_status).run();
    if (Number(result.meta.changes) !== 1) {
      fail(409, "Trạng thái thanh toán vừa được cập nhật. Tải lại đơn hàng để thử lại.");
    }
    return json({ message: "Cập nhật trạng thái thanh toán thành công", order_id: orderId, payment_status: paymentStatus });
  }

  const adminOrder = /^\/api\/orders\/admin\/(\d+)$/.exec(path);
  if (adminOrder && method === "GET") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, false);
    const order = await getOrder(env, integer(Number(adminOrder[1]), 1, Number.MAX_SAFE_INTEGER, "order_id"), true);
    if (!order) fail(404, "Không tìm thấy đơn hàng.");
    return json({
      ...await orderResponse(env, order, true),
      status_history: await orderStatusHistory(env, order.id)
    });
  }

  if (method === "POST" && path === "/api/orders/tracking/lookup") {
    if (env.DEMO_CHECKOUT_MODE !== "true") fail(404, "Không tìm thấy API.");
    const body = await readJson(request, 1024);
    if (Object.keys(body).some(key => key !== "email" && key !== "tracking_code")) {
      fail(422, "Dữ liệu tra cứu không hợp lệ.");
    }

    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const trackingCode = typeof body.tracking_code === "string"
      ? body.tracking_code.trim().toUpperCase()
      : "";
    const emailIsValid = email.length <= 255 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    const trackingCodeIsValid = /^HDZ-[A-F0-9]{32}$/.test(trackingCode);
    const lookupError = "Không tìm thấy đơn hàng. Kiểm tra email và mã đơn hàng.";
    await checkRateLimit(
      request,
      env,
      "orders:guest-tracking",
      trackingCode || email || "invalid",
      [20, 10],
      "Tra cứu tạm thời không khả dụng. Vui lòng thử lại sau."
    );
    if (!emailIsValid || !trackingCodeIsValid) fail(404, lookupError);

    const order = await env.DB.prepare(`SELECT o.* FROM orders o
      JOIN users u ON u.id = o.user_id
      WHERE o.virtual_tracking_code = ? AND o.demo_checkout = 1
        AND (lower(u.email_normalized) = ?
          OR lower(json_extract(o.shipping_details, '$.email')) = ?)
      LIMIT 1`)
      .bind(trackingCode, email, email)
      .first<OrderRow>();
    if (!order) fail(404, lookupError);

    const checkout = await checkoutGate(env, order.id);
    const simulation = isStripeOrder(order)
      ? await env.DB.prepare("SELECT research_completed_at FROM stripe_card_orders WHERE order_id = ? AND research_only = 1")
        .bind(order.id).first<{ research_completed_at: number | null }>()
      : null;
    return json({
      order_id: order.id,
      virtual_tracking_code: order.virtual_tracking_code,
      order_status: order.status,
      payment_status: order.payment_status,
      payment_method: isStripeOrder(order) ? "stripe_card" : order.payment_method,
      research_payment: simulation
        ? simulation.research_completed_at === null ? "pending" : "completed"
        : null,
      checkout_gate: checkout.gate,
      checkout_denied: checkout.gate === "denied",
      checkout_authentication_status: checkout.authenticationStatus,
      checkout_authentication_method: checkout.authenticationMethod,
      checkout_review_status: checkout.reviewStatus,
      total_amount: order.total_amount,
      created_at: order.created_at,
      tracking_status: order.tracking_status ?? orderTrackingStatuses[order.status] ?? null,
      tracking_timestamps: trackingTimestamps(order)
    });
  }

  if (method === "GET" && path.startsWith("/api/orders/tracking/")) {
    const user = await authenticate(request, env);
    await checkRateLimit(
      request,
      env,
      "orders:read",
      String(user.id),
      [120, 60],
      "Đã vượt giới hạn tra cứu đơn hàng. Vui lòng thử lại sau một phút."
    );
    if (env.DEMO_CHECKOUT_MODE !== "true") fail(404, "Không tìm thấy API.");
    const trackingCode = path.slice("/api/orders/tracking/".length).trim().toUpperCase();
    if (!/^HDZ-[A-F0-9]{32}$/.test(trackingCode)) fail(422, "Mã tracking không hợp lệ.");
    const order = await env.DB.prepare(`SELECT * FROM orders
      WHERE virtual_tracking_code = ? AND user_id = ? AND demo_checkout = 1`)
      .bind(trackingCode, user.id).first<OrderRow>();
    if (!order) fail(404, "Không tìm thấy mã tracking trong tài khoản này.");
    const trackingGate = await checkoutGate(env, order.id);
    requireCheckoutReady(trackingGate.gate);
    if ((isStripeOrder(order) || order.payment_provider === "vnpay_sandbox") && order.payment_status !== "paid") {
      fail(409, "Đơn hàng đang chờ thanh toán.");
    }
    return json({
      order_id: order.id,
      virtual_tracking_code: order.virtual_tracking_code,
      tracking_status: order.tracking_status,
      tracking_timestamps: trackingTimestamps(order),
      order_status: order.status,
      status_history: await orderStatusHistory(env, order.id),
      created_at: order.created_at
    });
  }

  const customerOrder = /^\/api\/orders\/(\d+)$/.exec(path);
  if (customerOrder && method === "GET") {
    const user = await authenticate(request, env);
    await checkRateLimit(
      request,
      env,
      "orders:read",
      String(user.id),
      [120, 60],
      "Đã vượt giới hạn tra cứu đơn hàng. Vui lòng thử lại sau một phút."
    );
    const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
      .bind(integer(Number(customerOrder[1]), 1, Number.MAX_SAFE_INTEGER, "order_id"), user.id)
      .first<OrderRow>();
    if (!order) fail(404, "Không tìm thấy đơn hàng.");
    return json({
      ...await orderResponse(env, order),
      status_history: await orderStatusHistory(env, order.id)
    });
  }

  if (path === "/api/admin/products" && method === "GET") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, false);
    return json(await adminProductList(url, env));
  }

  if (path === "/api/admin/products" && method === "POST") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, true);
    const values = validProductWrite(await readJson(request));
    const duplicate = await env.DB.prepare("SELECT id FROM products WHERE lower(name) = lower(?) AND lower(brand) = lower(?)")
      .bind(values.name, values.brand).first<{ id: number }>();
    if (duplicate) fail(409, "Sản phẩm cùng tên và thương hiệu đã tồn tại.");
    const created = await env.DB.prepare(`INSERT INTO products (
      name, brand, category, description, price, sale_price, image, badge, stock, specifications, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
      .bind(values.name, values.brand, values.category, values.description, values.price, values.sale_price,
        values.image, values.badge, values.stock, values.specifications, values.is_active)
      .first<ProductRow>();
    if (!created) fail(500, "Không thể tạo sản phẩm.");
    return json(publicProduct(created), 201);
  }

  const adminProductMatch = /^\/api\/admin\/products\/(\d+)(?:\/(stock|visibility))?$/.exec(path);
  if (adminProductMatch && ["PUT", "PATCH"].includes(method)) {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, true);
    const productId = integer(Number(adminProductMatch[1]), 1, Number.MAX_SAFE_INTEGER, "product_id");
    const operation = adminProductMatch[2];
    const body = await readJson(request);
    let statement: D1PreparedStatement;
    if (method === "PUT" && !operation) {
      const values = validProductWrite(body);
      const duplicate = await env.DB.prepare("SELECT id FROM products WHERE lower(name) = lower(?) AND lower(brand) = lower(?) AND id != ?")
        .bind(values.name, values.brand, productId).first<{ id: number }>();
      if (duplicate) fail(409, "Sản phẩm cùng tên và thương hiệu đã tồn tại.");
      statement = env.DB.prepare(`UPDATE products SET
        name = ?, brand = ?, category = ?, description = ?, price = ?, sale_price = ?,
        image = ?, badge = ?, stock = ?, specifications = ?, is_active = ?
        WHERE id = ? RETURNING *`)
        .bind(values.name, values.brand, values.category, values.description, values.price, values.sale_price,
          values.image, values.badge, values.stock, values.specifications, values.is_active, productId);
    } else if (method === "PATCH" && operation === "stock") {
      statement = env.DB.prepare("UPDATE products SET stock = ? WHERE id = ? RETURNING *")
        .bind(integer(body.stock, 0, Number.MAX_SAFE_INTEGER, "Tồn kho"), productId);
    } else if (method === "PATCH" && operation === "visibility") {
      if (typeof body.is_active !== "boolean") fail(422, "Trạng thái sản phẩm không hợp lệ.");
      statement = env.DB.prepare("UPDATE products SET is_active = ? WHERE id = ? RETURNING *")
        .bind(body.is_active ? 1 : 0, productId);
    } else {
      fail(405, "Phương thức không được hỗ trợ.");
    }
    const updated = await statement.first<ProductRow>();
    if (!updated) fail(404, "Không tìm thấy sản phẩm.");
    return json(publicProduct(updated));
  }

  const adminCustomers = path === "/api/admin/customers";
  if (adminCustomers && method === "GET") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, false);
    return json(await adminCustomerList(url, env));
  }

  if (path === "/api/admin/fraud-assessments" && method === "GET") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, false);
    const result = await env.DB.prepare(`${adminRiskSource}
      ORDER BY CASE WHEN assessment.review_status = 'pending' THEN 0
        WHEN assessment.authentication_status = 'required' THEN 1 ELSE 2 END,
        assessment.created_at DESC
      LIMIT 100`).all();
    const denials = await env.DB.prepare(`SELECT
        denied.checkout_id, denied.gnn_probability, denied.gnn_model_version, denied.gnn_status,
        denied.risk_score, denied.risk_level, denied.adaptive_decision, denied.reasons_json,
        denied.risk_factors_json, denied.gnn_factors_json, denied.features_json, denied.entities_json,
        denied.inference_ms, denied.graph_neighbors, denied.created_at,
        users.full_name AS customer_name, users.email AS customer_email
      FROM fraud_denials AS denied
      JOIN users ON users.id = denied.user_id
      ORDER BY denied.created_at DESC LIMIT 100`).all();
    return json({ items: result.results, denied_items: denials.results });
  }

  const reclassify = /^\/api\/admin\/fraud-assessments\/(\d+)\/reassess$/.exec(path);
  if (reclassify && method === "POST") {
    const admin = await requireAdmin(request, env);
    const id = integer(Number(reclassify[1]),1,Number.MAX_SAFE_INTEGER,"order_id");
    const [history] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO checkout_policy_history
        (order_id,checkout_id,old_decision,old_method,old_status,old_review,reasons_json,risk_score,new_decision,actor_id)
        SELECT f.order_id,f.checkout_id,f.adaptive_decision,f.authentication_method,f.authentication_status,
               f.review_status,f.reasons_json,f.risk_score,'CHALLENGE',?
        FROM fraud_assessments f JOIN orders o ON o.id=f.order_id JOIN stripe_card_orders s ON s.order_id=o.id
        WHERE f.order_id=? AND f.adaptive_decision='REVIEW' AND f.review_status='pending' AND f.reviewed_at IS NULL
        AND EXISTS (SELECT 1 FROM json_each(f.reasons_json) WHERE value='passkey_unavailable_manual_review')
        AND o.status='pending' AND o.payment_status='unpaid' AND s.research_only=1
        AND s.intent_id IS NULL AND s.research_completed_at IS NULL`).bind(admin.id,id),
      env.DB.prepare(`UPDATE fraud_assessments SET adaptive_decision='CHALLENGE',authentication_method='research_3ds',
        authentication_status='required',review_status='not_required' WHERE order_id=? AND changes()=1`).bind(id)
    ]);
    if (!history.meta.changes) fail(409,"Đơn không đủ điều kiện áp dụng lại chính sách xác thực.");
    return json({order_id:id,decision:"CHALLENGE",authentication_method:"research_3ds"});
  }

  const adminFraudReview = /^\/api\/admin\/fraud-assessments\/(\d+)\/review$/.exec(path);
  if (adminFraudReview && method === "POST") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, true);
    const orderId = integer(Number(adminFraudReview[1]), 1, Number.MAX_SAFE_INTEGER, "order_id");
    const body = await readJson(request);
    const decision = body.decision;
    if (decision !== "approved" && decision !== "rejected") {
      fail(422, "Quyết định kiểm duyệt không hợp lệ.");
    }
    const reason = requiredString(body, "reason", 3, 500, "Lý do kiểm duyệt");
    const assessment = await env.DB.prepare(`SELECT adaptive_decision, review_status, risk_score, gnn_model_version, enforcement_action
      FROM fraud_assessments WHERE order_id = ?`).bind(orderId).first<{
      adaptive_decision: string;
      review_status: string;
      risk_score: number;
      enforcement_action: string | null;
      gnn_model_version: string | null;
    }>();
    if (!assessment) fail(404, "Không tìm thấy đánh giá rủi ro.");
    if (assessment.enforcement_action || assessment.review_status !== "pending" || assessment.adaptive_decision !== "REVIEW") {
      fail(409, "Đánh giá này không còn chờ kiểm duyệt.");
    }
    const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(orderId).first<OrderRow>();
    if (!order) fail(404, "Không tìm thấy đơn hàng.");
    const reviewedAt = new Date().toISOString();
    const details = JSON.stringify({
      decision,
      reason,
      prior_decision: assessment.adaptive_decision,
      risk_score: assessment.risk_score,
      model_version: assessment.gnn_model_version
    });

    if (decision === "rejected" && order.status !== "cancelled") {
      await transitionOrderStatus(env, order, "cancelled", admin, {
        note: `${order.note || ""}\n[Admin review]: ${reason}`.trim()
      });
    }
    const updates = await env.DB.batch([
      env.DB.prepare(`UPDATE fraud_assessments SET
          adaptive_decision = ?, review_status = ?, reviewed_by = ?, reviewed_at = ?
        WHERE order_id = ? AND enforcement_action IS NULL AND adaptive_decision = 'REVIEW' AND review_status = 'pending'`)
        .bind(decision === "approved" ? "ALLOW" : "DENY", decision, admin.id, reviewedAt, orderId),
      env.DB.prepare(`INSERT INTO admin_audit_logs (
          admin_user_id, action, entity_type, entity_id, details_json, created_at
        )
        SELECT ?, ?, 'fraud_assessment', ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM fraud_assessments
          WHERE order_id = ? AND review_status = ? AND reviewed_by = ? AND reviewed_at = ?)`)
        .bind(admin.id, `fraud.review.${decision}`, String(orderId), details, reviewedAt,
          orderId, decision, admin.id, reviewedAt)
    ]);
    if (Number(updates[0].meta.changes) !== 1) {
      fail(409, "Đánh giá vừa được Admin khác xử lý.");
    }
    return json({
      order_id: orderId,
      decision,
      review_status: decision,
      reviewed_at: reviewedAt,
      order_status: decision === "rejected" ? "cancelled" : order.status
    });
  }

  const adminFraudAssessment = /^\/api\/admin\/fraud-assessments\/(\d+)$/.exec(path);
  if (adminFraudAssessment && method === "GET") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, false);
    const orderId = integer(Number(adminFraudAssessment[1]), 1, Number.MAX_SAFE_INTEGER, "order_id");
    const assessment = await env.DB.prepare(`${adminRiskSource} WHERE assessment.order_id = ?`).bind(orderId).first<Record<string, unknown>>();
    if (!assessment) fail(404, "Không tìm thấy đánh giá rủi ro.");
    return json({
      ...assessment,
      reasons: JSON.parse(String(assessment.reasons_json || "[]")),
      risk_factors: JSON.parse(String(assessment.risk_factors_json || "[]")),
      gnn_factors: JSON.parse(String(assessment.gnn_factors_json || "[]")),
      features: JSON.parse(String(assessment.features_json || "{}")),
      entities: JSON.parse(String(assessment.entities_json || "{}"))
    });
  }

  const adminFraudDenial = /^\/api\/admin\/fraud-assessments\/denials\/([a-f0-9]{64})$/.exec(path);
  if (adminFraudDenial && method === "GET") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, false);
    const denied = await env.DB.prepare(`SELECT denied.*, users.full_name AS customer_name,
        users.email AS customer_email
      FROM fraud_denials AS denied
      JOIN users ON users.id = denied.user_id
      WHERE denied.checkout_id = ?`).bind(adminFraudDenial[1]).first<Record<string, unknown>>();
    if (!denied) fail(404, "Không tìm thấy giao dịch bị từ chối.");
    return json({
      ...denied,
      reasons: JSON.parse(String(denied.reasons_json || "[]")),
      risk_factors: JSON.parse(String(denied.risk_factors_json || "[]")),
      gnn_factors: JSON.parse(String(denied.gnn_factors_json || "[]")),
      features: JSON.parse(String(denied.features_json || "{}")),
      entities: JSON.parse(String(denied.entities_json || "{}"))
    });
  }

  if (path === "/api/admin/audit-logs" && method === "GET") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, false);
    const logs = await env.DB.prepare(`SELECT audit.id, audit.action, audit.entity_type, audit.entity_id,
        audit.details_json, audit.created_at, users.full_name AS admin_name, users.email AS admin_email
      FROM admin_audit_logs AS audit
      JOIN users ON users.id = audit.admin_user_id
      ORDER BY audit.created_at DESC, audit.id DESC LIMIT 100`).all();
    return json({ items: logs.results });
  }

  if (path === "/api/admin/analytics" && method === "GET") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, false);
    const range = url.searchParams.get("range") || "24h";
    if (!["24h", "7d", "90d"].includes(range)) fail(422, "Khoảng thời gian phân tích không hợp lệ.");
    const cursor = url.searchParams.get("cursor");
    if (cursor && (cursor.length > 4096 || !/^[\w+/=-]+$/.test(cursor))) {
      fail(422, "Con trỏ phân trang không hợp lệ.");
    }
    const now = Date.now();
    if (env.ANALYTICS_MODE === "demo") {
      const demoBucket = await createSyntheticAnalyticsBucket(now);
      return json(await buildAnalyticsReport(
        { ...env, ANALYTICS_BUCKET: demoBucket },
        range,
        cursor,
        now
      ));
    }
    if (!env.ANALYTICS_BUCKET) fail(503, "Kho lưu trữ phân tích chưa được cấu hình.");
    const report = await buildAnalyticsReport(
      env,
      range,
      cursor,
      now
    );
    return json(report);
  }

  const adminCustomer = /^\/api\/admin\/customers\/(\d+)$/.exec(path);
  if (adminCustomer && method === "GET") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, false);
    return json(await adminCustomerDetail(env, integer(Number(adminCustomer[1]), 1, Number.MAX_SAFE_INTEGER, "customer_id")));
  }
  if (adminCustomer && method === "PATCH") {
    const admin = await requireAdmin(request, env);
    await checkAdminRateLimit(request, env, admin, true);
    const customerId = integer(Number(adminCustomer[1]), 1, Number.MAX_SAFE_INTEGER, "customer_id");
    const body = await readJson(request);
    const fullName = requiredString(body, "full_name", 2, 150, "Họ và tên");
    const phone = optionalString(body, "phone", 20, "Số điện thoại");
    const address = optionalString(body, "address", 1000, "Địa chỉ");
    const updated = await env.DB.prepare(`UPDATE users SET full_name = ?, phone = ?, address = ?
      WHERE id = ? AND role = 'customer' RETURNING id, full_name, email, phone, address, created_at`)
      .bind(fullName, phone, address, customerId).first<Record<string, unknown>>();
    if (!updated) fail(404, "Không tìm thấy khách hàng.");
    const count = await env.DB.prepare("SELECT COUNT(*) AS order_count FROM orders WHERE user_id = ?")
      .bind(customerId).first<{ order_count: number }>();
    return json({ ...updated, order_count: Number(count?.order_count || 0) });
  }

  if (path === "/api/analytics/events" && method === "POST") {
    if (env.ANALYTICS_MODE === "demo") {
      fail(409, "Chế độ Demo chỉ hiển thị dữ liệu tổng hợp và không lưu sự kiện khách truy cập.");
    }
    const body = await readJson(request, 4096);
    if (body.consent !== true) fail(403, "Cần đồng ý phân tích trước khi gửi sự kiện.");
    let event;
    try {
      event = await createAnalyticsEvent(body);
    } catch (error) {
      if (error instanceof TypeError) fail(422, "Sự kiện phân tích không hợp lệ.");
      throw error;
    }
    await checkRateLimit(
      request,
      env,
      "analytics",
      event.anonymous_id,
      [120, 100],
      "Đã vượt giới hạn gửi sự kiện. Vui lòng thử lại sau."
    );
    if (!env.ANALYTICS_BUCKET) fail(503, "Kho lưu trữ phân tích chưa được cấu hình.");
    try {
      await writeAnalyticsEvent(env.ANALYTICS_BUCKET, event);
    } catch (error) {
      console.error("Analytics event storage failed", JSON.stringify({
        errorName: error instanceof Error ? error.name : "UnknownError"
      }));
      fail(503, "Không thể lưu sự kiện phân tích lúc này.");
    }
    return json({ accepted: true }, 202);
  }

  if (path === "/api/chatbot/status" && method === "GET") {
    const configured = isAiConfigured(env);
    return json({
      available: true,
      chat_available: true,
      ai_configured: configured,
      model_access_verified: false,
      mode: configured ? "ai_unverified" : "fallback",
      message: configured
        ? "Workers AI đã được cấu hình nhưng quyền truy cập model trên tài khoản chưa xác minh; nếu không khả dụng, chatbot sẽ dùng FAQ và tìm kiếm D1."
        : "Chưa kết nối AI, đang dùng tìm kiếm và FAQ."
    });
  }

  if (path === "/api/chatbot/chat" && method === "POST") {
    return json(await handleChatbotMessage(request, env));
  }

  if (path === "/api/chatbot/order-lookup" && method === "POST") {
    const user = await authenticate(request, env);
    await checkRateLimit(
      request,
      env,
      "chatbot:order-lookup",
      String(user.id),
      [30, 10],
      "Quá nhiều yêu cầu tra cứu đơn hàng. Vui lòng thử lại sau một phút."
    );
    const body = await readJson(request);
    const orderId = integer(body.order_id, 1, Number.MAX_SAFE_INTEGER, "order_id");
    const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
      .bind(orderId, user.id).first<OrderRow>();
    if (!order) fail(404, "Không tìm thấy đơn hàng của tài khoản này.");
    const items = await orderItems(env, order.id);
    return json({
      order_id: order.id,
      status: order.status,
      payment_status: order.payment_status,
      payment_method: isStripeOrder(order) ? "stripe_card" : order.payment_provider === "vnpay_sandbox"
        ? "vnpay"
        : order.payment_method,
      total_amount: order.total_amount,
      items
    });
  }

  fail(404, "Không tìm thấy API.");
}

function corsHeaders(request: Request, env: Env): Headers {
  const headers = new Headers();
  const origin = request.headers.get("Origin");
  const allowedOrigins = env.CORS_ORIGINS.split(",").map(value => value.trim()).filter(Boolean);
  if (origin && allowedOrigins.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
    headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key, X-Device-ID");
    headers.set("Access-Control-Max-Age", "600");
    headers.set("Access-Control-Expose-Headers", "Retry-After");
  }
  return headers;
}

function isCheckoutWriteRequest(request: Request): boolean {
  const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  if (path === "/api/payments/vnpay/ipn") return method === "GET";
  if (method === "POST" && (
    path === "/api/payments/card/webhook" ||
    path === "/api/payments/vnpay/create" ||
    path === "/api/payments/vnpay/return" ||
    /^\/api\/payments\/card\/(prepare|confirm|finish|check|research|research-start)$/.test(path) ||
    path === "/api/orders" ||
    /^\/api\/admin\/fraud-assessments\/\d+\/(reassess|review)$/.test(path)
  )) return true;
  return method === "PATCH" && (
    /^\/api\/orders\/\d+\/cancel$/.test(path) ||
    /^\/api\/orders\/admin\/\d+\/(tracking|status|payment)$/.test(path)
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(request, env);
    const origin = request.headers.get("Origin");
    if (origin && !cors.has("Access-Control-Allow-Origin")) {
      return json({ detail: "Origin không được phép." }, 403);
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    const probe = new URL(request.url);
    if (request.method === "GET" && probe.origin === devWorkerOrigin &&
        probe.pathname === "/api/dev/checkout-freeze") {
      return Response.json({ freeze: env.CHECKOUT_WRITE_FREEZE, nonce: probe.searchParams.get("nonce") },
        { headers: { "Cache-Control": "no-store" } });
    }
    if (env.CHECKOUT_WRITE_FREEZE === "true" && isCheckoutWriteRequest(request)) {
      return json({ detail: "Thanh toán tạm thời gián đoạn để bảo trì dữ liệu." }, 503, cors);
    }
    if (!env.SECRET_KEY || env.SECRET_KEY.length < 32) {
      return json({ detail: "Backend chưa được cấu hình an toàn." }, 503, cors);
    }

    try {
      const response = await dispatch(request, env);
      const headers = new Headers(response.headers);
      cors.forEach((value, key) => headers.set(key, value));
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Cache-Control", "no-store");
      return new Response(response.body, { status: response.status, headers });
    } catch (error) {
      if (error instanceof WalletError) return json({detail:error.message,code:error.code,field:error.field},error.status,cors);
      const status = error instanceof ApiError ? error.status : error instanceof StripeUnavailable ? 502 : 500;
      const detail = error instanceof ApiError || error instanceof StripeUnavailable ? error.message : "Lỗi máy chủ nội bộ.";
      if (status >= 500) {
        const stack = error instanceof Error && error.stack
          ? error.stack.split("\n").slice(1, 9)
          : [];
        console.error("API request failed", JSON.stringify({
          method: request.method,
          path: new URL(request.url).pathname,
          errorName: error instanceof Error ? error.name : "UnknownError",
          ...(error instanceof Error && error.name === "NotSupportedError"
            ? { errorMessage: error.message.slice(0, 160) }
            : {}),
          stack
        }));
      }
      const errorHeaders = new Headers(cors);
      if (status === 429) errorHeaders.set("Retry-After", String(error instanceof ApiError ? error.retryAfter ?? 60 : 60));
      return json({ detail }, status, errorHeaders);
    }
  }
};
