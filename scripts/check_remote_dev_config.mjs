import { readFileSync } from "node:fs";
import { devUrlPlaceholder, getRemoteDevConfigError, hasPublicRiskDns } from "./dev_remote_safety.mjs";
const configText = readFileSync(new URL("../wrangler.remote-dev.draft.jsonc", import.meta.url), "utf8");
const config = JSON.parse(configText.replace(/^\s*\/\/.*$/gm, ""));
const production = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));

function block(reason) {
  console.error(`DEV remote action blocked: ${reason}`);
  process.exit(1);
}

const phase = process.argv[2] ?? "normal";
if (process.argv.length > 3) block("Unexpected preflight arguments.");
const configError = getRemoteDevConfigError(config, production, phase);
if (config.vars?.FRAUDGUARD_API_URL === devUrlPlaceholder) {
  block("Replace the FRAUDGUARD_API_URL placeholder with your HTTPS tunnel origin. See docs/DEV_DEPLOY_STEPS.md.");
}
if (configError) block(configError);
if (!await hasPublicRiskDns(config.vars.FRAUDGUARD_API_URL)) {
  block("FRAUDGUARD_API_URL must resolve exclusively to public IP addresses.");
}

console.log("DEV Worker config is isolated. This check does not verify billing or authorize remote execution.");
