// Random writes, lost notifications, revoked access, dropped sockets, evictions, deploys and
// restores. SOAK_SECONDS=3600 SOAK_SEED=7 bun run test tests/soak.test.ts for a long run.
import { test, expect } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { postgresMigration } from "../packages/postgres";
import { localDatabase } from "./postgres";
import { metadata, triggers } from "../packages/d1";
import { topicKey } from "../packages/core";
import { createClient } from "../packages/client";
import rules from "./fixtures/soak.rules";

const seconds = Number(process.env.SOAK_SECONDS ?? 15);
const seed = Number(process.env.SOAK_SEED ?? 1);
if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 16200)
  throw Error("SOAK_SECONDS must be greater than zero and at most 16200");
if (!Number.isSafeInteger(seed))
  throw Error("SOAK_SEED must be a safe integer");
const teams = ["A", "B", "C"],
  users = ["u1", "u2", "u3", "u4", "u5", "u6"];

test.each(["d1", "postgres"])(
  "%s viewers converge and never see revoked data under random failures",
  async (dialect) => {
    const pg = dialect === "postgres";
    let state = seed;
    const random = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
    const listener = createServer();
    await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
    const { port } = listener.address() as { port: number };
    await new Promise((r) => listener.close(r));
    const dir = mkdtempSync(join(tmpdir(), "liverow-soak-"));
    execFileSync(
      "wrangler",
      [
        "deploy",
        "tests/fixtures/soak.ts",
        "--dry-run",
        "--config",
        "tests/fixtures/wrangler.json",
        "--outdir",
        dir,
        "--define",
        "USE_PG:" + pg,
        "--define",
        "CAP:0",
      ],
      { stdio: "pipe" },
    );
    const script = readFileSync(join(dir, "soak.js"), "utf8");
    rmSync(dir, { recursive: true });
    const postgres = pg ? await localDatabase() : undefined;
    const sqlClient = pg
      ? new Client({ connectionString: postgres!.url })
      : undefined;
    await sqlClient?.connect();
    const options = () =>
      convertV4MiniflareOptions({
        name: "soak",
        modules: true,
        script,
        host: "127.0.0.1",
        port,
        compatibilityDate: "2026-01-01",
        compatibilityFlags: ["nodejs_compat"],
        d1Databases: ["DB"],
        hyperdrives: pg ? { HYPERDRIVE: postgres!.url } : {},
        durableObjects: { ROOMS: { className: "SyncRoom", useSQLite: true } },
        bindings: {
          SYNC_SECRET: crypto.randomUUID(),
          PARTS: String(1 + Math.floor(random() * 4)),
        },
      });
    const mf = new Miniflare(options());
    const base = "http://127.0.0.1:" + port;
    const native = { setTimeout, setInterval, WebSocket, fetch };
    const pause = (ms: number) => new Promise((r) => native.setTimeout(r, ms));
    const sockets = new Set<WebSocket>();
    let offline = false;
    const stops: (() => void)[] = [];
    const counts: Record<string, number> = {};
    try {
      await mf.ready;
      // Plain SQL that touches many topics can deadlock with a save, as anyone's could. Try again.
      const settled = async <T>(work: () => Promise<T>): Promise<T> => {
        for (let attempt = 0; ; attempt++)
          try {
            return await work();
          } catch (error) {
            if ((error as { code?: string }).code !== "40P01" || attempt > 9)
              throw error;
          }
      };
      const all = async <T>(sql: string) =>
        sqlClient
          ? ((await settled(() => sqlClient.query(sql))).rows as T[])
          : (await (await mf.getD1Database("DB")).prepare(sql).all<T>())
              .results;
      const run = (sql: string) => all(sql);
      for (const sql of [
        "CREATE TABLE tasks(id INTEGER PRIMARY KEY,team TEXT NOT NULL,seq INTEGER NOT NULL)",
        "CREATE TABLE members(team TEXT NOT NULL,principal TEXT NOT NULL,PRIMARY KEY(team,principal))",
        ...(pg
          ? [postgresMigration(rules)]
          : [
              ...metadata.split(";").filter((s) => s.trim()),
              ...triggers(rules).values(),
            ]),
      ])
        await run(sql);
      // Retry and heartbeat waits run 20 times faster. Session deadlines keep their real length.
      const quick = (ms = 0) => (ms <= 40000 ? ms / 20 : ms);
      globalThis.setTimeout = ((f: () => void, ms?: number, ...rest: []) =>
        native.setTimeout(f, quick(ms), ...rest)) as typeof setTimeout;
      globalThis.setInterval = ((f: () => void, ms?: number, ...rest: []) =>
        native.setInterval(f, quick(ms), ...rest)) as typeof setInterval;
      globalThis.WebSocket = class extends native.WebSocket {
        constructor(url: string | URL, protocol: string) {
          if (offline) throw Error("offline");
          super(url, {
            protocols: [protocol],
            headers: { Origin: base },
          } as any);
          sockets.add(this);
          this.addEventListener("close", () => sockets.delete(this));
        }
      } as typeof WebSocket;
      globalThis.fetch = ((...args: Parameters<typeof fetch>) =>
        offline
          ? Promise.reject(Error("offline"))
          : native.fetch(...args)) as typeof fetch;
      let seq = 0;
      const granted = new Set<string>(),
        revoked = new Map<string, number>();
      const leaks: string[] = [];
      const own = new Set<string>();
      const saving = new Set<Promise<unknown>>();
      let kept = 0,
        undone = 0;
      const viewers = users.flatMap((user) => {
        const client = createClient({
          base,
          headers: () => ({ Authorization: "Bearer " + user }),
        });
        return teams.map((team) => {
          const key = team + user,
            get = () => client.get("team", { team });
          const viewer = { key, team, get, client };
          stops.push(
            client.watch("team", { team }, () => {
              const newest = Math.max(
                0,
                ...((get().data ?? []) as { seq: number }[])
                  .map((r) => r.seq)
                  // What this viewer typed itself is not someone else's data.
                  .filter((seq) => !own.has(key + seq)),
              );
              // Anything written after the revocation must never arrive before access returns.
              if (!granted.has(key) && newest > (revoked.get(key) ?? 0))
                leaks.push(`${key} saw ${newest}`);
            }),
          );
          return viewer;
        });
      });
      const call = async (statement: string) => {
        const res = await native.fetch(base + "/sync/mutate", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer admin",
          },
          body: JSON.stringify({
            name: "sql",
            args: { statement },
            mutationId: crypto.randomUUID(),
          }),
        });
        if (!res.ok) throw Error("save " + res.status);
      };
      // Half of all changes go around the engine, so no notification is sent.
      const change = (sql: string) => (random() < 0.5 ? call(sql) : run(sql));
      const sweep = async () => {
        await (await mf.getWorker()).scheduled({ cron: "* * * * *" });
      };
      const actions: Record<string, [number, () => Promise<unknown>]> = {
        write: [
          50,
          () =>
            change(
              `INSERT INTO tasks VALUES(${Math.floor(random() * 20)},'${pick(teams)}',${++seq}) ON CONFLICT(id) DO UPDATE SET team=excluded.team,seq=excluded.seq`,
            ),
        ],
        // Shown at once, then kept or undone. Not awaited, so many overlap with every other failure.
        guess: [
          15,
          async () => {
            const { client, team, key } = pick(viewers);
            const row = { id: 100 + Math.floor(random() * 8), seq: ++seq };
            own.add(key + row.seq);
            saving.add(
              client
                .mutate(
                  "put",
                  { ...row, team },
                  {
                    optimistic: (show) =>
                      show("team", { team }, (rows) =>
                        [...rows.filter((r: any) => r.id !== row.id), row].sort(
                          (a: any, b: any) => a.id - b.id,
                        ),
                      ),
                  },
                )
                .then(
                  () => kept++,
                  () => undone++,
                ),
            );
          },
        ],
        remove: [
          8,
          () =>
            change(`DELETE FROM tasks WHERE id=${Math.floor(random() * 20)}`),
        ],
        grant: [
          12,
          async () => {
            const team = pick(teams),
              user = pick(users);
            granted.add(team + user);
            await change(
              `INSERT INTO members VALUES('${team}','${user}') ON CONFLICT DO NOTHING`,
            );
          },
        ],
        revoke: [
          12,
          async () => {
            const team = pick(teams),
              user = pick(users);
            await change(
              `DELETE FROM members WHERE team='${team}' AND principal='${user}'`,
            );
            // Earlier rows may still be in flight. Later ones are a leak.
            if (granted.delete(team + user)) revoked.set(team + user, seq);
          },
        ],
        drop: [
          6,
          async () => sockets.forEach((ws) => random() < 0.5 && ws.close()),
        ],
        offline: [
          3,
          async () => {
            offline = true;
            sockets.forEach((ws) => ws.close());
            await run(
              `INSERT INTO tasks VALUES(30,'${pick(teams)}',${++seq}) ON CONFLICT(id) DO UPDATE SET team=excluded.team,seq=excluded.seq`,
            );
            await pause(100);
            offline = false;
          },
        ],
        evict: [
          4,
          () =>
            mf
              .unsafeEvictDurableObject("soak", "SyncRoom", {
                name:
                  "team:" +
                  topicKey(pick(teams)) +
                  pick(["", "\0" + 1, "\0" + 2]),
                webSockets: "hibernate",
              })
              .catch(() => {}),
        ],
        sweep: [4, sweep],
        deploy: [seconds > 60 ? 0.3 : 1, () => mf.setOptions(options())],
        restore: [
          Number(process.env.SOAK_RESTORES ?? 1),
          async () => {
            // The runbook's steps, after a restore that lowered every version.
            const epoch = pg
              ? "gen_random_uuid()::text"
              : "lower(hex(randomblob(16)))";
            await run("UPDATE _sync_topic SET version=1,acked=0");
            await run("UPDATE _sync_meta SET epoch=" + epoch);
            // The epoch is what makes viewers reload, so every topic must be checked after it.
            await run("UPDATE _sync_topic SET acked=0");
          },
        ],
      };
      const total = Object.values(actions).reduce((n, [w]) => n + w, 0);
      const settle = async () => {
        await Promise.all(saving);
        saving.clear();
        let problem = "";
        for (let i = 0; i < 300; i++) {
          if (i % 20 === 0) await sweep();
          const tasks = await all<{ id: number; team: string; seq: number }>(
            "SELECT id,team,seq FROM tasks ORDER BY id",
          );
          const stuck = (
            await all<{ topic: string }>(
              "SELECT topic FROM _sync_topic WHERE version>acked",
            )
          )[0]?.topic;
          problem = stuck ? "pending " + stuck : "";
          for (const { key, team, get } of viewers) {
            const view = get();
            const want = granted.has(key)
              ? JSON.stringify([
                  "live",
                  tasks
                    .filter((t) => t.team === team)
                    .map(({ id, seq }) => ({ id, seq })),
                ])
              : JSON.stringify(["denied", null]);
            const got = JSON.stringify([view.status, view.data ?? null]);
            if (got !== want) problem = `${key} has ${got}, wants ${want}`;
          }
          if (!problem) return;
          await pause(100);
        }
        const state = await all("SELECT topic,version,acked FROM _sync_topic");
        throw Error(`Did not converge: ${problem} ${JSON.stringify(state)}`);
      };
      const until = Date.now() + seconds * 1000;
      const trail: string[] = [];
      let rounds = 0;
      let reported = Date.now();
      while (Date.now() < until || rounds < 2) {
        for (let i = 0; i < 40; i++) {
          let at = random() * total;
          const name = Object.keys(actions).find(
            (k) => (at -= actions[k][0]) < 0,
          )!;
          counts[name] = (counts[name] ?? 0) + 1;
          trail.push(name);
          await actions[name][1]();
          if (random() < 0.3) await pause(random() * 30);
        }
        try {
          await settle();
        } catch (e) {
          throw Error(
            `${(e as Error).message} (seed ${seed}, round ${rounds}, last ${trail.slice(-40).join(" ")})`,
          );
        }
        expect(leaks).toEqual([]);
        rounds++;
        if (Date.now() - reported >= 60000) {
          console.log(JSON.stringify({
            progress: true, seed, dialect, rounds,
            remainingSeconds: Math.max(0, Math.ceil((until - Date.now()) / 1000)),
            kept, undone, ...counts,
          }));
          reported = Date.now();
        }
      }
      console.log(
        JSON.stringify({ seed, dialect, rounds, kept, undone, ...counts }),
      );
    } finally {
      offline = false;
      for (const stop of stops) stop();
      Object.assign(globalThis, native);
      await mf.dispose();
      await sqlClient?.end();
      await postgres?.close();
    }
  },
  seconds * 1000 + 120000,
);
