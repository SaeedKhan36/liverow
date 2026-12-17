import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { Client } from "pg";
import { expect, test } from "vitest";
import { prepareRehearsal, rehearsePostgres } from "../scripts/rehearse-postgres";
import { localDatabase } from "./postgres";

// Interrupt only a session waiting on our own lock in the disposable test database.
async function interruptSweep(
  db: Client,
  sweep: () => Promise<unknown>,
  lock: "ACCESS EXCLUSIVE" | "SHARE",
) {
  await db.query("BEGIN");
  try {
    await db.query("LOCK TABLE _sync_topic IN " + lock + " MODE");
    const outcome = sweep();
    await expect.poll(async () => {
      const { rows } = await db.query(
        `SELECT pg_terminate_backend(pid) AS stopped FROM pg_locks
         WHERE relation='_sync_topic'::regclass AND NOT granted
         AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
         AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`,
      );
      return rows[0]?.stopped;
    }, { timeout: 5000, interval: 25 }).toBe(true);
    expect(await outcome).toMatchObject({ outcome: "exception" });
  } finally {
    await db.query("ROLLBACK");
  }
  const pending = await db.query("SELECT topic FROM _sync_topic WHERE version>acked");
  expect(pending.rows).toHaveLength(1);
}

test("PostgreSQL recovery survives interrupted backlog reads and acknowledgements", async () => {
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
      const runtime = await worker!.getWorker();
      const sweep = () => runtime.scheduled({ cron: "* * * * *" });
      // Stop the pending SELECT, then let delivery finish and stop only the ack UPDATE.
      await interruptSweep(db, sweep, "ACCESS EXCLUSIVE");
      await interruptSweep(db, sweep, "SHARE");
      expect(await sweep()).toMatchObject({ outcome: "ok" });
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
