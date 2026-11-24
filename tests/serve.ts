import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const [app, port] = process.argv.slice(2);
const state = mkdtempSync(join(tmpdir(), "liverow-"));
mkdirSync("test-results/state", { recursive: true });
writeFileSync("test-results/state/" + app, state);
process.chdir("examples/" + app);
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
  ],
  { stderr: "inherit", stdout: "inherit" },
);
process.on("SIGTERM", () => worker.kill());
process.on("SIGINT", () => worker.kill());
await worker.exited;
rmSync(state, { force: true, recursive: true });
