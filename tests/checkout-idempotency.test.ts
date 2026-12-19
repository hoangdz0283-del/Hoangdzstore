import { describe, expect, it, vi } from "vitest";

interface CheckoutIdempotencyApi {
  getKey(userId: number): string;
  getOrderId(userId: number): number | null;
  setOrderId(userId: number, orderId: number): void;
  getPaymentKey(userId: number, orderId: number): string;
  clearPaymentKey(userId: number, orderId: number): void;
  clear(userId: number): void;
}

interface CheckoutWindow {
  crypto: { randomUUID(): string };
  localStorage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
  };
  HOANGDZCheckoutIdempotency?: CheckoutIdempotencyApi;
}

describe("checkout attempt identifiers", () => {
  it("reuses a user-scoped key across tabs and clears it only when requested", async () => {
    const storage = new Map<string, string>();
    let sequence = 0;
    const createWindow = (): CheckoutWindow => ({
      crypto: { randomUUID: () => `checkout-attempt-${++sequence}` },
      localStorage: {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key)
      }
    });
    const windowObject = createWindow();
    vi.stubGlobal("window", windowObject);

    try {
      // @ts-expect-error This browser script is imported only for its mocked-window side effect.
      await import("../js/checkout-idempotency.js?tab=first");
      const helper = windowObject.HOANGDZCheckoutIdempotency!;
      const firstKey = helper.getKey(7);
      expect(helper.getKey(7)).toBe(firstKey);
      expect(helper.getKey(8)).not.toBe(firstKey);
      expect(() => helper.getKey(0))
        .toThrow("A signed-in user is required for checkout.");
      expect(helper.getOrderId(7)).toBeNull();
      helper.setOrderId(7, 42);
      expect(helper.getOrderId(7)).toBe(42);
      const paymentKey = helper.getPaymentKey(7, 42);
      expect(helper.getPaymentKey(7, 42)).toBe(paymentKey);
      expect(() => helper.getPaymentKey(7, 0))
        .toThrow("A valid order is required for payment.");

      const reopenedTab = createWindow();
      vi.stubGlobal("window", reopenedTab);
      // @ts-expect-error This browser script is imported only for its mocked-window side effect.
      await import("../js/checkout-idempotency.js?tab=reopened");
      const reopenedHelper = reopenedTab.HOANGDZCheckoutIdempotency!;
      expect(reopenedHelper.getKey(7)).toBe(firstKey);
      expect(reopenedHelper.getOrderId(7)).toBe(42);
      expect(reopenedHelper.getPaymentKey(7, 42)).toBe(paymentKey);

      reopenedHelper.clearPaymentKey(7, 42);
      expect(reopenedHelper.getPaymentKey(7, 42)).not.toBe(paymentKey);
      reopenedHelper.clear(7);
      expect(reopenedHelper.getOrderId(7)).toBeNull();
      expect(reopenedHelper.getKey(7)).not.toBe(firstKey);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
