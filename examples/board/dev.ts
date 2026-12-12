// Local secret for Wrangler's local-only bindings. It survives restarts.
import { existsSync, writeFileSync } from "node:fs";
if (!existsSync(".dev.vars"))
  writeFileSync(
    ".dev.vars",
    `SYNC_SECRET=${crypto.randomUUID()}${crypto.randomUUID()}\n`,
    { flag: "wx", mode: 0o600 },
  );
const base = "http://localhost:8787";
console.log(`
  LiveRow board

  Ava   ${base}/?as=ava
  Ben   ${base}/?as=ben
  Both  ${base}/?split
`);
