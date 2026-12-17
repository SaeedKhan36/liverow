import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const [app, port] = process.argv.slice(2);
const parts = Number(process.env.LIVEROW_LOAD_PARTS ?? 1);
if (!Number.isInteger(parts) || parts < 1 || parts > 64)
  throw Error("LIVEROW_LOAD_PARTS must be a whole number from 1 to 64");
const state = mkdtempSync(join(tmpdir(), "liverow-"));
mkdirSync("test-results/state", { recursive: true });
writeFileSync("test-results/state/" + app, state);
// The website lives outside the examples folder.
process.chdir(app === "site" ? "site" : "examples/" + app);
const bundle = await Bun.build({
  entrypoints: ["browser.ts"],
  outdir: "public",
  target: "browser",
});
if (!bundle.success) throw Error(bundle.logs.join("\n"));
const migration = Bun.spawnSync([
  "wrangler",
  "d1",
  "migrations",
  "apply",
  "DB",
  "--local",
  "--persist-to",
  state,
]);
if (migration.exitCode) throw Error(migration.stderr.toString());
// The chat sample needs a login provider. The tests read ready-made tokens from this file.
let login: string[] = [];
if (app === "chat") {
  const { createProvider } = await import("../examples/chat/login");
  const { keys, token } = await createProvider();
  const tokens = Object.fromEntries(
    await Promise.all(
      ["ana", "ben", "eve"].map(async (user) => [user, await token(user)]),
    ),
  );
  writeFileSync(
    import.meta.dir + "/../test-results/state/chat-tokens",
    JSON.stringify({ ...tokens, expired: await token("ana", -60) }),
  );
  login = ["--var", "LOGIN_KEYS:" + keys];
}
const worker = Bun.spawn(
  [
    "wrangler",
    "dev",
    "--local",
    "--persist-to",
    state,
    "--port",
    port,
    "--test-scheduled",
    "--var",
    "SYNC_SECRET:" + crypto.randomUUID(),
    "--var",
    "DEMO_PASSWORD:integration-only",
    "--var",
    "STUDENT_PASSWORD:integration-student",
    ...(app === "shop" ? ["--var", "ORDER_PARTS:" + parts] : []),
    ...login,
  ],
  { stderr: "inherit", stdout: "inherit" },
);
process.on("SIGTERM", () => worker.kill());
process.on("SIGINT", () => worker.kill());
await worker.exited;
rmSync(state, { force: true, recursive: true });
