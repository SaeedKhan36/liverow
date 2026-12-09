import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { Client } from "pg";
import { localDatabase, temporaryDatabase } from "./postgres";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { connect, createServer, type Socket } from "node:net";
import { d1Store, metadata, triggers } from "../packages/d1";
import { postgresStore, postgresMigration } from "../packages/postgres";
import type { Store, Sql, Commit } from "../packages/core";
const previous = crypto.randomUUID();
// Point this at a file holding a PostgreSQL URL to run the store tests on that server, inside a
// temporary database that is created and dropped. Worker tests need a local Hyperdrive and are skipped.
const file = process.env.LIVEROW_POSTGRES_URL_FILE;
const external = file && readFileSync(file, "utf8").trim();
const slow = external ? 10 : 1;
const rules = {
  tasks: { key: "id", topics: ["team:{team}"] },
  members: { key: "id", topics: ["team:{team}"] },
};
for (const dialect of ["d1", "postgres"])
  describe(dialect + " store contract", () => {
    let runtime: Miniflare;
    function worker(connectionString?: string) {
      const dir = mkdtempSync(join(tmpdir(), "liverow-bundle-"));
      try {
        execFileSync(
          "wrangler",
          [
            "deploy",
            "--dry-run",
            "--config",
            "tests/fixtures/wrangler.json",
            "--outdir",
            dir,
            "--define",
            "USE_PG:" + String(pg),
          ],
          { stdio: "pipe" },
        );
        const script = readFileSync(join(dir, "teams.js"), "utf8");
        return new Miniflare(
          convertV4MiniflareOptions({
            name: "teams",
            modules: true,
            script,
            compatibilityDate: "2026-01-01",
            compatibilityFlags: ["nodejs_compat"],
            d1Databases: ["DB"],
            hyperdrives: connectionString
              ? { HYPERDRIVE: connectionString }
              : {},
            durableObjects: {
              ROOMS: { className: "SyncRoom", useSQLite: true },
            },
            bindings: {
              SYNC_SECRET: crypto.randomUUID(),
              SYNC_SECRET_PREVIOUS: previous,
            },
          }),
        );
      } finally {
        rmSync(dir, { force: true, recursive: true });
      }
    }
    let address: string;
    let store: Store,
      stop: () => Promise<void>,
      direct: (sql: string) => Promise<unknown>;
    const pg = dialect === "postgres",
      bind = (n: number) => (pg ? "$" + n : "?");
    const topic = "team:41";
    function commit(id: string, writes: Sql[], guards: Sql[] = []): Commit {
      return {
        id,
        user: "author",
        expires: Date.now() + 60000,
        guards,
        writes,
        result: { id },
        fingerprint: JSON.stringify(writes),
      };
    }
    beforeAll(async () => {
      const tables = [
        "CREATE TABLE tasks(id integer PRIMARY KEY,team text NOT NULL,title text NOT NULL)",
        "CREATE TABLE members(id integer PRIMARY KEY,team text NOT NULL,principal text NOT NULL)",
        "CREATE TABLE fragile(id integer PRIMARY KEY,team text NOT NULL)",
      ];
      if (pg) {
        const { url, close } = external
          ? await temporaryDatabase(external)
          : await localDatabase();
        address = url;
        const c = new Client({ connectionString: url });
        // A serverless database may close an idle connection. The tests then fail on their own.
        c.on("error", () => {});
        stop = async () => {
          await runtime?.dispose();
          await c.end();
          await close();
        };
        await c.connect();
        direct = (sql) => c.query(sql);
        for (const sql of tables) await direct(sql);
        await direct(postgresMigration(rules));
        if (!external) runtime = worker(url);
        store = postgresStore({ connectionString: url });
      } else {
        const mf = (runtime = worker());
        stop = () => mf.dispose();
        const db = await mf.getD1Database("DB");
        direct = (s) => db.prepare(s).run();
        for (const sql of [
          ...tables,
          ...metadata.split(";").filter((s) => s.trim()),
          ...triggers(rules).values(),
        ])
          await direct(sql);
        store = d1Store(db as unknown as D1Database);
      }
    }, 45000 * slow);
    afterAll(async () => stop?.(), 60000);
    test("concurrent retry, guarded rollback, and recovery of direct writes", async () => {
      const m = commit("one", [["INSERT INTO tasks VALUES(1,'A','Task')"]]);
      const outcomes = await Promise.all(
        Array.from({ length: 10 }, () => store.commit(m)),
      );
      expect(outcomes.flatMap((o) => o.changes)).toEqual([
        { topic, version: 1 },
      ]);
      const permission: Sql = [
        `SELECT EXISTS(SELECT 1 FROM members WHERE team=${bind(1)} AND principal=${bind(2)})`,
        "A",
        "author",
      ];
      const change = commit(
        "edit",
        [["UPDATE tasks SET title='Final' WHERE id=1"]],
        [permission],
      );
      await expect(store.commit(change)).rejects.toThrow("denied");
      expect((await store.clock(topic))?.version).toBe(1);
      await direct("INSERT INTO members VALUES(1,'A','author')");
      await store.commit(change);
      const { sets } = await store.snapshot([
        store.clockStatement(topic),
        permission,
        store.limited(["SELECT title FROM tasks"], 1),
      ]);
      expect(Number(sets[0].results[0].version)).toBe(3);
      expect(sets[2].results).toEqual([{ title: "Final" }]);
      expect(await store.pending("")).toEqual([{ topic, version: 3 }]);
      const epoch = String(sets[0].results[0].epoch);
      await store.acknowledge(topic, epoch, 3);
      await direct("DELETE FROM members WHERE id=1");
      await expect(store.commit({ ...change, id: "removed" })).rejects.toThrow(
        "denied",
      );
      expect(await store.pending("")).toEqual([{ topic, version: 4 }]);
      await direct("UPDATE tasks SET team='B' WHERE id=1");
      expect(await store.pending("")).toEqual([
        { topic, version: 5 },
        { topic: "team:42", version: 1 },
      ]);
      await direct("UPDATE _sync_meta SET epoch='restored'");
      await store.acknowledge(topic, epoch, 5);
      expect((await store.clock(topic))?.acked).toBe(3);
    });
    test(
      "concurrent writers to one topic all commit in order",
      async () => {
        const writers = external ? 20 : 40;
        const outcomes = await Promise.all(
          Array.from({ length: writers }, (_, i) =>
            store.commit(
              commit("hot" + i, [
                [`INSERT INTO tasks VALUES(${100 + i},'H','Hot')`],
              ]),
            ),
          ),
        );
        expect(
          outcomes
            .flatMap((o) => o.changes.map((c) => c.version))
            .sort((a, b) => a - b),
        ).toEqual(Array.from({ length: writers }, (_, i) => i + 1));
      },
      30000 * slow,
    );
    test.skipIf(pg && external)(
      "room rechecks team membership after hibernation and denies a revoked reader",
      async () => {
        await direct("INSERT INTO tasks VALUES(7,'C','Private task')");
        await direct("INSERT INTO members VALUES(7,'C','reader')");
        const origin = "http://localhost";
        const post = (path: string) =>
          runtime.dispatchFetch(origin + "/sync/" + path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "team", args: {} }),
          });
        const ticket = (await (await post("ticket")).json()) as {
          ticket: string;
        };
        const ws = (
          await runtime.dispatchFetch(origin + "/sync/socket", {
            headers: {
              Origin: origin,
              Upgrade: "websocket",
              "Sec-WebSocket-Protocol": ticket.ticket,
            },
          })
        ).webSocket!;
        ws.accept();
        const closed = new Promise<number>((resolve) =>
          ws.addEventListener("close", (e) => resolve(e.code), { once: true }),
        );
        const heartbeat = new Promise<string>((resolve) =>
          ws.addEventListener("message", (e) => resolve(String(e.data)), {
            once: true,
          }),
        );
        ws.send("ping");
        expect(await heartbeat).toBe("pong");
        const next = () =>
          new Promise<any>((resolve) =>
            ws.addEventListener(
              "message",
              (e) => resolve(JSON.parse(String(e.data))),
              { once: true },
            ),
          );
        let message = next();
        ws.send(
          JSON.stringify({
            v: 1,
            subId: "team",
            type: "subscribe",
            query: "team",
            args: {},
          }),
        );
        expect(await message).toMatchObject({
          type: "result",
          data: [{ title: "Private task" }],
        });
        // A query that fails in SQL must not hold back the healthy one in the same room.
        message = next();
        ws.send(
          JSON.stringify({
            v: 1,
            subId: "bad",
            type: "subscribe",
            query: "broken",
            args: {},
          }),
        );
        expect(await message).toMatchObject({
          subId: "bad",
          type: "result",
        });
        await direct("DROP TABLE fragile");
        const both: any[] = [];
        const collected = new Promise<void>((resolve) =>
          ws.addEventListener("message", function listen(e) {
            both.push(JSON.parse(String(e.data)));
            if (both.length < 2) return;
            ws.removeEventListener("message", listen as any);
            resolve();
          }),
        );
        await direct("UPDATE tasks SET title='Healthy' WHERE id=7");
        const rooms = await runtime.getDurableObjectNamespace("ROOMS");
        await rooms
          .get(rooms.idFromName("team:43"))
          .fetch("http://room/notify", {
            method: "POST",
            body: JSON.stringify({ topic: "team:43", version: 3 }),
          });
        await collected;
        expect(both.find((m) => m.subId === "team")).toMatchObject({
          type: "result",
          data: [{ title: "Healthy" }],
        });
        expect(both.find((m) => m.subId === "bad")).toMatchObject({
          type: "error",
          retryable: true,
        });
        expect(await store.pending("team:42")).not.toContainEqual(
          expect.objectContaining({ topic: "team:43" }),
        );
        await runtime.unsafeEvictDurableObject("teams", "SyncRoom", {
          name: "team:43",
          webSockets: "hibernate",
        });
        await direct("DELETE FROM members WHERE id=7");
        message = next();
        const ns = await runtime.getDurableObjectNamespace("ROOMS");
        await ns.get(ns.idFromName("team:43")).fetch("http://room/notify", {
          method: "POST",
          body: JSON.stringify({ topic: "team:43", version: 4 }),
        });
        expect(await message).toMatchObject({ type: "denied" });
        expect(await closed).toBe(4003);
        expect((await post("read")).status).toBe(403);
        expect((await post("ticket")).status).toBe(403);
        await direct("INSERT INTO members VALUES(7,'C','reader')");
        expect((await post("ticket")).status).toBe(200);
        ws.close();
      },
      30000 * slow,
    );
    // These check the Worker and its rooms, which are the same over either database.
    if (!pg) {
      test(
        "idle mode checks after writes, recovers, then leaves the database alone",
        async () => {
          const sweep = async () =>
            (await runtime.getWorker()).scheduled({ cron: "* * * * *" });
          const rooms = await runtime.getDurableObjectNamespace("ROOMS");
          const state = (method: string, at?: number) =>
            rooms
              .get(rooms.idFromName("\0sweep"))
              .fetch("http://room/sweep", {
                method,
                body: at === undefined ? undefined : JSON.stringify({ at }),
              })
              .then((r) => r.json() as Promise<{ at: number | null }>);
          const pending = async () => (await store.pending(null)).length;
          await direct("INSERT INTO tasks VALUES(900,'Q','Direct')");
          const waiting = await pending();
          expect(waiting).toBeGreaterThan(0);
          await sweep();
          expect(await pending()).toBe(waiting);
          // A write whose notification was lost: armed, then found by the next check.
          const old = Date.now() - 300000;
          await state("POST", old);
          await sweep();
          expect(await pending()).toBe(0);
          expect((await state("GET")).at).toBe(old);
          await sweep();
          expect((await state("GET")).at).toBe(null);
          await direct("UPDATE tasks SET title='Again' WHERE id=900");
          await sweep();
          expect(await pending()).toBe(1);
          const res = await runtime.dispatchFetch(
            "http://localhost/sync/mutate",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                name: "add",
                args: { id: 901 },
                mutationId: "idle",
              }),
            },
          );
          expect(res.status).toBe(200);
          const at = (await state("GET")).at!;
          expect(at).toBeGreaterThan(old);
          await sweep();
          expect(await pending()).toBe(0);
          // A finished check must not clear a newer write, and a recent write stays armed.
          await state("DELETE", at - 1);
          await sweep();
          expect((await state("GET")).at).toBe(at);
        },
        30000 * slow,
      );
      test("a save reports versions only for topics its caller named", async () => {
        const save = async (id: number, topics?: unknown) => {
          const res = await runtime.dispatchFetch(
            "http://localhost/sync/mutate",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                name: "add",
                args: { id },
                mutationId: "v" + id,
                topics,
              }),
            },
          );
          expect(res.status).toBe(200);
          return res.headers.get("Sync-Versions");
        };
        for (const topics of [undefined, "team:5A", ["team:43"], [{}], []])
          expect(
            await save(800 + Math.floor(Math.random() * 1e5), topics),
          ).toBe(null);
        const value = await save(799, ["team:43", "team:5A"]);
        const clock = await store.clock("team:5A");
        expect(JSON.parse(decodeURIComponent(value!))).toEqual({
          "team:5A": clock!.version,
        });
      });
      test("another allowed site can read and connect, and no other site can", async () => {
        await direct("INSERT INTO members VALUES(70,'C','reader')");
        const site = "https://app.example";
        const call = (origin: string, method = "POST") =>
          runtime.dispatchFetch("http://localhost/sync/ticket", {
            method,
            headers: { Origin: origin, "Content-Type": "application/json" },
            body:
              method === "POST"
                ? JSON.stringify({ name: "team", args: {} })
                : undefined,
          });
        const allow = "Access-Control-Allow-Origin";
        const preflight = await call(site, "OPTIONS");
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get(allow)).toBe(site);
        for (const origin of ["https://evil.example", site + ".evil", "null"]) {
          const refused = await call(origin);
          expect(refused.status).toBe(403);
          expect(refused.headers.get(allow)).toBe(null);
          expect((await call(origin, "OPTIONS")).status).toBe(403);
        }
        const res = await call(site);
        expect(res.headers.get(allow)).toBe(site);
        const { ticket } = (await res.json()) as { ticket: string };
        const connect = (origin: string) =>
          runtime.dispatchFetch("http://localhost/sync/socket", {
            headers: {
              Origin: origin,
              Upgrade: "websocket",
              "Sec-WebSocket-Protocol": ticket,
            },
          });
        // A ticket works only on the site it was issued to.
        expect((await connect("http://localhost")).status).toBe(403);
        expect((await connect("https://evil.example")).status).toBe(403);
        const ok = await connect(site);
        expect(ok.status).toBe(101);
        ok.webSocket!.accept();
        ok.webSocket!.close();
      });
      test("a ticket signed with the previous secret still connects during rotation", async () => {
        const ticket = async (secret: string) => {
          const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
          const payload = b64(
            new TextEncoder().encode(
              JSON.stringify({
                user: { id: "reader", expires: Date.now() + 60000 },
                topic: "team:43",
                origin: "http://localhost",
                until: Date.now() + 60000,
              }),
            ),
          );
          const key = await crypto.subtle.importKey(
            "raw",
            new TextEncoder().encode(secret),
            { name: "HMAC", hash: "SHA-256" },
            false,
            ["sign"],
          );
          const sig = await crypto.subtle.sign(
            "HMAC",
            key,
            new TextEncoder().encode(payload),
          );
          return payload + "." + b64(new Uint8Array(sig));
        };
        const connect = async (secret: string) =>
          runtime.dispatchFetch("http://localhost/sync/socket", {
            headers: {
              Origin: "http://localhost",
              Upgrade: "websocket",
              "Sec-WebSocket-Protocol": await ticket(secret),
            },
          });
        const ok = await connect(previous);
        expect(ok.status).toBe(101);
        ok.webSocket!.accept();
        ok.webSocket!.close();
        expect((await connect(crypto.randomUUID())).status).toBe(403);
      });
      test(
        "an unchanged result is confirmed without resending it, only to clients that ask",
        async () => {
          await direct("INSERT INTO tasks VALUES(500,'C','Same')");
          await direct(
            "DELETE FROM members WHERE team='C' AND principal='reader'",
          );
          await direct("INSERT INTO members VALUES(501,'C','reader')");
          const origin = "http://localhost";
          const rooms = await runtime.getDurableObjectNamespace("ROOMS");
          const notify = () =>
            rooms.get(rooms.idFromName("team:43")).fetch("http://room/notify", {
              method: "POST",
              body: JSON.stringify({ topic: "team:43" }),
            });
          const open = async (unchanged?: boolean) => {
            const res = await runtime.dispatchFetch(origin + "/sync/ticket", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: "team", args: {} }),
            });
            const { ticket } = (await res.json()) as { ticket: string };
            const ws = (
              await runtime.dispatchFetch(origin + "/sync/socket", {
                headers: {
                  Origin: origin,
                  Upgrade: "websocket",
                  "Sec-WebSocket-Protocol": ticket,
                },
              })
            ).webSocket!;
            const seen: any[] = [];
            ws.accept();
            ws.addEventListener("message", (e) =>
              seen.push(JSON.parse(String(e.data))),
            );
            ws.send(
              JSON.stringify({
                v: 1,
                subId: "s",
                type: "subscribe",
                query: "team",
                args: {},
                unchanged,
                patch: unchanged,
              }),
            );
            return {
              ws,
              next: () =>
                vi
                  .waitFor(() => expect(seen.length).toBeGreaterThan(0))
                  .then(() => seen.shift()),
            };
          };
          const old = await open(),
            current = await open(true);
          const first = await current.next();
          expect(first.type).toBe("result");
          expect((await old.next()).type).toBe("result");
          // The topic changes, but this query's rows do not.
          const unrelated = (id: number) =>
            direct(`INSERT INTO members VALUES(${id},'C','other${id}')`);
          await unrelated(502);
          await notify();
          const same = await current.next();
          expect(same).toMatchObject({ type: "current", base: first.version });
          expect(same.version).toBeGreaterThan(first.version);
          expect(same.data).toBeUndefined();
          expect(await old.next()).toMatchObject({
            type: "result",
            version: same.version,
            data: first.data,
          });
          // Hibernation keeps what was sent.
          await runtime.unsafeEvictDurableObject("teams", "SyncRoom", {
            name: "team:43",
            webSockets: "hibernate",
          });
          await unrelated(503);
          await notify();
          const later = await current.next();
          expect(later).toMatchObject({ type: "current", base: same.version });
          await direct("UPDATE tasks SET title='Different' WHERE id=500");
          await notify();
          const changed = await current.next();
          expect(changed.type).toBe("result");
          expect(JSON.stringify(changed.data)).toContain("Different");
          await direct(
            "INSERT INTO tasks VALUES " +
              Array.from(
                { length: 30 },
                (_, i) => `(${600 + i},'C','Row ${i}')`,
              ),
          );
          await notify();
          expect((await current.next()).type).toBe("result");
          while ((await old.next()).data.length < 30);
          // One changed row among many is sent alone, and rebuilds the same list.
          await direct("UPDATE tasks SET title='One' WHERE id=610");
          await notify();
          const full = await old.next(),
            patch = await current.next();
          expect(patch.type).toBe("patch");
          expect(JSON.stringify(patch).length).toBeLessThan(
            JSON.stringify(full).length / 2,
          );
          // A newcomer reads a change that was never announced, so the two viewers now differ.
          await direct("UPDATE tasks SET title='Two' WHERE id=611");
          const late = await open(true);
          expect((await late.next()).type).toBe("result");
          await direct("UPDATE tasks SET title='Three' WHERE id=612");
          await notify();
          expect(await late.next()).toMatchObject({ type: "patch" });
          expect(await current.next()).toMatchObject({
            type: "result",
            data: (await old.next()).data,
          });
          late.ws.close();
          old.ws.close();
          current.ws.close();
        },
        30000 * slow,
      );
    }
    test("a refused guard writes nothing at all", async () => {
      const before = (await store.clock(topic))?.version;
      const refusals = pg
        ? ["SELECT false", "SELECT NULL::boolean", "SELECT true WHERE false"]
        : ["SELECT 0", "SELECT NULL", "SELECT 1 WHERE 1=0"];
      for (const [n, refused] of refusals.entries())
        await expect(
          store.commit(
            commit(
              "refused" + n,
              [["INSERT INTO tasks VALUES(950,'A','No')"]],
              [[pg ? "SELECT true" : "SELECT 1"], [refused]],
            ),
          ),
        ).rejects.toMatchObject({ status: 403 });
      expect((await store.clock(topic))?.version).toBe(before);
      // Writes after a refused guard do not run, so their own errors cannot hide the refusal.
      await expect(
        store.commit(
          commit(
            "refused-error",
            [["INSERT INTO missing_table VALUES(1)"]],
            [[pg ? "SELECT false" : "SELECT 0"]],
          ),
        ),
      ).rejects.toMatchObject({ status: 403 });
      if (pg) {
        await direct("CREATE SEQUENCE ran");
        const touch = (id: string, guard: string) =>
          store.commit(commit(id, [["SELECT nextval('ran')"]], [[guard]]));
        await touch("allowed", "SELECT true");
        await expect(touch("refused", "SELECT false")).rejects.toMatchObject({
          status: 403,
        });
        // A repeat does not run its writes either.
        await touch("allowed", "SELECT true");
        expect(
          (await store.snapshot([["SELECT last_value FROM ran"]])).sets[0]
            .results,
        ).toEqual([{ last_value: "1" }]);
      }
      // The same ID is free to succeed later, so nothing was recorded.
      const ok = commit("refused0", [
        ["INSERT INTO tasks VALUES(951,'W','Yes')"],
      ]);
      expect((await store.commit(ok)).changes).toHaveLength(1);
    });
    test.runIf(pg && !external)(
      "a connection that never confirms closing does not hold up a save",
      async () => {
        const target = new URL(address);
        const sockets: Socket[] = [];
        // Forwards data but never the end of the stream, like a lost close reply.
        const proxy = createServer({ allowHalfOpen: true }, (near) => {
          const far = connect(Number(target.port), target.hostname);
          sockets.push(near, far);
          for (const s of [near, far]) s.on("error", () => {});
          near.pipe(far, { end: false });
          far.pipe(near, { end: false });
        });
        await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
        try {
          const via = new URL(address);
          via.port = String((proxy.address() as { port: number }).port);
          const save = postgresStore({ connectionString: via.href }).commit(
            commit("half-open", [
              ["INSERT INTO tasks VALUES(970,'Y','Half open')"],
            ]),
          );
          const late = new Promise((r) => setTimeout(r, 3000, "stuck"));
          expect(await Promise.race([save, late])).toMatchObject({
            result: { id: "half-open" },
          });
        } finally {
          for (const s of sockets) s.destroy();
          await new Promise((r) => proxy.close(r));
        }
      },
      10000,
    );
    test.runIf(pg && !external)(
      "an acknowledgement that overlaps a restore never marks the restored topic as handled",
      async () => {
        await direct("INSERT INTO tasks VALUES(990,'R','Restored')");
        const clock = (await store.clock("team:52"))!;
        const other = new Client({ connectionString: address });
        await other.connect();
        try {
          // A save holds the topic's row, so the acknowledgement has to wait.
          await other.query("BEGIN");
          await other.query(
            "UPDATE _sync_topic SET version=version WHERE topic='team:52'",
          );
          const late = store.acknowledge("team:52", clock.epoch, 900);
          await vi.waitFor(async () => {
            const waiting = (await direct(
              "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%_sync_topic%'",
            )) as { rows: unknown[] };
            expect(waiting.rows.length).toBeGreaterThan(0);
          });
          // The restore changes the epoch and marks the topic as waiting, meanwhile.
          const epoch = direct(
            "UPDATE _sync_meta SET epoch='after-restore-" + Date.now() + "'",
          );
          await new Promise((r) => setTimeout(r, 300));
          await other.query(
            "UPDATE _sync_topic SET version=1,acked=0 WHERE topic='team:52'",
          );
          await other.query("COMMIT");
          await Promise.all([late, epoch]);
          const after = (await store.clock("team:52"))!;
          expect(after).toMatchObject({ version: 1, acked: 0 });
        } finally {
          await other.end();
        }
      },
      20000,
    );
  });
