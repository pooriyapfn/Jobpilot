import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { decryptVault, exportVault, importVault } from "../src/vault.ts";

async function makeHome() {
  const home = await mkdtemp(join(tmpdir(), "jp-home-"));
  await mkdir(join(home, "knowledge/resume"), { recursive: true });
  await mkdir(join(home, "data"), { recursive: true });
  await writeFile(join(home, "knowledge/resume/main_resume.md"), "# Resume\n");
  await writeFile(join(home, ".env.local"), "OPENROUTER_API_KEY=secret\n");
  await writeFile(join(home, "profile.json"), '{"a":1}');
  await writeFile(join(home, "knowledge/.DS_Store"), "junk");
  await writeFile(join(home, "unrelated.txt"), "not exported");
  const db = new DatabaseSync(join(home, "data/agent.db"));
  db.exec("create table t(x); insert into t values (42)");
  db.close();
  return home;
}

test("vault round-trips, encrypts, and rejects a wrong passphrase", async () => {
  const src = await makeHome();
  const out = join(await mkdtemp(join(tmpdir(), "jp-out-")), "v.jobpilot");
  const r = await exportVault(src, out, "correct horse battery");
  assert.equal(r.files, 4);
  const raw = await readFile(out);
  assert.ok(!raw.includes("secret") && !raw.includes("Resume"), "ciphertext must not leak plaintext");
  assert.throws(() => decryptVault(raw, "wrong passphrase!"), /wrong passphrase/);

  const dst = await mkdtemp(join(tmpdir(), "jp-dst-"));
  const imp = await importVault(dst, out, "correct horse battery");
  assert.equal(imp.files, 4);
  assert.equal(await readFile(join(dst, "knowledge/resume/main_resume.md"), "utf8"), "# Resume\n");
  assert.equal(((await stat(join(dst, ".env.local"))).mode & 0o777), 0o600);
  assert.deepEqual(await readdir(join(dst, "knowledge")), ["resume"]);
  const db = new DatabaseSync(join(dst, "data/agent.db"), { readOnly: true });
  assert.equal((db.prepare("select x from t").get() as { x: number }).x, 42);
  db.close();
  await assert.rejects(importVault(dst, out, "correct horse battery"), /already has data/);
  const forced = await importVault(dst, out, "correct horse battery", { force: true });
  assert.ok(forced.backup);
});
