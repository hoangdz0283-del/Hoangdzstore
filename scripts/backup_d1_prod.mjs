import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { appendFileSync, closeSync, createReadStream, createWriteStream, existsSync, lstatSync,
  mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInterface } from "node:readline/promises";
import { isDeepStrictEqual } from "node:util";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const cfg = join(root, "wrangler.jsonc");
const cli = join(root, "node_modules/wrangler/bin/wrangler.js");
const target = {
  worker: "hoangdz-store-api", database: "hoangdzstore-db",
  databaseIdSha256: "1b6e33a11826922d289d7a7e8e073b90aaf68a6a6751de807a85ef161a8f5a4e"
};
const format = {format:"HDZDBK01", cipher:"AES-256-GCM", kdf:"scrypt N=32768 r=8 p=1"};
const sha = data => createHash("sha256").update(data).digest("hex");
const manifest = path => path + ".verified.json";
const readJson = path => JSON.parse(readFileSync(path, "utf8"));
const writeNew = (path, data) => writeFileSync(path, data, {flag:"wx",mode:0o600});
const writeJson = (path, value) => writeNew(path, JSON.stringify(value,null,2));
const assert = (ok, message) => { if (!ok) throw Error(message); };

export function checkTarget(config) {
  const db = config.d1_databases?.find(d => d.binding === "DB");
  assert(config.name === target.worker && db?.database_name === target.database &&
    sha(db.database_id || "") === target.databaseIdSha256, "Production D1 identity mismatch.");
}

function outside(path) {
  assert(isAbsolute(path), "Use an absolute path outside the repository.");
  const resolved = resolve(path);
  const parent = realpathSync(dirname(resolved));
  const rel = relative(root, parent);
  assert(isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep), "Backups must be outside the repository.");
  if (existsSync(resolved)) assert(lstatSync(resolved).isFile(), "Expected a regular file.");
  return resolved;
}

async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// Deliberately suppress Wrangler output: SQL errors can contain customer data.
function d1(args, dir) {
  const result = spawnSync(process.execPath, [cli,"d1",...args], {
    cwd:dir, encoding:"utf8", maxBuffer:32*1024*1024,
    env:{...process.env, WRANGLER_SEND_METRICS:"false", WRANGLER_LOG_PATH:join(dir,"wrangler.log")},
    stdio:["ignore","pipe","ignore"]
  });
  assert(result.status === 0, "D1 " + args[0] + (args.includes("--local") ? " local" : " remote") + " failed.");
  if (!args.includes("--json")) return;
  const sets = JSON.parse(result.stdout);
  assert(sets.length === 1 && sets[0].success && Array.isArray(sets[0].results), "Unexpected D1 query result.");
  return sets[0].results;
}

function snapshot(query) {
  const schema = query("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND substr(name,1,7) <> 'sqlite_' AND substr(name,1,4) <> '_cf_' ORDER BY type,name");
  const tables = schema.filter(row => row.type === "table").map(row => row.name);
  assert(["products","users","orders","order_items","fraud_assessments","vnpay_payment_events","d1_migrations"]
    .every(name => tables.includes(name)), "Incomplete production schema.");
  assert(tables.every(name => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)), "Unexpected table identifier.");
  const [counts] = query("SELECT " + tables.map(name =>
    "(SELECT COUNT(*) FROM [" + name + "]) AS [" + name + "]").join(", "));
  assert(tables.every(name => Number.isSafeInteger(counts?.[name])), "Incomplete row counts.");
  return {schemaSha256:sha(JSON.stringify(schema.map(r=>[r.type,r.name,r.tbl_name,r.sql]))),
    counts};
}

export function restoreSnapshot(sql) {
  const dir = mkdtempSync(join(tmpdir(),"hdz-prod-local-"));
  try {
    const config = join(dir,"wrangler.json");
    writeJson(config,{name:"hdz-restore-only",compatibility_date:"2025-01-01",
      d1_databases:[{binding:"DB",database_name:"restore-only",database_id:"00000000-0000-4000-8000-000000000099"}]});
    const args = ["execute","restore-only","--config",config,"--local","--persist-to",join(dir,"isolated")];
    d1([...args,"--file",sql,"--yes"],dir);
    const query = command => d1([...args,"--json","--command",command],dir);
    assert(query("PRAGMA foreign_key_check").length === 0, "Foreign key violation in restore.");
    return snapshot(query);
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

export async function certifySql(path, expected) {
  const sql = outside(path);
  const hash = await digest(sql);
  assert(isDeepStrictEqual(restoreSnapshot(sql), expected), "Restored schema or row counts differ.");
  assert(await digest(sql) === hash, "SQL changed during restore.");
  writeJson(manifest(sql),{...target,sql,plaintextSha256:hash,snapshot:expected,createdAt:new Date().toISOString()});
}

async function exportProduction(path) {
  assert(process.env.HOANGDZ_ALLOW_PRODUCTION_BACKUP === "YES", "Explicit production backup approval required.");
  checkTarget(readJson(cfg));
  const sql = outside(path);
  assert(sql.endsWith(".sql") && !existsSync(sql) && !existsSync(manifest(sql)), "Use a new .sql path.");
  const dir = mkdtempSync(join(dirname(sql),"hdz-export-"));
  try {
    const args = [target.database,"--remote","--config",cfg];
    const query = command => d1(["execute",...args,"--json","--command",command],dir);
    const before = snapshot(query);
    const temp = join(dir,"export.sql");
    d1(["export",...args,"--output",temp,"--compatibility","d1"],dir);
    assert(isDeepStrictEqual(before,snapshot(query)), "Schema or counts changed during export.");
    // Exclusive destination; never replace a previous backup.
    await pipeline(createReadStream(temp),createWriteStream(sql,{flags:"wx",mode:0o600}));
    await certifySql(sql,before);
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

function crypt(decrypt, password, header) {
  assert(password.length >= 12,"Use at least 12 characters.");
  const key = scryptSync(password,header.subarray(8,24),32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
  try {
    const cipher = (decrypt ? createDecipheriv : createCipheriv)("aes-256-gcm",key,header.subarray(24));
    cipher.setAAD(header);
    return cipher;
  } finally { key.fill(0); }
}

function checkIdentity(meta) {
  assert(Object.entries(target).every(([k,v])=>meta[k]===v), "Wrong backup target.");
}

export async function verifyArchive(path,password,meta=readJson(manifest(outside(path)))) {
  const archive = outside(path);
  checkIdentity(meta);
  const size = statSync(archive).size;
  assert(meta.archivePath === archive && size > 52 && size === meta.archiveBytes &&
    Object.entries(format).every(([k,v])=>meta[k]===v) && await digest(archive) === meta.archiveSha256,
    "Invalid archive metadata or hash.");
  const header = Buffer.alloc(36), tag = Buffer.alloc(16);
  const fd = openSync(archive,"r");
  try {
    assert(readSync(fd,header,0,36,0) === 36 && header.subarray(0,8).equals(Buffer.from(format.format)) &&
      readSync(fd,tag,0,16,size-16) === 16, "Invalid HDZDBK01 header or tag.");
  } finally { closeSync(fd); }
  const decipher = crypt(true,password,header);
  decipher.setAuthTag(tag);
  const dir = mkdtempSync(join(tmpdir(),"hdz-prod-check-"));
  try {
    const sql = join(dir,"restore.sql");
    await pipeline(createReadStream(archive,{start:36,end:size-17}),decipher,
      createWriteStream(sql,{flags:"wx",mode:0o600}));
    assert(await digest(sql) === meta.plaintextSha256, "Decrypted SQL hash mismatch.");
    assert(isDeepStrictEqual(restoreSnapshot(sql),meta.snapshot), "Restored schema or row counts differ.");
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

export async function encryptProduction(path,password) {
  const sql = outside(path);
  const source = readJson(manifest(sql));
  checkIdentity(source);
  assert(source.sql === sql && source.plaintextSha256 === await digest(sql), "SQL identity or hash mismatch.");
  const archive = sql + ".aes256";
  assert(!existsSync(manifest(archive)), "Archive manifest already exists.");
  const header = Buffer.concat([Buffer.from(format.format),randomBytes(16),randomBytes(12)]);
  const cipher = crypt(false,password,header);
  writeNew(archive,header);
  try {
    await pipeline(createReadStream(sql),cipher,createWriteStream(archive,{flags:"a"}));
    appendFileSync(archive,cipher.getAuthTag());
    const meta = {...target,...format,archivePath:archive,archiveBytes:statSync(archive).size,
      archiveSha256:await digest(archive),plaintextSha256:source.plaintextSha256,snapshot:source.snapshot,
      exportedAt:source.createdAt,createdAt:new Date().toISOString()};
    await verifyArchive(archive,password,meta);
    writeJson(manifest(archive),{...meta,restoredToIsolatedLocalDb:true});
  } catch (error) { rmSync(archive,{force:true}); throw error; }
}

async function password(confirm) {
  assert(process.stdin.isTTY && process.stdout.isTTY,"Interactive terminal required.");
  const rl = createInterface({input:process.stdin,terminal:true,historySize:0,
    output:new Writable({write(_data,_encoding,done){done();}})});
  rl.on("SIGINT",()=>rl.close());
  try {
    process.stdout.write("Archive password (12+ characters): ");
    const first = await rl.question("");
    if (confirm) {
      process.stdout.write("\nRepeat password: ");
      assert(first === await rl.question(""),"Passwords differ.");
    }
    return first;
  } finally { rl.close(); process.stdout.write("\n"); }
}

if (resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  const [, , mode, path] = process.argv;
  assert(process.argv.length === 4 && ["export","encrypt","verify"].includes(mode),"Expected export|encrypt|verify and a path.");
  if (mode === "export") await exportProduction(path);
  else if (mode === "encrypt") await encryptProduction(path,await password(true));
  else await verifyArchive(path,await password(false));
  console.log("PASS production backup " + mode + ": isolated D1 schema and row counts verified.");
}
