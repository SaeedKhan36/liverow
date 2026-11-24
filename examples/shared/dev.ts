// Local credentials live alongside Wrangler's local-only bindings and survive restarts.
import { existsSync, writeFileSync } from "node:fs";
if (!existsSync(".dev.vars")) {
  const password = crypto.randomUUID();
  writeFileSync(
    ".dev.vars",
    `SYNC_SECRET=${crypto.randomUUID()}\nDEMO_PASSWORD=${password}\nSTUDENT_PASSWORD=${crypto.randomUUID()}\n`,
    { flag: "wx", mode: 0o600 },
  );
  console.log("Local editor password: " + password);
}
