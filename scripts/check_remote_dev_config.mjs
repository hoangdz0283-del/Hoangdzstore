import { readFileSync } from "node:fs";
import { getRemoteDevConfigError } from "./dev_remote_safety.mjs";
const configText = readFileSync(new URL("../wrangler.remote-dev.draft.jsonc", import.meta.url), "utf8");
const config = JSON.parse(configText.replace(/^\s*\/\/.*$/gm, ""));
const production = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));

function block(reason) {
  console.error(`DEV remote action blocked: ${reason}`);
  process.exit(1);
}

const configError = getRemoteDevConfigError(config, production);
if (configError) block(configError);

console.log("DEV Worker config is isolated. This check does not verify billing or authorize remote execution.");
