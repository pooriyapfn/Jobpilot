// Engine entry point:  engine serve [--port N] [--exit-on-stdin-close]
//
// Starts the HTTP API on 127.0.0.1 and prints ONE line on stdout:
//   {"port":51234,"token":"…","apiVersion":1}
// Everything else the engine logs goes to stderr. Token: $JOBPILOT_TOKEN if set, else random.
import { randomBytes } from "node:crypto";
import { API_VERSION, EngineReady } from "@jobpilot/contracts";

const [command, ...args] = process.argv.slice(2);

if (command === "vault-export" || command === "vault-import") {
  const { config } = await import("./config.ts");
  const { exportVault, importVault } = await import("./vault.ts");
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) {
    console.error(`usage: engine ${command} <file.jobpilot>${command === "vault-import" ? " [--force]" : ""}\n(passphrase from $JOBPILOT_VAULT_PASSPHRASE, else prompted)`);
    process.exit(2);
  }
  try {
    const pass = process.env.JOBPILOT_VAULT_PASSPHRASE || (await askPassphrase(command === "vault-export"));
    if (command === "vault-export") {
      const r = await exportVault(config.home, file, pass);
      console.error(`Exported ${r.files} files (${(r.bytes / 1e6).toFixed(1)} MB) from ${config.home} to ${file}`);
    } else {
      const r = await importVault(config.home, file, pass, { force: args.includes("--force") });
      console.error(`Imported ${r.files} files into ${config.home}${r.backup ? `\nPrevious data moved to ${r.backup}` : ""}`);
    }
    process.exit(0);
  } catch (e) {
    console.error(`vault: ${(e as Error).message}`);
    process.exit(1);
  }
}

async function askPassphrase(confirm: boolean): Promise<string> {
  const { createInterface } = await import("node:readline");
  const ask = (q: string) =>
    new Promise<string>((res) => {
      const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
      const w = (rl as unknown as { _writeToOutput: (s: string) => void });
      w._writeToOutput = (s) => { if (s.includes(q)) process.stderr.write(s); };
      rl.question(q, (a) => { process.stderr.write("\n"); rl.close(); res(a); });
    });
  const p = await ask("Vault passphrase: ");
  if (p.length < 8) throw new Error("passphrase must be at least 8 characters");
  if (confirm && (await ask("Repeat passphrase: ")) !== p) throw new Error("passphrases do not match");
  return p;
}

if (command !== "serve") {
  console.error("usage: engine serve [--port N] [--exit-on-stdin-close] | vault-export <file> | vault-import <file> [--force]");
  process.exit(command ? 2 : 0);
}

console.log = console.error; // stdout is reserved for the ready line

const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const port = Number(flag("--port") ?? process.env.JOBPILOT_PORT ?? 0);
const token = process.env.JOBPILOT_TOKEN || randomBytes(32).toString("hex");

// Imported lazily: loading the server opens (and creates) the database, which vault-import must avoid.
const { startServer } = await import("./server/server.ts");
const server = await startServer({ port, token });
process.stdout.write(JSON.stringify(EngineReady.parse({ port: server.port, token, apiVersion: API_VERSION })) + "\n");

const shutdown = () => server.close().finally(() => process.exit(0));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
if (args.includes("--exit-on-stdin-close")) {
  // The app owns our stdin pipe: when it exits or crashes, so do we.
  process.stdin.resume();
  process.stdin.on("end", shutdown);
}
