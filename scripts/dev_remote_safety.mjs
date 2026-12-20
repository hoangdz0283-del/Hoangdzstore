import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

export const DEV_BACKUP_TARGET = {
  accountId: "090a4b255a234c5553fc945c6ad236ff",
  databaseId: "e448644f-23cf-4a2e-bd4a-38e73b1a5598",
  databaseName: "hoangdzstore-db-dev",
  workerName: "hoangdz-store-api-dev",
  pagesProjectName: "hoangdzstore-dev",
};

export const APPROVED_DEV_MIGRATIONS = Object.freeze([
  "0007_vnpay_sandbox_transactions.sql",
  "0008_fraud_assessments.sql",
  "0009_checkout_risk_enforcement.sql",
  "0010_vnpay_payment_state.sql",
  "0011_checkout_passkey_failures.sql",
  "0012_stripe_card_payments.sql",
  "0013_card_research_auth.sql",
  "0014_research_card_completion.sql",
  "0015_checkout_billing_address.sql",
  "0016_research_attempt_binding.sql",
  "0017_order_shipping_details.sql",
  "0018_checkout_auth_policy.sql",
  "0019_vnpay_callback_channel.sql",
  "0020_qr_enforcement.sql",
]);

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const databaseIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only an HTTPS origin is accepted. The Worker appends /api/integration/evaluate.
export const devUrlPlaceholder = "https://replace-with-your-dev-tunnel.invalid";
function validRiskOrigin(value) {
  if (typeof value !== "string" || !/^https:\/\/[a-z0-9.-]+\/?$/i.test(value)) return false;
  try {
    const { hostname } = new URL(value);
    if (isIP(hostname) || hostname.length > 253 || !hostname.includes(".")) return false;
    if (/(^|\.)(localhost|localdomain|local|internal|lan|home|arpa|invalid|test|example|onion)$/.test(hostname)) return false;
    return hostname.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  } catch { return false; }
}

const reserved = new BlockList();
for (const cidr of ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
  "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24",
  "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3"]) {
  const [address, bits] = cidr.split("/");
  reserved.addSubnet(address, Number(bits));
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, bits] of [["2001::",23], ["2001:db8::",32], ["2002::",16], ["3fff::",20]]) {
  reserved.addSubnet(address, bits, "ipv6");
}

export async function hasPublicRiskDns(value, resolveHost = lookup) {
  if (!validRiskOrigin(value)) return false;
  try {
    const answers = await resolveHost(new URL(value).hostname, { all: true });
    return answers.length > 0 && answers.every(({ address }) => {
      const family = isIP(address);
      if (family === 4) return !reserved.check(address);
      return family === 6 && globalV6.check(address, "ipv6") && !reserved.check(address, "ipv6");
    });
  } catch { return false; }
}

export function getRemoteDevConfigError(config, production, phase = "normal") {
  if (!["normal", "frozen"].includes(phase)) return "Unknown DEV phase.";
  const allowedConfigKeys = new Set([
    "$schema",
    "account_id",
    "name",
    "main",
    "compatibility_date",
    "workers_dev",
    "observability",
    "d1_databases",
    "vars",
  ]);
  const unexpectedConfigKey = Object.keys(config || {}).find(key => !allowedConfigKeys.has(key));

  if (unexpectedConfigKey) return `unexpected Worker config key: ${unexpectedConfigKey}`;
  if (config?.account_id !== DEV_BACKUP_TARGET.accountId) return "account_id does not match the approved account.";
  if (config?.name !== DEV_BACKUP_TARGET.workerName) return "Worker name is not the DEV target.";
  if (config?.main !== "workers/worker.ts") return "Worker entrypoint is not the expected source.";
  if (config?.workers_dev !== true) return "the DEV Worker must use its workers.dev hostname.";
  if (config?.observability?.enabled !== false) return "DEV observability must remain disabled.";

  const [database] = config?.d1_databases || [];
  if (config?.d1_databases?.length !== 1 || database?.binding !== "DB" ||
      database.database_name !== DEV_BACKUP_TARGET.databaseName) {
    return "the Worker must have exactly one binding to the DEV D1 database.";
  }

  const productionDatabase = production?.d1_databases?.find(binding => binding.binding === "DB");
  if (!productionDatabase ||
      !databaseIdPattern.test(database.database_id) ||
      database.database_id !== DEV_BACKUP_TARGET.databaseId ||
      database.database_id === productionDatabase.database_id) {
    return "D1 ID must match the approved DEV database; production D1 IDs are rejected.";
  }
  if (database.migrations_dir !== "workers/migrations") {
    return "the DEV Worker must use the reviewed migration directory.";
  }

  const vars = config.vars || {};
  const corsOrigins = typeof vars.CORS_ORIGINS === "string"
    ? vars.CORS_ORIGINS.split(",").map(value => value.trim()).filter(Boolean)
    : [];
  const uniqueCorsOrigins = new Set(corsOrigins);
  if (!uniqueCorsOrigins.has("https://hoangdzstore-dev.pages.dev") ||
      uniqueCorsOrigins.size !== corsOrigins.length ||
      corsOrigins.some(origin => origin !== "https://hoangdzstore-dev.pages.dev" &&
        !/^https:\/\/[a-f0-9]{8}\.hoangdzstore-dev\.pages\.dev$/i.test(origin)) ||
      corsOrigins.length > 2) {
    return "DEV CORS must use the exact DEV Pages origin and, optionally, one exact Pages deployment hostname.";
  }

  if (vars.FRAUDGUARD_API_URL === devUrlPlaceholder) {
    return "Replace the FRAUDGUARD_API_URL placeholder with your HTTPS tunnel origin. See docs/DEV_DEPLOY_STEPS.md.";
  }
  if (!Object.hasOwn(vars, "FRAUDGUARD_API_URL") || !validRiskOrigin(vars.FRAUDGUARD_API_URL)) {
    return "Set FRAUDGUARD_API_URL to a public HTTPS DEV hostname (no credentials, port, path, query or placeholder).";
  }
  const expectedVars = {
    FRAUDGUARD_API_URL: vars.FRAUDGUARD_API_URL,
    ANALYTICS_MODE: "demo",
    DEMO_CHECKOUT_MODE: "true",
    CHECKOUT_WRITE_FREEZE: phase === "frozen" ? "true" : "false",
    RESEARCH_CARD_3DS: "true",
    VNPAY_ENABLED: "true",
    VNPAY_RETURN_URL: "https://hoangdzstore-dev.pages.dev/",
    VNPAY_IPN_URL: "https://hoangdz-store-api-dev.hoangdz0283.workers.dev/api/payments/vnpay/ipn",
  };
  if (Object.keys(vars).length !== Object.keys(expectedVars).length + 1 ||
      Object.entries(expectedVars).some(([key, value]) => vars[key] !== value)) {
    return "DEV vars must match the approved DEV-only CORS, demo, research-3DS, and VNPAY-Sandbox settings.";
  }

  const vnpaySource = readFileSync(join(projectRoot, "workers", "vnpay.ts"), "utf8");
  if (!/VNPAY_SANDBOX_PAYMENT_URL\s*=\s*"https:\/\/sandbox\.vnpayment\.vn\/paymentv2\/vpcpay\.html"/.test(vnpaySource)) {
    return "VNPAY must remain pinned to the official Sandbox payment URL.";
  }

  return null;
}

export function getPagesDevConfigError(config, accountId) {
  const allowedConfigKeys = new Set([
    "$schema",
    "name",
    "compatibility_date",
    "pages_build_output_dir",
  ]);
  const unexpectedConfigKey = Object.keys(config || {}).find(key => !allowedConfigKeys.has(key));

  if (unexpectedConfigKey) return `unexpected Pages config key: ${unexpectedConfigKey}`;
  if (accountId !== DEV_BACKUP_TARGET.accountId) return "Pages account ID does not match the approved account.";
  if (config?.name !== DEV_BACKUP_TARGET.pagesProjectName) return "Pages project is not the DEV target.";
  if (config?.pages_build_output_dir !== "dist") return "Pages build output must be the DEV dist directory.";
  return null;
}

export function getPendingMigrationNames(output) {
  if (/No migrations to apply/i.test(output)) return [];
  const names = [...output.matchAll(/\b\d{4}_[a-z0-9][a-z0-9_-]*\.sql\b/gi)]
    .map(match => match[0]);
  return names.length ? [...new Set(names)] : null;
}

export function isApprovedDevMigrationBatch(pendingMigrations) {
  if (!Array.isArray(pendingMigrations) ||
      pendingMigrations.length === 0 ||
      pendingMigrations.length > APPROVED_DEV_MIGRATIONS.length) return false;
  const firstPendingIndex = APPROVED_DEV_MIGRATIONS.length - pendingMigrations.length;
  return pendingMigrations.every(
    (name, index) => name === APPROVED_DEV_MIGRATIONS[firstPendingIndex + index]
  );
}

export function assertBackupOutsideRepository(backupPath) {
  const absolutePath = resolve(backupPath);
  const actualPath = existsSync(absolutePath)
    ? realpathSync(absolutePath)
    : join(realpathSync(dirname(absolutePath)), basename(absolutePath));
  const actualRoot = realpathSync(projectRoot);
  const relativePath = relative(actualRoot, actualPath);
  if (!relativePath ||
      (!relativePath.startsWith(`..${sep}`) && relativePath !== ".." && !isAbsolute(relativePath))) {
    throw new Error("D1 backups contain sensitive data and must be stored outside the repository.");
  }
  return absolutePath;
}

export function verifyBackupRestoresLocally(backupPath) {
  const absoluteBackupPath = resolve(backupPath);
  const restoreDirectory = mkdtempSync(join(tmpdir(), "hoangdz-d1-guard-restore-"));
  try {
    const wranglerCliPath = join(projectRoot, "node_modules", "wrangler", "bin", "wrangler.js");
    const localConfigPath = join(projectRoot, "wrangler.dev.jsonc");
    const restoreResult = spawnSync(process.execPath, [
      wranglerCliPath,
      "d1",
      "execute",
      "hoangdzstore-local",
      "--local",
      "--config",
      localConfigPath,
      "--persist-to",
      restoreDirectory,
      "--file",
      absoluteBackupPath,
      "--yes",
    ], { cwd: projectRoot, stdio: "ignore" });
    if (restoreResult.error) throw restoreResult.error;
    if (restoreResult.status !== 0) {
      throw new Error("Backup failed isolated local restore validation; remote action blocked.");
    }

    const schemaCheck = spawnSync(process.execPath, [
      wranglerCliPath,
      "d1",
      "execute",
      "hoangdzstore-local",
      "--local",
      "--config",
      localConfigPath,
      "--persist-to",
      restoreDirectory,
      "--json",
      "--command",
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('products','users','orders','order_items')",
    ], { cwd: projectRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    if (schemaCheck.error) throw schemaCheck.error;
    if (schemaCheck.status !== 0) {
      throw new Error("Restored D1 backup schema could not be inspected locally; remote action blocked.");
    }
    const tables = JSON.parse(schemaCheck.stdout)
      .flatMap(resultSet => resultSet.results || [])
      .map(row => row.name);
    if (!["products", "users", "orders", "order_items"].every(table => tables.includes(table))) {
      throw new Error("Restored D1 backup is missing required commerce tables; remote action blocked.");
    }
  } finally {
    rmSync(restoreDirectory, { recursive: true, force: true });
  }
}

export function requireZeroCostConfirmation(action) {
  if (process.env.HOANGDZ_CONFIRM_ZERO_COST !== "1") {
    throw new Error(
      `Blocked ${action}: authenticate Cloudflare Billing and confirm Free tier with no overage, ` +
      "then set HOANGDZ_CONFIRM_ZERO_COST=1. Do not set this if Billing cannot be verified."
    );
  }
}

export async function verifyBackupArtifact() {
  const backupPath = process.env.HOANGDZ_DEV_D1_BACKUP;
  if (!backupPath) {
    throw new Error("Set HOANGDZ_DEV_D1_BACKUP to a D1 DEV backup created and locally restore-verified first.");
  }

  const absoluteBackupPath = assertBackupOutsideRepository(backupPath);
  const manifestPath = `${absoluteBackupPath}.verified.json`;
  const backupStats = statSync(absoluteBackupPath);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!backupStats.isFile() || backupStats.size === 0) {
    throw new Error("D1 backup is empty or not a regular file; remote action blocked.");
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(absoluteBackupPath)) hash.update(chunk);

  if (manifest.accountId !== DEV_BACKUP_TARGET.accountId ||
      manifest.databaseId !== DEV_BACKUP_TARGET.databaseId ||
      manifest.databaseName !== DEV_BACKUP_TARGET.databaseName ||
      manifest.backupPath !== absoluteBackupPath ||
      manifest.restoredToLocal !== true ||
      manifest.sha256 !== hash.digest("hex")) {
    throw new Error("D1 backup verification is missing, mismatched, or stale; remote action blocked.");
  }

  verifyBackupRestoresLocally(absoluteBackupPath);
  return absoluteBackupPath;
}

export async function verifyEncryptedBackupArtifact(backupPath = process.env.HOANGDZ_DEV_D1_BACKUP_ARCHIVE) {
  if (!backupPath) {
    throw new Error("Set HOANGDZ_DEV_D1_BACKUP_ARCHIVE to the verified encrypted D1 DEV archive.");
  }

  const absoluteBackupPath = resolve(backupPath);
  const manifestPath = `${absoluteBackupPath}.verified.json`;
  const backupStats = statSync(absoluteBackupPath);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!backupStats.isFile() || backupStats.size === 0) {
    throw new Error("Encrypted D1 backup is empty or not a regular file; Worker deployment blocked.");
  }
  const archiveHeader = Buffer.alloc(8);
  const archive = readFileSync(absoluteBackupPath);
  archive.copy(archiveHeader, 0, 0, archiveHeader.length);
  const hash = createHash("sha256").update(archive).digest("hex");

  if (archiveHeader.toString("ascii") !== "HDZDBK01" ||
      manifest.format !== "HDZDBK01" ||
      manifest.cipher !== "AES-256-GCM" ||
      manifest.kdf !== "scrypt N=32768 r=8 p=1" ||
      manifest.archivePath !== absoluteBackupPath ||
      manifest.archiveBytes !== backupStats.size ||
      manifest.accountId !== DEV_BACKUP_TARGET.accountId ||
      manifest.databaseId !== DEV_BACKUP_TARGET.databaseId ||
      manifest.databaseName !== DEV_BACKUP_TARGET.databaseName ||
      manifest.restoredToIsolatedLocalDb !== true ||
      manifest.archiveSha256 !== hash) {
    throw new Error("Encrypted D1 archive verification is missing, mismatched, or stale; Worker deployment blocked.");
  }

  return absoluteBackupPath;
}
