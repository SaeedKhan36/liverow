import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { expect, test, vi } from "vitest";
import { createClient } from "../packages/client";
import { prepareRehearsal } from "../scripts/rehearse-postgres";
import { rehearsalWorker } from "./rehearsal-worker";

// Exercise the SQL operators actually copy, rather than a second implementation.
function restoreSql(stage: "before-restore" | "after-restore") {
  const block = readFileSync("docs/operations.md", "utf8").split("```sql " + stage + "\n")[1];
  if (!block) throw Error("Missing runbook step " + stage);
  return block.split("```")[0];
}

// Always create our own loopback-only server. Never restore into a configured app database.
test.runIf(process.env.LIVEROW_TEST_RESTORE === "1")(
  "a real PostgreSQL restore refreshes open views, including topics absent from the backup",
  async () => {
    const count = Number(process.env.LIVEROW_RESTORE_VIEWERS ?? 20);
    if (!Number.isInteger(count) || count < 1 || count > 1000)
      throw Error("Use 1 to 1000 viewers");
    const password = crypto.randomUUID();
    const docker = (...args: string[]) => execFileSync("docker", args, {
      env: { ...process.env, POSTGRES_PASSWORD: password },
      encoding: "utf8", timeout: 90000, stdio: "pipe",
    }).trim();
    const host = process.env.DOCKER_HOST ?? docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
    if (!host.startsWith("unix:") || process.env.DOCKER_CONTEXT)
      throw Error("Use a local Docker socket for the restore drill");
    const container = docker("run", "--rm", "-d", "-e", "POSTGRES_PASSWORD",
      "-p", "127.0.0.1::5432", "postgres:18-alpine");
    const stops: (() => void)[] = [];
    let worker: ReturnType<typeof rehearsalWorker> | undefined;
    let db: Client | undefined;
    try {
      const port = docker("port", container, "5432/tcp").split(":").at(-1);
      const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
      await expect.poll(() => {
        try {
          docker("exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres");
          return true;
        } catch { return false; }
      }, { timeout: 30000, interval: 250 }).toBe(true);
      db = new Client({ connectionString: url, query_timeout: 10000 });
      await db.connect();
      await prepareRehearsal(db);
      const kept = crypto.randomUUID(), revoked = crypto.randomUUID(), late = crypto.randomUUID();
      await db.query("INSERT INTO liverow_rehearsal VALUES ($1,10,true),($2,10,false)", [kept, revoked]);
      const token = crypto.randomUUID();
      worker = rehearsalWorker(url, token);
      const base = (await worker.ready).origin;
      const runtime = await worker.getWorker();
      const sweep = async () => {
        expect(await runtime.scheduled({ cron: "* * * * *" })).toMatchObject({ outcome: "ok" });
      };
      await sweep();
      docker("exec", container, "pg_dump", "-U", "postgres", "-Fc", "-f", "/tmp/before.dump", "postgres");
      await db.query("UPDATE liverow_rehearsal SET value=11, reader=true");
      await db.query("INSERT INTO liverow_rehearsal VALUES ($1,12,true)", [late]);
      await sweep();

      let opened = 0;
      vi.stubGlobal("WebSocket", class extends WebSocket {
        constructor(url: string | URL, ticket: string) {
          super(url, { protocols: [ticket], headers: { Origin: base } } as unknown as string[]);
          opened++;
        }
      });
      const watch = (id: string) => {
        const client = createClient({ base, headers: () => ({ Authorization: "Bearer " + token + ".reader" }) });
        stops.push(client.watch("entry", { id }, () => {}));
        return () => client.get("entry", { id });
      };
      const value = (get: ReturnType<typeof watch>) => {
        const view = get();
        return view.status === "live" && (view.data?.[0] as { value: number })?.value;
      };
      const viewers: ReturnType<typeof watch>[] = [];
      const denied = watch(revoked), missing = watch(late);
      const wait = { timeout: 10000, interval: 25 };
      for (let start = 0; start < count; start += 20) {
        for (let i = start; i < Math.min(start + 20, count); i++) viewers.push(watch(kept));
        await expect.poll(() => viewers.every((v) => value(v) === 11), wait).toBe(true);
      }
      await expect.poll(() => value(denied), wait).toBe(11);
      await expect.poll(() => value(missing), wait).toBe(12);

      const start = performance.now();
      await db.query(restoreSql("before-restore"));
      docker("exec", container, "pg_restore", "-U", "postgres", "--clean", "--single-transaction",
        "-d", "postgres", "/tmp/before.dump");
      await db.query(restoreSql("after-restore"));
      await sweep();
      await expect.poll(() => viewers.every((v) => value(v) === 10), wait).toBe(true);
      await expect.poll(denied, wait).toEqual({ status: "denied", data: undefined });
      await expect.poll(missing, wait).toEqual({ status: "denied", data: undefined });
      const restoredMs = Math.round(performance.now() - start);
      const writer = createClient({ base, headers: () => ({ Authorization: "Bearer " + token + ".writer" }) });
      await writer.mutate("advance", { id: kept, rollback: false });
      await expect.poll(() => viewers.every((v) => value(v) === 11), wait).toBe(true);
      const pending = () => db!.query("SELECT topic FROM _sync_topic WHERE version>acked").then(r => r.rows);
      await expect.poll(pending, wait).toEqual([]);
      expect(opened).toBe(count + 2);
      console.log({ viewers: count, denied: 2, restoredMs, opened });
    } finally {
      for (const stop of stops) stop();
      vi.unstubAllGlobals();
      try {
        await worker?.dispose();
        await db?.end();
      } finally {
        docker("rm", "-f", container);
      }
    }
  }, 240000,
);
