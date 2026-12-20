import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  assertBackupOutsideRepository,
  DEV_BACKUP_TARGET,
  requireZeroCostConfirmation,
  verifyBackupRestoresLocally,
} from "./dev_remote_safety.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wranglerCliPath = join(projectRoot, "node_modules", "wrangler", "bin", "wrangler.js");
const configPath = join(projectRoot, "wrangler.remote-dev.draft.jsonc");

function usage() {
  console.log("Usage: node scripts/backup_d1_dev.mjs [--output <absolute-path.sql>]");
  console.log("Requires verified $0 Cloudflare Billing and HOANGDZ_CONFIRM_ZERO_COST=1.");
}

function run(args, label, env = process.env, stdio = "inherit") {
  const result = spawnSync(process.execPath, args, { cwd: projectRoot, env, stdio });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${label} failed; stopping without further remote actions.`);
}

const args = process.argv.slice(2);
if (args.includes("--help")) {
  usage();
  process.exit(0);
}
requireZeroCostConfirmation("remote D1 backup");

const frozen = args[0] === "--frozen";
if (frozen) args.shift();
const outputFlag = args.indexOf("--output");
if (args.length && (outputFlag !== 0 || args.length !== 2 || !args[1])) {
  usage();
  throw new Error("Unsupported backup arguments.");
}

const localAppData = process.env.LOCALAPPDATA;
if (outputFlag === -1 && !localAppData) {
  throw new Error("LOCALAPPDATA is unavailable; pass --output with a path outside the repository.");
}
const outputPath = resolve(outputFlag === 0
  ? args[1]
  : join(localAppData, "HoangdzStore", "backups", `hoangdzstore-db-dev-${Date.now()}.sql`));
const relativeOutput = relative(projectRoot, outputPath);
if (!relativeOutput ||
    (!relativeOutput.startsWith(`..${sep}`) && relativeOutput !== ".." && !isAbsolute(relativeOutput))) {
  throw new Error("D1 backups contain sensitive data and must be stored outside the repository.");
}
if (existsSync(outputPath) || existsSync(`${outputPath}.verified.json`)) {
  throw new Error("Refusing to overwrite an existing backup or verification manifest.");
}

mkdirSync(dirname(outputPath), { recursive: true });
assertBackupOutsideRepository(outputPath);
run([join(projectRoot, "scripts", "check_remote_dev_config.mjs"), frozen ? "frozen" : "normal"], "DEV config preflight");
const remoteEnv = { ...process.env, CLOUDFLARE_ACCOUNT_ID: DEV_BACKUP_TARGET.accountId };
run([
  wranglerCliPath,
  "d1",
  "export",
  DEV_BACKUP_TARGET.databaseName,
  "--remote",
  "--config",
  configPath,
  "--output",
  outputPath,
  "--compatibility",
  "d1",
], "Remote D1 export", remoteEnv, "ignore");

if (!statSync(outputPath).isFile() || statSync(outputPath).size === 0) {
  throw new Error("D1 export is empty or not a regular file; do not proceed with migration or deploy.");
}

verifyBackupRestoresLocally(outputPath);

const hash = createHash("sha256");
for await (const chunk of createReadStream(outputPath)) hash.update(chunk);
writeFileSync(`${outputPath}.verified.json`, JSON.stringify({
  ...DEV_BACKUP_TARGET,
  backupPath: outputPath,
  sha256: hash.digest("hex"),
  restoredToLocal: true,
  createdAt: new Date().toISOString(),
}, null, 2) + "\n", { flag: "wx" });

console.log(`DEV D1 backup exported and restored to an isolated local database: ${outputPath}`);
