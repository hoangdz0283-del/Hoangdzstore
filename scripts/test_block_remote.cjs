// Preloaded before importing any remote-capable script in a simulated approval child.
const subprocess = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
function blocked() {
  process.stderr.write("LOCAL_ONLY_REMOTE_ATTEMPT\n");
  process.exit(86);
}
for (const key of ["exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync", "fork"]) {
  subprocess[key] = blocked;
}
globalThis.fetch = blocked;
syncBuiltinESMExports();
