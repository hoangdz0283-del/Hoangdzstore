import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkTarget, certifySql, encryptProduction, restoreSnapshot, verifyArchive } from "./backup_d1_prod.mjs";

test("reject wrong production identity and in-repo backups without invoking remote commands", async () => {
  const config = JSON.parse(readFileSync("wrangler.jsonc","utf8"));
  checkTarget(config);
  assert.throws(()=>checkTarget({...config,name:"hoangdz-store-api-dev"}), /identity/);
  config.d1_databases[0].database_id = "wrong";
  assert.throws(()=>checkTarget(config), /identity/);
  await assert.rejects(certifySql(resolve("fixture.sql"),{}), /outside/);
});

test("HDZDBK01 local D1 restore, schema/count checks, integrity and overwrite guards", async t => {
  const dir = mkdtempSync(join(tmpdir(),"prod-synthetic-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const sql = join(dir,"synthetic.sql");
  const archive = sql+".aes256";
  const manifest = archive+".verified.json";
  const pass = randomBytes(24).toString("hex");
  const files = readdirSync("workers/migrations").filter(name => /^\d{4}_.*\.sql$/.test(name) && Number(name.slice(0,4)) <= 18).sort();
  assert.equal(files.length,18);
  writeFileSync(sql,files.map(name=>readFileSync(join("workers/migrations",name),"utf8")).join("\n")+
    "\nCREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);\n"+
    "INSERT INTO products(name,category,price) VALUES('A','demo',10),('B','demo',20);\n");
  const expected = restoreSnapshot(sql);
  assert.equal(expected.counts.products,2);
  assert.equal(expected.counts.orders,0);
  await assert.rejects(certifySql(sql,{...expected,schemaSha256:"wrong"}),/schema or row counts/);
  await assert.rejects(certifySql(sql,{...expected,counts:{...expected.counts,orders:1}}),/schema or row counts/);
  assert.equal(existsSync(sql+".verified.json"),false);
  await certifySql(sql,expected);
  await assert.rejects(encryptProduction(sql,"short"),/12 characters/);
  await encryptProduction(sql,pass);
  const bytes = readFileSync(archive);
  assert.equal(bytes.subarray(0,8).toString(),"HDZDBK01");
  assert.equal(bytes.length,readFileSync(sql).length+52);
  const meta = JSON.parse(readFileSync(manifest,"utf8"));
  assert.equal(meta.restoredToIsolatedLocalDb,true);
  assert.equal(JSON.stringify(meta).includes(pass),false);
  await verifyArchive(archive,pass);
  await assert.rejects(encryptProduction(sql,pass),/already exists/);
  await assert.rejects(verifyArchive(archive,pass+"x"),/authenticat/i);
  bytes[40] ^= 1;
  writeFileSync(archive,bytes);
  await assert.rejects(verifyArchive(archive,pass),/hash/);
  meta.archiveSha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(manifest,JSON.stringify(meta));
  await assert.rejects(verifyArchive(archive,pass),/authenticat/i);
  writeFileSync(sql,"-- changed");
  await assert.rejects(encryptProduction(sql,pass),/hash/);
});
