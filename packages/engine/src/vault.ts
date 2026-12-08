// Vault: one passphrase-encrypted file holding everything personal in $JOBPILOT_HOME
// (knowledge/, data/, profile.json, .env.local, .claude/), so JobPilot can move to another Mac.
//
// File layout:  "JPVAULT1\n" | salt(16) | iv(12) | AES-256-GCM ciphertext | tag(16)
// Plaintext:    gzip( u32be manifestLength | manifest JSON | file bytes, concatenated )
// Key:          scrypt(passphrase, salt, N=2^15, r=8, p=1)
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const MAGIC = Buffer.from("JPVAULT1\n");
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const KDF = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

// Top-level entries of $JOBPILOT_HOME that belong to the user. Nothing else is exported.
const INCLUDE = ["knowledge", "data", "profile.json", ".env.local", ".claude"];
const SKIP_NAMES = new Set([".DS_Store", "jobs.db-shm", "jobs.db-wal", "agent.db-shm", "agent.db-wal"]);
const SECRET_FILES = new Set([".env.local", "profile.json"]);

interface ManifestFile {
  path: string;
  size: number;
}
interface Manifest {
  format: 1;
  createdAt: string;
  files: ManifestFile[];
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, 32, KDF);
}

async function walk(dir: string, out: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP_NAMES.has(entry.name) || entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
}

// A copy of a live SQLite file can be torn; VACUUM INTO writes a consistent snapshot.
async function snapshotSqlite(file: string, scratch: string): Promise<string> {
  const target = join(scratch, `${Math.random().toString(36).slice(2)}.db`);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  } finally {
    db.close();
  }
  return target;
}

export async function listVaultSources(home: string): Promise<string[]> {
  const files: string[] = [];
  for (const name of INCLUDE) {
    const p = join(home, name);
    if (!existsSync(p)) continue;
    if ((await stat(p)).isDirectory()) await walk(p, files);
    else files.push(p);
  }
  return files.sort();
}

export async function exportVault(home: string, outFile: string, passphrase: string): Promise<{ files: number; bytes: number }> {
  if (!passphrase) throw new Error("passphrase required");
  const scratch = await mkdtemp(join(tmpdir(), "jobpilot-vault-"));
  try {
    const sources = await listVaultSources(home);
    const manifest: Manifest = { format: 1, createdAt: new Date().toISOString(), files: [] };
    const chunks: Buffer[] = [];
    for (const src of sources) {
      let readFrom = src;
      if (src.endsWith(".db")) {
        try {
          readFrom = await snapshotSqlite(src, scratch);
        } catch {
          readFrom = src; // not a valid SQLite file; copy as is
        }
      }
      const data = await readFile(readFrom);
      manifest.files.push({ path: relative(home, src).split(sep).join("/"), size: data.length });
      chunks.push(data);
    }
    const manifestBuf = Buffer.from(JSON.stringify(manifest));
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(manifestBuf.length);
    const plain = gzipSync(Buffer.concat([lenBuf, manifestBuf, ...chunks]));

    const salt = randomBytes(SALT_LEN);
    const iv = randomBytes(IV_LEN);
    const cipher = createCipheriv("aes-256-gcm", deriveKey(passphrase, salt), iv);
    cipher.setAAD(MAGIC);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    const out = Buffer.concat([MAGIC, salt, iv, body, cipher.getAuthTag()]);

    await mkdir(dirname(resolve(outFile)), { recursive: true });
    await writeFile(outFile, out, { mode: 0o600 });
    return { files: manifest.files.length, bytes: out.length };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export function decryptVault(vault: Buffer, passphrase: string): { manifest: Manifest; blobs: Map<string, Buffer> } {
  if (vault.length < MAGIC.length + SALT_LEN + IV_LEN + TAG_LEN || !vault.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("not a JobPilot vault file");
  }
  let o = MAGIC.length;
  const salt = vault.subarray(o, (o += SALT_LEN));
  const iv = vault.subarray(o, (o += IV_LEN));
  const tag = vault.subarray(vault.length - TAG_LEN);
  const body = vault.subarray(o, vault.length - TAG_LEN);
  let plain: Buffer;
  try {
    const decipher = createDecipheriv("aes-256-gcm", deriveKey(passphrase, salt), iv);
    decipher.setAAD(MAGIC);
    decipher.setAuthTag(tag);
    plain = gunzipSync(Buffer.concat([decipher.update(body), decipher.final()]));
  } catch {
    throw new Error("wrong passphrase or corrupted vault");
  }
  const manifestLen = plain.readUInt32BE(0);
  const manifest = JSON.parse(plain.subarray(4, 4 + manifestLen).toString()) as Manifest;
  if (manifest.format !== 1) throw new Error(`unsupported vault format ${String(manifest.format)}`);
  const blobs = new Map<string, Buffer>();
  let pos = 4 + manifestLen;
  for (const f of manifest.files) {
    blobs.set(f.path, plain.subarray(pos, pos + f.size));
    pos += f.size;
  }
  return { manifest, blobs };
}

export interface ImportOptions {
  force?: boolean;
}

export async function importVault(
  home: string,
  vaultFile: string,
  passphrase: string,
  opts: ImportOptions = {},
): Promise<{ files: number; backup?: string }> {
  const { manifest, blobs } = decryptVault(await readFile(vaultFile), passphrase);
  const homeAbs = resolve(home);
  for (const f of manifest.files) {
    const dest = resolve(homeAbs, f.path);
    const rel = relative(homeAbs, dest);
    if (isAbsolute(f.path) || rel.startsWith("..") || isAbsolute(rel) || !INCLUDE.includes(rel.split(sep)[0])) {
      throw new Error(`refusing unsafe path in vault: ${f.path}`);
    }
  }
  let backup: string | undefined;
  const occupied = INCLUDE.filter((n) => existsSync(join(homeAbs, n)));
  if (occupied.length && !opts.force) {
    throw new Error(`${homeAbs} already has data (${occupied.join(", ")}). Re-run with --force to back it up and replace it.`);
  }
  await mkdir(homeAbs, { recursive: true });
  if (occupied.length) {
    backup = `${homeAbs}.pre-import-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    await mkdir(backup, { recursive: true });
    for (const n of occupied) await rename(join(homeAbs, n), join(backup, n));
  }
  for (const f of manifest.files) {
    const dest = resolve(homeAbs, f.path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, blobs.get(f.path)!);
    if (SECRET_FILES.has(f.path)) await chmod(dest, 0o600);
  }
  return { files: manifest.files.length, backup };
}
