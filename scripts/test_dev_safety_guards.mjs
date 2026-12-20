import assert from "node:assert/strict";
import { encryptDevBackup, checkArchive } from "./encrypt_d1_dev.mjs";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import subprocess, { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import {
  APPROVED_DEV_MIGRATIONS,
  assertBackupOutsideRepository,
  DEV_BACKUP_TARGET,
  getPagesDevConfigError,
  getPendingMigrationNames,
  getRemoteDevConfigError,
  devUrlPlaceholder,
  hasPublicRiskDns,
  isApprovedDevMigrationBatch,
  verifyBackupArtifact,
  verifyEncryptedBackupArtifact,
} from "./dev_remote_safety.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scriptsDirectory = dirname(fileURLToPath(import.meta.url));
const temporaryDirectory = mkdtempSync(join(tmpdir(), "hoangdz-remote-safety-tests-"));
const environmentKeys = [
  "HOANGDZ_ENCRYPTED_D1_BACKUP",
  "HOANGDZ_APPLY_DEV_MIGRATIONS",
  "HOANGDZ_DEV_D1_BACKUP",
  "HOANGDZ_DEV_D1_BACKUP_ARCHIVE",
  "HOANGDZ_ALLOW_PRODUCTION_DEPLOY",
];
const originalEnvironment = Object.fromEntries(
  environmentKeys.map(key => [key, process.env[key]])
);

// The parent can launch only sandboxed tests and local D1 restore checks.
const originalSpawn = subprocess.spawnSync;
const stubPath = join(scriptsDirectory, "test_block_remote.cjs");
const localCli = join(projectRoot, "node_modules", "wrangler", "bin", "wrangler.js");
subprocess.spawnSync = (command, args = [], options = {}) => {
  const isolated = args[0] === "--require" && args[1] === stubPath;
  const restore = args[0] === localCli && args[1] === "d1" && args[2] === "execute" &&
    args[3] === "hoangdzstore-local" && args[4] === "--local" && args.includes("--persist-to") &&
    !args.some(arg => /^--remote(?:=|$)/.test(arg));
  if (command !== process.execPath || options.shell || (!isolated && !restore)) {
    throw Error("Local suite blocked unauthorized subprocess");
  }
  return originalSpawn(command, args, options);
};
syncBuiltinESMExports();

function readJsonc(path) {
  return JSON.parse(readFileSync(path, "utf8").replace(/^\s*\/\/.*$/gm, ""));
}

function setTestEnvironment(values) {
  for (const key of environmentKeys) {
    if (Object.hasOwn(values, key)) {
      if (values[key] === undefined) delete process.env[key];
      else process.env[key] = values[key];
    } else {
      delete process.env[key];
    }
  }
}

function writeManifest(backupPath, overrides = {}) {
  const hash = createHash("sha256").update(readFileSync(backupPath)).digest("hex");
  writeFileSync(`${backupPath}.verified.json`, JSON.stringify({
    ...DEV_BACKUP_TARGET,
    backupPath: resolve(backupPath),
    sha256: hash,
    restoredToLocal: true,
    createdAt: new Date().toISOString(),
    ...overrides,
  }), { flag: "w" });
}

function guardedChild(args, env = {}) {
  const childEnvironment = { ...process.env };
  for (const key of environmentKeys) {
    if (Object.hasOwn(env, key) && env[key] !== undefined) childEnvironment[key] = env[key];
    else delete childEnvironment[key];
  }
  delete childEnvironment.HOANGDZ_CONFIRM_ZERO_COST;
  if (env.HOANGDZ_CONFIRM_ZERO_COST === "1") childEnvironment.HOANGDZ_CONFIRM_ZERO_COST = "1";
  return spawnSync(process.execPath, [
    "--require", join(scriptsDirectory, "test_block_remote.cjs"), ...args,
  ], {
    cwd: projectRoot,
    env: childEnvironment,
    encoding: "utf8",
    timeout: 15_000,
  });
}

function runBlockedScript(name, env, expectedMessage) {
  const result = guardedChild([join(scriptsDirectory, name)], env);
  assert.notEqual(result.status, 86, "Remote attempt in " + name);
  const output = `${result.stdout || ""}\n${result.stderr || ""}`;
  assert.notEqual(result.status, 0, `${name} unexpectedly passed its guard`);
  assert.match(output, expectedMessage, `${name} did not report the expected guard`);
}

try {
  const remoteConfig = readJsonc(join(projectRoot, "wrangler.remote-dev.draft.jsonc"));
  const productionConfig = JSON.parse(readFileSync(join(projectRoot, "wrangler.jsonc"), "utf8"));
  const pagesConfig = JSON.parse(readFileSync(join(projectRoot, "wrangler.pages-dev.jsonc"), "utf8"));
  const fixture = "https://dev-fixture.trycloudflare.com";
  const withUrl = url => ({ ...remoteConfig, vars: { ...remoteConfig.vars, FRAUDGUARD_API_URL: url } });
  if (remoteConfig.vars.FRAUDGUARD_API_URL === devUrlPlaceholder) {
    runBlockedScript("check_remote_dev_config.mjs", {}, /FRAUDGUARD_API_URL placeholder/);
    assert.match(getRemoteDevConfigError(remoteConfig, productionConfig), /FRAUDGUARD_API_URL/);
    remoteConfig.vars.FRAUDGUARD_API_URL = fixture; // In-memory fixture only.
  }
  assert.equal(getRemoteDevConfigError(remoteConfig, productionConfig), null);
  for (const url of [undefined, "", devUrlPlaceholder, "http://dev.domain.com","https://localhost",
    "https://a.localhost", "https://localhost.localdomain", "https://router.lan", "https://host.local", "https://10.0.0.5",
    "https://[::1]", "https://[fd00::1]", "https://[::ffff:127.0.0.1]", "https://127.1",
    "https://2130706433", "https://0x7f000001", "https://name@domain.com", fixture + "/api",
    fixture + "?x", fixture + "#frag", fixture + ":443"]) {
    assert.match(getRemoteDevConfigError(withUrl(url), productionConfig), /FRAUDGUARD_API_URL/);
  }
  const missing = withUrl(fixture);
  delete missing.vars.FRAUDGUARD_API_URL;
  assert.match(getRemoteDevConfigError(missing, productionConfig), /FRAUDGUARD_API_URL/);
  let queried = false;
  assert.equal(await hasPublicRiskDns(devUrlPlaceholder, async () => { queried = true; }), false);
  assert.equal(queried, false, "Placeholder must be rejected before DNS lookup");
  assert.equal(getRemoteDevConfigError(withUrl(fixture + "/"), productionConfig), null);
  const extra = withUrl(fixture);
  extra.vars.EXTRA = "not allowed";
  assert.match(getRemoteDevConfigError(extra, productionConfig), /approved DEV-only/);
  const dns = (...addresses) => hasPublicRiskDns(fixture, async () => addresses.map(address => ({address})));
  assert.equal(await dns("1.1.1.1", "2606:4700:4700::1111"), true);
  for (const address of ["10.1.2.3","172.16.0.1","192.168.0.1","169.254.169.254","127.0.0.1",
    "100.64.1.1", "::1", "fc00::1", "fe80::1", "::ffff:10.1.2.3"]) {
    assert.equal(await dns("1.1.1.1", address), false);
  }
  assert.equal(await dns(), false);
  assert.equal(await hasPublicRiskDns(fixture, async () => { throw Error("offline"); }), false);
  console.log("PASS DEV HTTPS origin, exact vars, placeholder and DNS checks (offline fixtures).");
  const frozen = { ...remoteConfig, vars: { ...remoteConfig.vars, CHECKOUT_WRITE_FREEZE: "true" } };
  assert.equal(getRemoteDevConfigError(frozen, productionConfig, "frozen"), null);
  assert.ok(getRemoteDevConfigError(remoteConfig, productionConfig, "frozen"));
  assert.ok(getRemoteDevConfigError(frozen, productionConfig));
  assert.ok(getRemoteDevConfigError(frozen, productionConfig, "unknown"));
  assert.throws(() => spawnSync(process.execPath, [localCli, "d1", "execute", "hoangdzstore-local",
    "--local", "--persist-to", temporaryDirectory, "--remote"]), /blocked unauthorized subprocess/);
  const stub = guardedChild(["--input-type=module", "-e",
    'import { spawnSync } from "node:child_process"; spawnSync("nonexistent-wrangler-test-stub", ["d1", "list", "--remote"]);']);
  assert.equal(stub.status, 86);
  assert.match(stub.stderr, /LOCAL_ONLY_REMOTE_ATTEMPT/);
  const probe = guardedChild([join(scriptsDirectory, "test_freeze_probe.mjs")], { HOANGDZ_CONFIRM_ZERO_COST: "1" });
  assert.equal(probe.status, 0, probe.stderr);
  console.log("PASS remote command stub and frozen/thawed Worker probe checks.");
  assert.equal(getRemoteDevConfigError({
    ...remoteConfig,
    vars: {
      ...remoteConfig.vars,
      CORS_ORIGINS: "https://hoangdzstore-dev.pages.dev,https://0314a60a.hoangdzstore-dev.pages.dev",
    },
  }, productionConfig), null);
  assert.match(getRemoteDevConfigError({
    ...remoteConfig,
    vars: { ...remoteConfig.vars, CORS_ORIGINS: "*" },
  }, productionConfig), /exact DEV Pages origin/);
  assert.match(getRemoteDevConfigError({
    ...remoteConfig,
    vars: {
      ...remoteConfig.vars,
      CORS_ORIGINS: "https://hoangdzstore-dev.pages.dev,https://unrecognized.pages.dev",
    },
  }, productionConfig), /exact DEV Pages origin/);
  assert.match(getRemoteDevConfigError(
    { ...remoteConfig, account_id: "00000000000000000000000000000000" },
    productionConfig
  ), /account_id/);
  assert.match(getRemoteDevConfigError({
    ...remoteConfig,
    d1_databases: [{
      ...remoteConfig.d1_databases[0],
      database_id: "00000000-0000-4000-8000-000000000001",
    }],
  }, productionConfig), /D1 ID/);
  assert.match(getRemoteDevConfigError({
    ...remoteConfig,
    name: "production-worker",
  }, productionConfig), /Worker name/);
  assert.match(getRemoteDevConfigError({
    ...remoteConfig,
    vars: { ...remoteConfig.vars, RESEARCH_CARD_3DS: "false" },
  }, productionConfig), /approved DEV-only/);
  assert.match(getRemoteDevConfigError({
    ...remoteConfig,
    vars: { ...remoteConfig.vars, VNPAY_ENABLED: "false" },
  }, productionConfig), /approved DEV-only/);
  assert.match(getRemoteDevConfigError({
    ...remoteConfig,
    vars: { ...remoteConfig.vars, VNPAY_RETURN_URL: "https://example.com/" },
  }, productionConfig), /approved DEV-only/);
  assert.match(getRemoteDevConfigError({
    ...remoteConfig,
    vars: { ...remoteConfig.vars, VNPAY_IPN_URL: "https://example.com/api/payments/vnpay/ipn" },
  }, productionConfig), /approved DEV-only/);
  assert.notEqual(getRemoteDevConfigError(productionConfig, productionConfig), null);
  assert.equal(getPagesDevConfigError(pagesConfig, DEV_BACKUP_TARGET.accountId), null);
  assert.match(getPagesDevConfigError(pagesConfig, "00000000000000000000000000000000"), /account ID/);
  assert.match(getPagesDevConfigError({ ...pagesConfig, name: "production-pages" }, DEV_BACKUP_TARGET.accountId), /Pages project/);
  assert.deepEqual(getPendingMigrationNames("No migrations to apply!"), []);
  assert.deepEqual(getPendingMigrationNames("Unapplied: 0007_vnpay_sandbox_transactions.sql"), ["0007_vnpay_sandbox_transactions.sql"]);
  assert.equal(getPendingMigrationNames("Unexpected ledger output"), null);
  assert.equal(isApprovedDevMigrationBatch([...APPROVED_DEV_MIGRATIONS]), true);
  assert.equal(isApprovedDevMigrationBatch(APPROVED_DEV_MIGRATIONS.slice(1)), true);
  assert.equal(isApprovedDevMigrationBatch(APPROVED_DEV_MIGRATIONS.slice(-1)), true);
  assert.equal(isApprovedDevMigrationBatch(APPROVED_DEV_MIGRATIONS.slice(0, -1)), false);
  assert.equal(isApprovedDevMigrationBatch(APPROVED_DEV_MIGRATIONS.slice(1, -1)), false);
  assert.equal(isApprovedDevMigrationBatch([...APPROVED_DEV_MIGRATIONS].reverse()), false);
  assert.equal(isApprovedDevMigrationBatch([...APPROVED_DEV_MIGRATIONS, APPROVED_DEV_MIGRATIONS[11]]), false);
  const migrationFiles = readdirSync(join(projectRoot, "workers", "migrations"))
    .filter(name => /^\d{4}_.*\.sql$/.test(name) &&
      (Number(name.slice(0, 4)) >= 7 && Number(name.slice(0, 4)) <= 19) || name === "0020_qr_enforcement.sql")
    .sort();
  assert.deepEqual(migrationFiles, [...APPROVED_DEV_MIGRATIONS]);
  assert.throws(() => assertBackupOutsideRepository(join(projectRoot, "README.md")), /outside the repository/);
  console.log("PASS target validation: rejects wrong account, Worker, Pages, D1, and production config.");

  setTestEnvironment({});
  await assert.rejects(verifyBackupArtifact(), /Set HOANGDZ_DEV_D1_BACKUP/);
  const missingBackup = join(temporaryDirectory, "missing.sql");
  process.env.HOANGDZ_DEV_D1_BACKUP = missingBackup;
  await assert.rejects(verifyBackupArtifact());

  const backupPath = join(temporaryDirectory, "fixture.sql");
  const validFixtureSql = `
CREATE TABLE products (id INTEGER PRIMARY KEY);
CREATE TABLE users (id INTEGER PRIMARY KEY);
CREATE TABLE orders (id INTEGER PRIMARY KEY);
CREATE TABLE order_items (id INTEGER PRIMARY KEY);
INSERT INTO products VALUES (1);
INSERT INTO users VALUES (1);
INSERT INTO orders VALUES (1);
INSERT INTO order_items VALUES (1);
`;
  writeFileSync(backupPath, validFixtureSql);
  process.env.HOANGDZ_DEV_D1_BACKUP = backupPath;
  await assert.rejects(verifyBackupArtifact());
  writeManifest(backupPath, { restoredToLocal: false });
  await assert.rejects(verifyBackupArtifact(), /verification is missing/);
  writeManifest(backupPath, { accountId: "00000000000000000000000000000000" });
  await assert.rejects(verifyBackupArtifact(), /verification is missing/);
  writeManifest(backupPath, { databaseId: "00000000-0000-4000-8000-000000000001" });
  await assert.rejects(verifyBackupArtifact(), /verification is missing/);
  writeManifest(backupPath, { sha256: "not-the-backup-hash" });
  await assert.rejects(verifyBackupArtifact(), /verification is missing/);

  writeFileSync(backupPath, "THIS IS NOT VALID D1 SQL;\n");
  writeManifest(backupPath);
  await assert.rejects(verifyBackupArtifact(), /isolated local restore validation/);
  writeFileSync(backupPath, validFixtureSql);
  writeManifest(backupPath);
  assert.equal(await verifyBackupArtifact(), resolve(backupPath));
  assert.equal(existsSync(`${backupPath}.verified.json`), true);
  const password = randomBytes(24).toString("hex");
  const archive = await encryptDevBackup(password);
  const original = readFileSync(archive);
  assert(!original.includes(Buffer.from("CREATE TABLE")));
  const hash = createHash("sha256").update(validFixtureSql).digest("hex");
  await assert.rejects(checkArchive(archive, password + "x", hash), /authenticate/);
  await assert.rejects(checkArchive(archive, password, "invalid"), /hash mismatch/);
  original[40] ^= 1;
  writeFileSync(archive, original);
  await assert.rejects(checkArchive(archive, password, hash), /authenticate/);
  await assert.rejects(verifyEncryptedBackupArtifact(archive), /mismatched/);
  console.log("PASS encrypted round trip, isolated restore, incorrect password, hash and ciphertext tampering.");
  writeFileSync(backupPath, " -- tampered after verification\n", { flag: "a" });
  await assert.rejects(verifyBackupArtifact(), /verification is missing/);
  console.log("PASS backup guard: rejects missing/invalid/tampered artifacts and independently restores valid synthetic SQL locally.");

  setTestEnvironment({});
  await assert.rejects(verifyEncryptedBackupArtifact(), /Set HOANGDZ_DEV_D1_BACKUP_ARCHIVE/);
  const archivePath = join(temporaryDirectory, "fixture.aes256");
  const archiveBytes = Buffer.concat([Buffer.from("HDZDBK01"), Buffer.from("fixture encrypted payload")]);
  writeFileSync(archivePath, archiveBytes);
  const archiveManifest = {
    format: "HDZDBK01",
    cipher: "AES-256-GCM",
    kdf: "scrypt N=32768 r=8 p=1",
    archivePath: resolve(archivePath),
    archiveBytes: archiveBytes.length,
    archiveSha256: createHash("sha256").update(archiveBytes).digest("hex"),
    restoredToIsolatedLocalDb: true,
    ...DEV_BACKUP_TARGET,
  };
  writeFileSync(`${archivePath}.verified.json`, JSON.stringify(archiveManifest));
  process.env.HOANGDZ_DEV_D1_BACKUP_ARCHIVE = archivePath;
  assert.equal(await verifyEncryptedBackupArtifact(), resolve(archivePath));
  writeFileSync(archivePath, Buffer.concat([archiveBytes, Buffer.from("tampered")]));
  await assert.rejects(verifyEncryptedBackupArtifact(), /verification is missing/);
  console.log("PASS encrypted backup guard: validates the existing AES archive metadata/hash without exporting or decrypting it.");

  runBlockedScript("backup_d1_dev.mjs", {}, /Blocked remote D1 backup/);
  runBlockedScript("migrate_d1_dev.mjs", {
    HOANGDZ_CONFIRM_ZERO_COST: "1",
  }, /Migration blocked/);
  runBlockedScript("deploy_worker_dev.mjs", {
    HOANGDZ_CONFIRM_ZERO_COST: "1",
  }, /Set HOANGDZ_DEV_D1_BACKUP_ARCHIVE/);
  runBlockedScript("deploy_pages_dev.mjs", {
    HOANGDZ_CONFIRM_ZERO_COST: "1",
  }, /Set HOANGDZ_DEV_D1_BACKUP_ARCHIVE/);
  runBlockedScript("check_worker_deploy.mjs", {}, /Production deployment blocked/);
  console.log("PASS deploy guards: missing approvals or verified backup stop before Wrangler; production requires a separate explicit release flag.");
} finally {
  subprocess.spawnSync = originalSpawn;
  syncBuiltinESMExports();
  setTestEnvironment(originalEnvironment);
  rmSync(temporaryDirectory, { recursive: true, force: true });
}
