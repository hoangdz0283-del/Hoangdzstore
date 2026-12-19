import assert from "node:assert/strict";
import { verifyDevFreeze } from "./dev_freeze.mjs";

const probe = (freeze, stale = false) => async (url, options) => {
  assert.equal(url.origin, "https://hoangdz-store-api-dev.hoangdz0283.workers.dev");
  assert.equal(options.redirect, "error");
  return Response.json({ freeze, nonce: stale ? "old" : url.searchParams.get("nonce") });
};
for (const expected of [true, false]) {
  await verifyDevFreeze(expected, probe(String(expected)));
  await assert.rejects(verifyDevFreeze(expected, probe(String(!expected))), /mismatch/);
  await assert.rejects(verifyDevFreeze(expected, probe(String(expected), true)), /stale/);
  await assert.rejects(verifyDevFreeze(expected, async () => new Response(null, { status: 503 })), /failed/);
  await assert.rejects(verifyDevFreeze(expected, async () => { throw Error("offline"); }), /offline/);
}
