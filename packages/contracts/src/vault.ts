import { z } from "zod";
import { def } from "./registry.ts";

// Moving JobPilot to another Mac: one passphrase-encrypted file with everything personal.

// POST /api/vault/export and /api/vault/import
// `path` is absolute (chosen in the app's file panel). `force` only applies to import: back up and replace existing data.
export const VaultRequest = def(
  "VaultRequest",
  z.object({ path: z.string().min(1), passphrase: z.string().min(8), force: z.boolean().optional() }),
);
export type VaultRequest = z.infer<typeof VaultRequest>;

// `backup` is where the previous data was moved when an import replaced it. After an import, restart the engine.
export const VaultResult = def("VaultResult", z.object({ files: z.number().int(), bytes: z.number().int().optional(), backup: z.string().optional() }));
export type VaultResult = z.infer<typeof VaultResult>;
