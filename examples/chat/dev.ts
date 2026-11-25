import { writeFileSync } from "node:fs";
import { createProvider } from "./login";
const { keys, token } = await createProvider();
writeFileSync(
  ".dev.vars",
  `SYNC_SECRET=${crypto.randomUUID()}${crypto.randomUUID()}\nLOGIN_KEYS='${keys}'\n`,
  { mode: 0o600 },
);
for (const user of ["ana", "ben", "eve"])
  console.log(`Open as ${user}: http://localhost:8787/#${await token(user)}`);
console.log("ana and ben are members. eve is not.");
