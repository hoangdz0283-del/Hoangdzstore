import { verifyDevFreeze } from "./dev_freeze.mjs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  DEV_BACKUP_TARGET,
  requireZeroCostConfirmation,
  verifyEncryptedBackupArtifact,
} from "./dev_remote_safety.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wranglerCliPath = join(projectRoot, "node_modules", "wrangler", "bin", "wrangler.js");
const remoteConfigPath = join(projectRoot, "wrangler.remote-dev.draft.jsonc");

function run(args, label, env = process.env) {
  const result = spawnSync(process.execPath, args, {
    cwd: projectRoot,
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${label} failed; deployment stopped.`);
}

requireZeroCostConfirmation("Worker DEV deployment");
const mode = process.argv[2] ?? "normal";
if (!["normal", "--freeze", "--thaw"].includes(mode) || process.argv.length > 3) throw new Error("Invalid deployment mode.");
await verifyEncryptedBackupArtifact();
run([join(projectRoot, "scripts", "check_remote_dev_config.mjs"), mode === "--freeze" ? "frozen" : "normal"], "DEV config preflight");
if (mode === "--thaw") await verifyDevFreeze(true);
run([
  wranglerCliPath,
  "deploy",
  "--config",
  remoteConfigPath,
], "Worker DEV deployment", {
  ...process.env,
  CLOUDFLARE_ACCOUNT_ID: DEV_BACKUP_TARGET.accountId,
});

await verifyDevFreeze(mode === "--freeze");
