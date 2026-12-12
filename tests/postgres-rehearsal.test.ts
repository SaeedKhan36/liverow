import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { Client } from "pg";
import { expect, test } from "vitest";
import { prepareRehearsal, rehearsePostgres } from "../scripts/rehearse-postgres";
import { localDatabase } from "./postgres";

test("the hosted PostgreSQL rehearsal uses the Worker transport and repairs a direct write", async () => {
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
  const postgres = await localDatabase();
  const db = new Client({ connectionString: postgres.url });
  const token = crypto.randomUUID() + crypto.randomUUID();
  let worker: Miniflare | undefined;
  try {
    await db.connect();
    await prepareRehearsal(db);
    await expect(prepareRehearsal(db)).rejects.toThrow("empty schema");
    worker = new Miniflare(convertV4MiniflareOptions({
      modules: true,
      script,
      compatibilityDate: "2026-01-01",
      compatibilityFlags: ["nodejs_compat"],
      hyperdrives: { HYPERDRIVE: postgres.url },
      durableObjects: { ROOMS: { className: "SyncRoom", useSQLite: true } },
      bindings: { REHEARSAL_TOKEN: token, SYNC_SECRET: crypto.randomUUID() },
    }));
    const result = await rehearsePostgres(db, await worker.ready, token, async () => {
      await (await worker!.getWorker()).scheduled({ cron: "* * * * *" });
    });
    expect(result).toEqual({
      liveSave: true,
      singleApply: true,
      rollback: true,
      revoked: true,
      recoveryMs: expect.any(Number),
      reconnected: true,
    });
    expect((await db.query("SELECT id FROM liverow_rehearsal")).rows).toEqual([]);
  } finally {
    await worker?.dispose();
    await db.end();
    await postgres.close();
  }
}, 45000);
