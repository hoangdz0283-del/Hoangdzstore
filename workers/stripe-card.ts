import { hmacHex } from "./security";

export interface StripeConfig {
  STRIPE_ENABLED?: string;
  STRIPE_PUBLISHABLE_KEY?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
}

export function cardEnabled(env: StripeConfig): boolean {
  return Boolean((env.STRIPE_ENABLED === undefined || String(env.STRIPE_ENABLED).toLowerCase() === "true") && env.STRIPE_SECRET_KEY?.startsWith("sk_test_") &&
    env.STRIPE_PUBLISHABLE_KEY?.startsWith("pk_test_") && env.STRIPE_WEBHOOK_SECRET?.startsWith("whsec_"));
}

export interface CardIntent {
  id: string;
  livemode: boolean;
  amount: number;
  amount_received: number;
  currency: string;
  status: string;
  client_secret: string;
  metadata: { order_id?: string; store_customer_id?: string };
  last_payment_error?: {
    code?: string;
    decline_code?: string;
    payment_method?: { id?: string };
  };
}

export class StripeUnavailable extends Error {}

export async function stripeIntent(env: StripeConfig, path: string, fields?: Record<string, string>, key?: string): Promise<CardIntent> {
  let response: Response;
  try {
    response = await fetch("https://api.stripe.com/v1/payment_intents" + path, {
      method: fields ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + env.STRIPE_SECRET_KEY,
        "Stripe-Version": "2024-06-20",
        ...(fields ? {"Content-Type": "application/x-www-form-urlencoded"} : {}),
        ...(key ? { "Idempotency-Key": key } : {})
      },
      body: fields ? new URLSearchParams(fields) : undefined,
      signal: AbortSignal.timeout(12000)
    });
  } catch {
    throw new StripeUnavailable("Không thể kết nối Stripe Sandbox. Hãy kiểm tra lại trạng thái đơn.");
  }
  const data = await response.json() as CardIntent & { error?: { code?: string; param?: string; payment_intent?: CardIntent } };
  const intent = response.ok ? data : data.error?.payment_intent;
  if (!intent || intent.livemode !== false || !/^pi_[A-Za-z0-9]+$/.test(intent.id)) {
    const safeLabel = (value?: string) => value && /^[a-z_]{1,64}$/.test(value) ? value : undefined;
    console.warn("Stripe Sandbox response", response.status, safeLabel(data.error?.code), safeLabel(data.error?.param));
    throw new StripeUnavailable("Stripe Sandbox chưa thể xử lý yêu cầu. Giỏ hàng được giữ lại.");
  }
  return intent;
}

export async function validStripeSignature(payload: string, header: string, secret: string): Promise<boolean> {
  const parts = header.split(",");
  const timestamp = parts.find(part => /^t=\d+$/.test(part))?.slice(2);
  if (!timestamp || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = await hmacHex(timestamp + "." + payload, secret);
  return parts.some(part => {
    if (!/^v1=[a-f0-9]{64}$/.test(part)) return false;
    let difference = 0;
    for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ part.charCodeAt(i + 3);
    return difference === 0;
  });
}
