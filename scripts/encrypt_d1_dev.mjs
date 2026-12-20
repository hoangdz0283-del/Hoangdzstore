import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdtempSync, openSync, closeSync,
  readFileSync, readSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";
import { createInterface } from "node:readline/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEV_BACKUP_TARGET, assertBackupOutsideRepository, verifyBackupArtifact,
  verifyBackupRestoresLocally, verifyEncryptedBackupArtifact } from "./dev_remote_safety.mjs";

// HDZDBK01 layout: magic[8], salt[16], IV[12], ciphertext, GCM tag[16].
// Authenticate the entire header as AAD. No password or key is persisted.
const magic = Buffer.from("HDZDBK01");
const derive = (password, salt) => scryptSync(password, salt, 32,
  { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function checkArchive(path, password, expectedHash) {
  const size = statSync(path).size;
  const header = Buffer.alloc(36);
  const tag = Buffer.alloc(16);
  const fd = openSync(path, "r");
  try {
    if (size <= 52 || readSync(fd, header, 0, 36, 0) !== 36 ||
        !header.subarray(0, 8).equals(magic) || readSync(fd, tag, 0, 16, size - 16) !== 16)
      throw Error("Invalid archive header or length.");
  } finally { closeSync(fd); }

  const dir = mkdtempSync(join(tmpdir(), "hdz-restore-"));
  const sql = join(dir, "restore.sql");
  try {
    const key = derive(password, header.subarray(8, 24));
    const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(24));
    key.fill(0);
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    await pipeline(createReadStream(path, { start: 36, end: size - 17 }), decipher,
      createWriteStream(sql, { flags: "wx", mode: 0o600 }));
    if (await digest(sql) !== expectedHash) throw Error("Decrypted SQL hash mismatch.");
    verifyBackupRestoresLocally(sql);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function encryptDevBackup(password) {
  if (password.length < 12) throw Error("Use at least 12 characters.");
  const sql = await verifyBackupArtifact();
  const plaintextSha256 = JSON.parse(readFileSync(sql + ".verified.json", "utf8")).sha256;
  const archivePath = assertBackupOutsideRepository(sql + ".aes256");
  const manifest = archivePath + ".verified.json";
  if (existsSync(manifest)) throw Error("Refusing to overwrite an existing manifest.");
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const header = Buffer.concat([magic, salt, iv]);
  const key = derive(password, salt);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  key.fill(0);
  cipher.setAAD(header);
  writeFileSync(archivePath, header, { flag: "wx", mode: 0o600 });
  let createdManifest = false;
  try {
    await pipeline(createReadStream(sql), cipher, createWriteStream(archivePath, { flags: "a" }));
    appendFileSync(archivePath, cipher.getAuthTag());
    const archiveSha256 = await digest(archivePath);
    await checkArchive(archivePath, password, plaintextSha256);
    writeFileSync(manifest, JSON.stringify({
      ...DEV_BACKUP_TARGET, format: "HDZDBK01", cipher: "AES-256-GCM",
      kdf: "scrypt N=32768 r=8 p=1", archivePath, archiveBytes: statSync(archivePath).size,
      archiveSha256, plaintextSha256, restoredToIsolatedLocalDb: true, createdAt: new Date().toISOString()
    }, null, 2), { flag: "wx", mode: 0o600 });
    createdManifest = true;
    return await verifyEncryptedBackupArtifact(archivePath);
  } catch (error) {
    if (createdManifest) rmSync(manifest);
    rmSync(archivePath);
    throw error;
  }
}

async function promptPassword() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("Interactive terminal required.");
  const muted = new Writable({ write(chunk, encoding, done) { done(); } });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: true, historySize: 0 });
  rl.on("SIGINT", () => rl.close());
  try {
    process.stdout.write("Archive password (12+ characters): ");
    const first = await rl.question("");
    process.stdout.write("\nRepeat password: ");
    if (first !== await rl.question("")) throw Error("Passwords differ.");
    return first;
  } finally { rl.close(); process.stdout.write("\n"); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw Error("Usage: npm run d1:backup:dev:encrypt -- <verified.sql>");
  process.env.HOANGDZ_DEV_D1_BACKUP = resolve(process.argv[2]);
  const path = await encryptDevBackup(await promptPassword());
  console.log("Verified encrypted DEV archive:", path);
  console.log("Keep the password separately. The original SQL remains sensitive.");
}
