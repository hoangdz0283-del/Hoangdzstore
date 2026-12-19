import nodeAssert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  DEV_BACKUP_TARGET,
  getPendingMigrationNames,
  verifyBackupArtifact,
} from "./dev_remote_safety.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wranglerCliPath = join(projectRoot, "node_modules", "wrangler", "wrangler-dist", "cli.js");
const migrationSource = join(projectRoot, "workers", "migrations");
const temporaryDirectory = mkdtempSync(join(tmpdir(), "hoangdz-d1-local-safety-"));
const originalBackupPath = process.env.HOANGDZ_DEV_D1_BACKUP;
const commandTimeoutMs = 45_000;
const suiteDeadline = Date.now() + 7 * 60_000;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function makeProject(name, databaseId, migrationsDirectory) {
  const directory = join(temporaryDirectory, name);
  mkdirSync(directory, { recursive: true });
  const configPath = join(directory, "wrangler.jsonc");
  writeFileSync(configPath, JSON.stringify({
    name,
    compatibility_date: "2026-06-01",
    d1_databases: [{
      binding: "DB",
      database_name: name,
      database_id: databaseId,
      migrations_dir: migrationsDirectory,
    }],
  }));
  return { directory, configPath, name };
}

function run(project, args) {
  assert(args.includes("--local"), "Local safety test attempted a D1 operation without --local.");
  assert(!args.includes("--remote"), "Local safety test attempted to access a remote D1.");
  const remainingMs = suiteDeadline - Date.now();
  assert(remainingMs > 0, "Local D1 safety test exceeded its 7-minute overall deadline.");
  const commandName = args.slice(0, 3).join(" ");
  const timeoutMs = Math.min(commandTimeoutMs, remainingMs);
  console.log(`RUN local D1 safety: ${commandName}`);
  const result = spawnSync(process.execPath, [
    wranglerCliPath,
    ...args,
    "--config",
    project.configPath,
  ], {
    cwd: project.directory,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (result.error?.code === "ETIMEDOUT") {
    throw new Error(`Local Wrangler command timed out after ${timeoutMs / 1000}s (${commandName}):\n${result.stdout}\n${result.stderr}`);
  }
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Local Wrangler command failed (${args.slice(0, 3).join(" ")}):\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

function query(project, sql, persistPath) {
  const args = [
    "d1",
    "execute",
    project.name,
    "--local",
    "--json",
    "--command",
    sql,
  ];
  if (persistPath) args.push("--persist-to", persistPath);
  const output = run(project, args);
  return JSON.parse(output).map(({ results, success }) => ({ results, success }));
}

async function testBackupRestoreAndManifest() {
  const source = makeProject("backup-source", "11111111-1111-4111-8111-111111111111", "migrations");
  const target = makeProject("backup-restore", "22222222-2222-4222-8222-222222222222", "migrations");
  const seedPath = join(temporaryDirectory, "synthetic-seed.sql");
  const backupPath = join(temporaryDirectory, "synthetic-backup.sql");
  const seedSql = `
INSERT INTO products(id,name,category,price,image,brand,stock) VALUES(101,'Synthetic Laptop','Laptop',12000,'/synthetic.png','TestBrand',7);
INSERT INTO users(id,full_name,email,email_normalized,password_hash,phone,address,role,created_at) VALUES(201,'Synthetic User','synthetic@example.invalid','synthetic@example.invalid','test-hash','000','Local Test','customer','2026-01-01');
INSERT INTO orders(id,user_id,recipient_name,recipient_phone,shipping_address,total_amount,payment_method,payment_status,status,created_at) VALUES(301,201,'Synthetic Recipient','000','Local Test',12000,'cod','unpaid','pending','2026-01-02');
INSERT INTO order_items(id,order_id,product_id,product_name,unit_price,quantity,subtotal) VALUES(401,301,101,'Synthetic Laptop',12000,1,12000);
`;
  writeFileSync(seedPath, seedSql);
  const initialMigration = join(migrationSource, "0001_initial.sql");
  run(source, ["d1", "execute", source.name, "--local", "--file", initialMigration]);
  run(source, ["d1", "execute", source.name, "--local", "--file", seedPath, "--yes"]);
  run(source, ["d1", "export", source.name, "--local", "--output", backupPath, "--compatibility", "d1"]);
  assert(existsSync(backupPath) && readFileSync(backupPath).length > 0, "Local backup is empty.");
  run(target, ["d1", "execute", target.name, "--local", "--file", backupPath, "--yes"]);

  const countsSql = `
SELECT
  (SELECT COUNT(*) FROM products) AS products,
  (SELECT COUNT(*) FROM users) AS users,
  (SELECT COUNT(*) FROM orders) AS orders,
  (SELECT COUNT(*) FROM order_items) AS order_items`;
  const schemaSql = "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name";
  const dataSql = `
SELECT p.id,p.name,p.price,u.email_normalized,o.total_amount,oi.product_name,oi.quantity
FROM products p CROSS JOIN users u CROSS JOIN orders o CROSS JOIN order_items oi`;
  nodeAssert.deepEqual(query(source, countsSql), query(target, countsSql), "restored table counts differ");
  nodeAssert.deepEqual(query(source, schemaSql), query(target, schemaSql), "restored schema differs");
  nodeAssert.deepEqual(query(source, dataSql), query(target, dataSql), "restored synthetic rows differ");

  const manifestPath = `${backupPath}.verified.json`;
  writeFileSync(manifestPath, JSON.stringify({
    ...DEV_BACKUP_TARGET,
    backupPath: resolve(backupPath),
    sha256: createHash("sha256").update(readFileSync(backupPath)).digest("hex"),
    restoredToLocal: true,
    createdAt: new Date().toISOString(),
  }));
  process.env.HOANGDZ_DEV_D1_BACKUP = backupPath;
  nodeAssert.equal(await verifyBackupArtifact(), resolve(backupPath));
  assert(existsSync(manifestPath), "Synthetic backup verification manifest is missing.");
  console.log("PASS local backup/restore: schema, products/users/orders/order_items counts, synthetic values, SHA-256 manifest and an independent restore match.");
}

function testMigration0007() {
  const projectPath = join(temporaryDirectory, "migration-project");
  const migrationsPath = join(projectPath, "migrations");
  const persistPath = join(projectPath, ".d1-local-state");
  mkdirSync(migrationsPath, { recursive: true });
  const project = makeProject("migration-project", "33333333-3333-4333-8333-333333333333", "migrations");
  for (const migrationName of [
    "0001_initial.sql",
    "0002_demo_checkout_tracking.sql",
    "0003_demo_tracking_four_steps.sql",
    "0004_order_status_history.sql",
    "0005_auth_rate_limit_window_index.sql",
    "0006_user_session_version.sql",
  ]) {
    copyFileSync(join(migrationSource, migrationName), join(migrationsPath, migrationName));
  }
  const migrationArgs = [
    "d1",
    "migrations",
    "apply",
    project.name,
    "--local",
    "--persist-to",
    persistPath,
    "--force",
  ];
  run(project, migrationArgs);

  const seedPath = join(temporaryDirectory, "legacy-order.sql");
  writeFileSync(seedPath, `
INSERT INTO products(id,name,category,price,brand,stock) VALUES(1,'Synthetic Legacy Product','Laptop',15000,'TestBrand',5);
INSERT INTO users(id,full_name,email,email_normalized,password_hash,role,created_at) VALUES(1,'Synthetic User','migration@example.invalid','migration@example.invalid','hash','customer','2026-01-01');
INSERT INTO orders(id,user_id,recipient_name,recipient_phone,shipping_address,total_amount,payment_method,payment_status,status,created_at,checkout_key,checkout_fingerprint,cancel_key,demo_checkout,shipping_method,shipping_fee,demo_payment_brand,demo_payment_result,virtual_tracking_code,virtual_tracking_status,tracking_status,place_order_at,preparing_at,shipped_at,delivered_at)
VALUES(1,1,'Synthetic Recipient','000','Local',15000,'cod','unpaid','pending','2026-01-02','legacy-key','fingerprint','cancel-key',1,'standard',0,'visa','DEMO_SUCCESS','TRACK-LOCAL','processing','PREPARING','2026-01-02',NULL,NULL,NULL);
INSERT INTO order_items(id,order_id,product_id,product_name,unit_price,quantity,subtotal,stock_deducted) VALUES(1,1,1,'Synthetic Legacy Product',15000,1,15000,1);
`);
  run(project, ["d1", "execute", project.name, "--local", "--persist-to", persistPath, "--file", seedPath, "--yes"]);
const countsSql = `
SELECT
(SELECT COUNT(*) FROM products) AS products,
(SELECT COUNT(*) FROM users) AS users,
(SELECT COUNT(*) FROM orders) AS orders,
(SELECT COUNT(*) FROM order_items) AS order_items`;
const countsBefore = query(project, countsSql, persistPath);
  const orderBefore = query(project, "SELECT id,user_id,recipient_name,total_amount,payment_status,status,checkout_key FROM orders WHERE id=1", persistPath)[0].results;
  const itemBefore = query(project, "SELECT id,order_id,product_id,product_name,unit_price,quantity,subtotal FROM order_items WHERE id=1", persistPath)[0].results;
  copyFileSync(
    join(migrationSource, "0007_vnpay_sandbox_transactions.sql"),
    join(migrationsPath, "0007_vnpay_sandbox_transactions.sql")
  );
  const pendingOutput = run(project, ["d1", "migrations", "list", project.name, "--local", "--persist-to", persistPath]);
  nodeAssert.deepEqual(
    getPendingMigrationNames(pendingOutput),
    ["0007_vnpay_sandbox_transactions.sql"],
    "Ledger should show only migration 0007 pending."
  );
  const firstApply = run(project, migrationArgs);
  assert(firstApply.includes("0007_vnpay_sandbox_transactions.sql"), "First local apply did not report migration 0007.");

  const orderAfter = query(project, "SELECT id,user_id,recipient_name,total_amount,payment_status,status,checkout_key,payment_provider FROM orders WHERE id=1", persistPath)[0].results;
  const itemAfter = query(project, "SELECT id,order_id,product_id,product_name,unit_price,quantity,subtotal FROM order_items WHERE id=1", persistPath)[0].results;
  const transactionTable = query(project, "SELECT name FROM sqlite_master WHERE type='table' AND name='vnpay_transactions'", persistPath)[0].results;
  const orderColumns = query(project, "PRAGMA table_info(orders)", persistPath)[0].results.map(column => column.name);
  const transactionIndexes = query(project, "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'vnpay_transactions_%'", persistPath)[0].results.map(index => index.name);
  const transactions = query(project, "SELECT COUNT(*) AS count FROM vnpay_transactions", persistPath)[0].results[0].count;
  const countsAfter = query(project, countsSql, persistPath);
  nodeAssert.deepEqual(countsAfter, countsBefore, "Migration changed commerce table counts.");
  nodeAssert.equal(orderBefore.length, 1, "Legacy order missing before migration.");
  nodeAssert.equal(orderAfter.length, 1, "Legacy order missing after migration.");
  nodeAssert.deepEqual(orderAfter[0], { ...orderBefore[0], payment_provider: null }, "Legacy order changed.");
  nodeAssert.deepEqual(itemAfter, itemBefore, "Legacy order items changed.");
  nodeAssert.equal(transactionTable.length, 1, "VNPAY transaction table missing.");
  assert(orderColumns.includes("payment_provider"), "payment_provider column missing.");
  assert(transactionIndexes.includes("vnpay_transactions_order_created_idx"), "VNPAY order index missing.");
  assert(transactionIndexes.includes("vnpay_transactions_one_pending_order_idx"), "VNPAY pending-order index missing.");
  nodeAssert.equal(transactions, 0, "Unexpected VNPAY transactions in the synthetic database.");

  const listOutput = run(project, ["d1", "migrations", "list", project.name, "--local", "--persist-to", persistPath]);
  nodeAssert.match(listOutput, /No migrations to apply/i, "Migration ledger reports pending work after 0007.");
  nodeAssert.deepEqual(getPendingMigrationNames(listOutput), [], "Applied migration should not remain pending.");
  const repeatedApply = run(project, migrationArgs);
  nodeAssert.match(repeatedApply, /No migrations to apply/i, "Repeated local apply did not detect 0007 as already applied.");

  copyFileSync(
    join(migrationSource, "0010_vnpay_payment_state.sql"),
    join(migrationsPath, "0010_vnpay_payment_state.sql")
  );
  const paymentStatePending = run(project, ["d1", "migrations", "list", project.name, "--local", "--persist-to", persistPath]);
  nodeAssert.deepEqual(
    getPendingMigrationNames(paymentStatePending),
    ["0010_vnpay_payment_state.sql"],
    "Ledger should show only migration 0010 pending."
  );
  run(project, migrationArgs);
  const transactionColumns = query(project, "PRAGMA table_info(vnpay_transactions)", persistPath)[0].results.map(column => column.name);
  const paymentEventTable = query(project, "SELECT name FROM sqlite_master WHERE type='table' AND name='vnpay_payment_events'", persistPath)[0].results;
  const paymentEventCount = query(project, "SELECT COUNT(*) AS count FROM vnpay_payment_events", persistPath)[0].results[0].count;
  const finalOrder = query(project, "SELECT id,user_id,recipient_name,total_amount,payment_status,status,checkout_key,payment_provider FROM orders WHERE id=1", persistPath)[0].results;
  const finalItems = query(project, "SELECT id,order_id,product_id,product_name,unit_price,quantity,subtotal FROM order_items WHERE id=1", persistPath)[0].results;
  assert(transactionColumns.includes("payment_state"), "payment_state column missing.");
  assert(transactionColumns.includes("failure_category"), "failure_category column missing.");
  nodeAssert.equal(paymentEventTable.length, 1, "VNPAY payment event table missing.");
  nodeAssert.equal(paymentEventCount, 0, "Unexpected payment events in the synthetic database.");
  nodeAssert.deepEqual(finalOrder, orderAfter, "Payment state migration changed the legacy order.");
  nodeAssert.deepEqual(finalItems, itemBefore, "Payment state migration changed legacy order items.");
  const finalCounts = query(project, countsSql, persistPath);
  nodeAssert.deepEqual(finalCounts, countsBefore, "Payment state migration changed commerce table counts.");
  const finalList = run(project, ["d1", "migrations", "list", project.name, "--local", "--persist-to", persistPath]);
  nodeAssert.match(finalList, /No migrations to apply/i, "Migration ledger reports pending work after 0010.");
  nodeAssert.deepEqual(getPendingMigrationNames(finalList), [], "Applied migration 0010 should not remain pending.");
  console.log("PASS local migrations 0007 and 0010: additive schemas applied; legacy order/items and commerce counts preserved; repeated apply is idempotent.");
}

try {
  await testBackupRestoreAndManifest();
  testMigration0007();
} finally {
  if (originalBackupPath === undefined) delete process.env.HOANGDZ_DEV_D1_BACKUP;
  else process.env.HOANGDZ_DEV_D1_BACKUP = originalBackupPath;
  rmSync(temporaryDirectory, { recursive: true, force: true });
}
