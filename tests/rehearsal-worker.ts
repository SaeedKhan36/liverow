import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

export function rehearsalWorker(url: string, token: string) {
  const dir = mkdtempSync(join(tmpdir(), "liverow-pg-rehearsal-"));
  let script: string;
  try {
    execFileSync("wrangler", [
      "deploy", "scripts/rehearsal/postgres-worker.ts", "--dry-run",
      "--config", "tests/fixtures/wrangler.json", "--outdir", dir,
    ], { stdio: "pipe" });
    script = readFileSync(join(dir, "postgres-worker.js"), "utf8");
  } finally {
    rmSync(dir, { recursive: true });
  }
  return new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script,
    compatibilityDate: "2026-01-01",
    compatibilityFlags: ["nodejs_compat"],
    hyperdrives: { HYPERDRIVE: url },
    durableObjects: { ROOMS: { className: "SyncRoom", useSQLite: true } },
    bindings: { REHEARSAL_TOKEN: token, SYNC_SECRET: crypto.randomUUID() },
  }));
}
