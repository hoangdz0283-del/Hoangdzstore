import { describe, expect, it } from "vitest";
import {
  classifyVnpayResult,
  createVnpaySignature,
  readVnpayParameters,
  verifyVnpaySignature
} from "../workers/vnpay";

describe("VNPAY response handling", () => {
  it("verifies signed parameters and rejects tampering or duplicate callback fields", async () => {
    const secret = "test-only-vnpay-hash-secret";
    const parameters = {
      vnp_Amount: "1000000",
      vnp_Command: "pay",
      vnp_OrderInfo: "Thanh toan don hang",
      vnp_TmnCode: "TEST0001",
      vnp_TxnRef: "HDZ1ABCDEF012345",
      vnp_Version: "2.1.0"
    };
    const signature = await createVnpaySignature(parameters, secret);
    expect(await verifyVnpaySignature({ ...parameters, vnp_SecureHash: signature }, secret)).toBe(true);
    expect(await verifyVnpaySignature({
      ...parameters,
      vnp_Amount: "1000001",
      vnp_SecureHash: signature
    }, secret)).toBe(false);
    expect(readVnpayParameters(new URLSearchParams(
      "vnp_TxnRef=first&vnp_TxnRef=second"
    ))).toBeNull();
  });

  it.each([
    ["00", "00", "PAYMENT_SUCCEEDED", "PAID", true],
    ["00", "01", "PAYMENT_PROCESSING", "PENDING", false],
    ["07", "07", "UNDER_REVIEW", "REVIEW", true],
    ["24", "00", "UNKNOWN", "REVIEW", false],
    ["51", "07", "UNKNOWN", "REVIEW", false],
    ["10", "02", "PAYMENT_AUTH_FAILED", "FAILED", false],
    ["13", "02", "PAYMENT_AUTH_FAILED", "FAILED", false],
    ["24", "02", "PAYMENT_CANCELLED", "FAILED", false],
    ["11", "02", "PAYMENT_EXPIRED", "FAILED", false],
    ["51", "02", "PAYMENT_FAILED", "FAILED", false]
  ] as const)(
    "classifies VNPAY response %s / transaction %s",
    (responseCode, transactionStatus, state, legacyStatus, captured) => {
      expect(classifyVnpayResult(responseCode, transactionStatus)).toEqual({
        state,
        transactionStatus: legacyStatus,
        captured
      });
    }
  );
});
