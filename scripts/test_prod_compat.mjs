// Run the unmodified historical Worker and suite with today's 0001–0020 on isolated D1.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readdirSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd:root });
for (const rev of ["c203c3f691ab27ef94fa28ec35c046a6ddaf7f7d","39d606d380ad8590e38fcae2e910e98c2e7c1c60"]) {
  checkRevision(rev);
}

function checkRevision(rev) {
const dir = mkdtempSync(join(root, ".compat-"));
try {
  const files = git("ls-tree", "-r", "--name-only", rev, "workers", "tests/worker.test.ts",
    "tests/apply-migrations.ts","tests/vnpay.test.ts","data/wards","data/vn-provinces.json",
    "vitest.config.ts", "wrangler.test.jsonc").toString().trim().split(/\r?\n/);
  for (const name of files.filter(n => /\.ts$|^wrangler\.test\.jsonc$|^data\/.+\.json$/.test(n))) {
    mkdirSync(dirname(join(dir,name)), {recursive:true});
    writeFileSync(join(dir,name), git("show", rev + ":" + name));
  }
  const migrations = "workers/migrations";
  mkdirSync(join(dir,migrations));
  const names = readdirSync(join(root,migrations)).filter(n => /^\d{4}_.*\.sql$/.test(n) && Number(n.slice(0,4)) <= 20).sort();
  assert.deepEqual(names.map(n => Number(n.slice(0,4))), Array.from({length:20}, (_,i) => i+1));
  for (const name of names) copyFileSync(join(root,migrations,name),join(dir,migrations,name));
  writeFileSync(join(dir,"tests/schema.test.ts"), `
    import {env} from "cloudflare:workers";
    import {it,expect} from "vitest";
    it("loads the four nullable columns on D1", async () => {
      for (const [table, columns] of Object.entries({
        fraud_assessments:["enforcement_action"],
        vnpay_payment_events:["callback_source","vnp_bank_code","vnp_card_type"]
      })) {
        const rows = (await env.DB.prepare("PRAGMA table_info("+table+")").all()).results;
        for (const name of columns) expect(rows.find(r=>r.name===name)).toMatchObject({notnull:0,type:"TEXT"});
      }
    });`);
  const result = spawnSync(process.execPath,[join(root,"node_modules/vitest/vitest.mjs"),"run"],{
    cwd:dir, encoding:"utf8", env:{...process.env,WRANGLER_SEND_METRICS:"false"}
  });
  if (result.error) throw result.error;
  const summary = (result.stdout + result.stderr).split("\n").filter(s =>
    /Test Files|Tests +\d|FAIL |Error:|failed to load|No test files/.test(s));
  console.log(rev.slice(0,7) + " / local 0001–0020",summary.join("\n"));
  if (result.status !== 0) throw Error("Compatibility not verified");
} finally {
  rmSync(dir,{recursive:true,force:true});
}
}
