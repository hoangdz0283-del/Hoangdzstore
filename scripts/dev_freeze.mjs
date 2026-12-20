import { randomUUID } from "node:crypto";
import { requireZeroCostConfirmation } from "./dev_remote_safety.mjs";

export async function verifyDevFreeze(expected, transport = fetch) {
  requireZeroCostConfirmation("DEV Worker freeze verification");
  const nonce = randomUUID();
  const url = new URL("https://hoangdz-store-api-dev.hoangdz0283.workers.dev/api/dev/checkout-freeze");
  url.searchParams.set("nonce", nonce);
  const response = await transport(url, {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000)
  });
  if (response.status !== 200 || response.redirected) throw new Error("DEV freeze probe failed.");
  const state = await response.json();
  if (state.nonce !== nonce || state.freeze !== String(expected)) {
    throw new Error("DEV Worker checkout freeze mismatch or stale response. Stop and inspect DEV.");
  }
}
