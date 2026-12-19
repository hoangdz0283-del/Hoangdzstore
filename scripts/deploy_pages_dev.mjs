import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  DEV_BACKUP_TARGET,
  getPagesDevConfigError,
  requireZeroCostConfirmation,
  verifyEncryptedBackupArtifact,
} from "./dev_remote_safety.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const stagingDirectory = resolve(process.argv[2] || join(projectRoot, "dist"));
const pagesConfigPath = join(projectRoot, "wrangler.pages-dev.jsonc");
const wranglerCliPath = join(projectRoot, "node_modules", "wrangler", "bin", "wrangler.js");

requireZeroCostConfirmation("Pages DEV deployment");
await verifyEncryptedBackupArtifact();
const pagesConfig = JSON.parse(readFileSync(pagesConfigPath, "utf8"));
const pagesConfigError = getPagesDevConfigError(pagesConfig, DEV_BACKUP_TARGET.accountId);
if (pagesConfigError) throw new Error(pagesConfigError);

if (!existsSync(stagingDirectory) || !statSync(stagingDirectory).isDirectory()) {
  throw new Error("Pages DEV deploy requires an existing build directory.");
}

const preflight = spawnSync(process.execPath, [
  join(projectRoot, "scripts", "check_remote_dev_config.mjs"),
], { cwd: projectRoot, stdio: "inherit" });
if (preflight.error) throw preflight.error;
if (preflight.status !== 0) throw new Error("DEV config preflight failed; Pages deployment stopped.");

const configDirectory = mkdtempSync(join(tmpdir(), "hoangdz-pages-dev-config-"));
try {
  copyFileSync(pagesConfigPath, join(configDirectory, "wrangler.jsonc"));
  const result = spawnSync(process.execPath, [
    wranglerCliPath,
    "pages",
    "deploy",
    stagingDirectory,
    `--project-name=${DEV_BACKUP_TARGET.pagesProjectName}`,
    "--branch=main",
  ], {
    cwd: configDirectory,
    env: {
      ...process.env,
      CLOUDFLARE_ACCOUNT_ID: DEV_BACKUP_TARGET.accountId,
    },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status === null ? 1 : result.status;
} finally {
  rmSync(configDirectory, { recursive: true, force: true });
}
