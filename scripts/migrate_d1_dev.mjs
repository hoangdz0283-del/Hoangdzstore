import { verifyDevFreeze } from "./dev_freeze.mjs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import {
  APPROVED_DEV_MIGRATIONS,
  DEV_BACKUP_TARGET,
  getPendingMigrationNames,
  isApprovedDevMigrationBatch,
  requireZeroCostConfirmation,
  verifyBackupArtifact,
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
  if (result.status !== 0) throw new Error(`${label} failed; stopping without subsequent actions.`);
}

async function hashFile(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

requireZeroCostConfirmation("remote D1 migration");
if (process.env.HOANGDZ_APPLY_DEV_MIGRATIONS !== "1") {
  throw new Error("Migration blocked. Set HOANGDZ_APPLY_DEV_MIGRATIONS=1 only after reviewing the DEV migration plan.");
}

const encryptedBackupPath = process.env.HOANGDZ_ENCRYPTED_D1_BACKUP;
if (!encryptedBackupPath) {
  throw new Error("Set HOANGDZ_ENCRYPTED_D1_BACKUP to the verified AES-256-GCM DEV archive.");
}

const remoteConfig = JSON.parse(readFileSync(remoteConfigPath, "utf8").replace(/^\s*\/\/.*$/gm, ""));
if (remoteConfig.vars?.CHECKOUT_WRITE_FREEZE !== "true") {
  throw new Error("DEV checkout write freeze is not enabled; no migration was applied.");
}

const absoluteEncryptedBackupPath = await verifyEncryptedBackupArtifact(encryptedBackupPath);
run([join(projectRoot, "scripts", "check_remote_dev_config.mjs"), "frozen"], "Frozen DEV preflight");
const encryptedManifestPath = `${absoluteEncryptedBackupPath}.verified.json`;
if (!existsSync(absoluteEncryptedBackupPath) || !existsSync(encryptedManifestPath)) {
  throw new Error("The verified AES-256-GCM archive or its manifest is missing.");
}
const encryptedManifest = JSON.parse(readFileSync(encryptedManifestPath, "utf8"));
if (encryptedManifest.cipher !== "AES-256-GCM" ||
    encryptedManifest.archivePath !== absoluteEncryptedBackupPath ||
    encryptedManifest.accountId !== DEV_BACKUP_TARGET.accountId ||
    encryptedManifest.databaseId !== DEV_BACKUP_TARGET.databaseId ||
    encryptedManifest.databaseName !== DEV_BACKUP_TARGET.databaseName ||
    encryptedManifest.restoredToIsolatedLocalDb !== true ||
    encryptedManifest.archiveSha256 !== await hashFile(absoluteEncryptedBackupPath)) {
  throw new Error("The encrypted DEV backup does not match its verified manifest; migration blocked.");
}

await verifyDevFreeze(true);
const temporaryBackupDirectory = mkdtempSync(join(tmpdir(), "hoangdz-d1-migration-"));
const backupPath = join(temporaryBackupDirectory, "hoangdzstore-db-dev.sql");
const previousBackupPath = process.env.HOANGDZ_DEV_D1_BACKUP;
try {
  run([
    join(projectRoot, "scripts", "backup_d1_dev.mjs"),
    "--frozen",
    "--output",
    backupPath,
  ], "Temporary DEV D1 backup", {
    ...process.env,
    CLOUDFLARE_ACCOUNT_ID: DEV_BACKUP_TARGET.accountId,
  });
  const currentBackupHash = await hashFile(backupPath);
  if (currentBackupHash !== encryptedManifest.plaintextSha256) {
    throw new Error("DEV D1 changed since the approved AES-256-GCM backup; migration blocked.");
  }

  const env = {
    ...process.env,
    CLOUDFLARE_ACCOUNT_ID: DEV_BACKUP_TARGET.accountId,
    HOANGDZ_DEV_D1_BACKUP: backupPath,
  };
  process.env.HOANGDZ_DEV_D1_BACKUP = backupPath;
  await verifyBackupArtifact();
  run([
    join(projectRoot, "scripts", "check_remote_dev_config.mjs"), "frozen",
  ], "DEV config preflight", env);

  const ledger = spawnSync(process.execPath, [
    wranglerCliPath,
    "d1",
    "migrations",
    "list",
    DEV_BACKUP_TARGET.databaseName,
    "--remote",
    "--config",
    remoteConfigPath,
  ], {
    cwd: projectRoot,
    env,
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  });
  if (ledger.error) throw ledger.error;
  if (ledger.stdout) process.stdout.write(ledger.stdout);
  if (ledger.stderr) process.stderr.write(ledger.stderr);
  if (ledger.status !== 0) {
    throw new Error("DEV migration ledger inspection failed; no migration was applied.");
  }

  const pendingMigrations = getPendingMigrationNames(`${ledger.stdout || ""}\n${ledger.stderr || ""}`);
  if (pendingMigrations === null) {
    throw new Error("Could not safely parse the DEV migration ledger; no migration was applied.");
  }
  if (pendingMigrations.length === 0) {
    console.log("No DEV migrations are pending; skipping migration writes.");
  } else if (!isApprovedDevMigrationBatch(pendingMigrations)) {
    throw new Error(
      `Pending migrations are not an approved ordered suffix of ${APPROVED_DEV_MIGRATIONS.join(", ")}; ` +
      "refusing to apply unexpected, partial, reordered, or duplicate migrations."
    );
  } else {
    await verifyDevFreeze(true);
    run([
      wranglerCliPath,
      "d1",
      "migrations",
      "apply",
      DEV_BACKUP_TARGET.databaseName,
      "--remote",
      "--config",
      remoteConfigPath,
    ], "DEV migration apply", env);
  }
  console.log("Verify schema, set CHECKOUT_WRITE_FREEZE=false in DEV config, then run npm run deploy:api:dev -- --thaw.");
} finally {
  if (previousBackupPath === undefined) delete process.env.HOANGDZ_DEV_D1_BACKUP;
  else process.env.HOANGDZ_DEV_D1_BACKUP = previousBackupPath;
  rmSync(temporaryBackupDirectory, { recursive: true, force: true });
  console.log("Temporary plaintext D1 export and verification manifest removed.");
}
