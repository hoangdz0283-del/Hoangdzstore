export const VNPAY_SANDBOX_PAYMENT_URL =
  "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html";

export type VnpayParameters = Record<string, string>;
export type VnpayPaymentState =
  | "PAYMENT_PENDING"
  | "PAYMENT_AUTH_FAILED"
  | "PAYMENT_FAILED"
  | "PAYMENT_CANCELLED"
  | "PAYMENT_EXPIRED"
  | "PAYMENT_PROCESSING"
  | "PAYMENT_SUCCEEDED"
  | "UNDER_REVIEW"
  | "UNKNOWN";

export function classifyVnpayResult(
  responseCode: string,
  transactionStatus: string
): { state: VnpayPaymentState; transactionStatus: "PAID" | "FAILED" | "PENDING" | "REVIEW"; captured: boolean } {
  if (responseCode === "00" && transactionStatus === "00") {
    return { state: "PAYMENT_SUCCEEDED", transactionStatus: "PAID", captured: true };
  }
  if (responseCode === "07" && transactionStatus === "07") {
    return { state: "UNDER_REVIEW", transactionStatus: "REVIEW", captured: true };
  }
  if (responseCode === "07" || transactionStatus === "07" || (transactionStatus === "00" && responseCode !== "00")) {
    return { state: "UNKNOWN", transactionStatus: "REVIEW", captured: false };
  }
  if (responseCode === "24") {
    return { state: "PAYMENT_CANCELLED", transactionStatus: "FAILED", captured: false };
  }
  if (responseCode === "11") {
    return { state: "PAYMENT_EXPIRED", transactionStatus: "FAILED", captured: false };
  }
  if (["10", "13", "79"].includes(responseCode)) {
    return { state: "PAYMENT_AUTH_FAILED", transactionStatus: "FAILED", captured: false };
  }
  if (responseCode === "00" && transactionStatus === "01") {
    return { state: "PAYMENT_PROCESSING", transactionStatus: "PENDING", captured: false };
  }
  if (responseCode === "00" || transactionStatus === "00") {
    return { state: "UNKNOWN", transactionStatus: "REVIEW", captured: false };
  }
  return { state: "PAYMENT_FAILED", transactionStatus: "FAILED", captured: false };
}

function encodeVnpayValue(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*~]/g, character =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");
}

function signaturePayload(parameters: VnpayParameters): string {
  return Object.keys(parameters)
    .filter(key => key.startsWith("vnp_") && key !== "vnp_SecureHash" &&
      key !== "vnp_SecureHashType")
    .sort()
    .map(key => `${encodeVnpayValue(key)}=${encodeVnpayValue(parameters[key])}`)
    .join("&");
}

function constantTimeHexEqual(left: string, right: string): boolean {
  if (!/^[\da-f]{128}$/i.test(left) || !/^[\da-f]{128}$/i.test(right)) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.toLowerCase().charCodeAt(index) ^ right.toLowerCase().charCodeAt(index);
  }
  return difference === 0;
}

export async function createVnpaySignature(
  parameters: VnpayParameters,
  hashSecret: string
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(hashSecret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(signaturePayload(parameters))
  );
  return [...new Uint8Array(signature)]
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function createVnpayPaymentUrl(
  parameters: VnpayParameters,
  hashSecret: string
): Promise<string> {
  const secureHash = await createVnpaySignature(parameters, hashSecret);
  const query = Object.keys(parameters)
    .sort()
    .map(key => `${encodeVnpayValue(key)}=${encodeVnpayValue(parameters[key])}`)
    .join("&");
  return `${VNPAY_SANDBOX_PAYMENT_URL}?${query}&vnp_SecureHash=${secureHash}`;
}

export async function verifyVnpaySignature(
  parameters: VnpayParameters,
  hashSecret: string
): Promise<boolean> {
  const supplied = parameters.vnp_SecureHash || "";
  const expected = await createVnpaySignature(parameters, hashSecret);
  return constantTimeHexEqual(supplied, expected);
}

export function readVnpayParameters(searchParams: URLSearchParams): VnpayParameters | null {
  const parameters: VnpayParameters = {};
  for (const [key, value] of searchParams) {
    if (!key.startsWith("vnp_") || Object.prototype.hasOwnProperty.call(parameters, key)) {
      return null;
    }
    parameters[key] = value;
  }
  return parameters;
}
