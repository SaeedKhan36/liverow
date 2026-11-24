import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getPlatformProxy } from "wrangler";
import type { Miniflare } from "miniflare";
import { readdirSync, readFileSync } from "node:fs";
import { readSnapshot } from "../packages/d1/snapshot";
import { d1Store } from "../packages/d1/store";

for (const app of ["courses", "shop"])
  describe(app, () => {
    let dispose: () => Promise<void>;
    let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
    const run = (sql: string) => db.prepare(sql).run();
    beforeAll(async () => {
      const platform = await getPlatformProxy<{ DB: typeof db }>({
        configPath: "examples/" + app + "/wrangler.json",
        persist: false,
      });
      dispose = platform.dispose;
      db = platform.env.DB;
      const dir = "examples/" + app + "/migrations";
      for (const file of readdirSync(dir).sort()) {
        const statements = readFileSync(dir + "/" + file, "utf8")
          .trim()
          .split(
            /;\n(?=CREATE |INSERT OR IGNORE INTO _sync_meta|DROP TRIGGER)/,
          );
        await db.batch(statements.map((s) => db.prepare(s)));
      }
    });
    afterAll(async () => dispose?.());
    test("an idle minute check reads little and expired history drains in batches", async () => {
      let reads = 0;
      // Count what D1 would bill for each statement the adapter runs.
      const counted = {
        withSession: () => ({
          prepare: (sql: string) => {
            const wrap = (st: any): any => ({
              bind: (...v: unknown[]) => wrap(st.bind(...v)),
              run: async () => {
                const r = await st.run();
                reads += r.meta.rows_read;
                return r;
              },
              all: async () => {
                const r = await st.all();
                reads += r.meta.rows_read;
                return r;
              },
            });
            return wrap(db.prepare(sql));
          },
        }),
      };
      const store = d1Store(counted as unknown as D1Database);
      const fill = (into: string, columns: string, n: number) =>
        run(
          `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${n}) INSERT INTO ${into} SELECT ${columns} FROM n`,
        );
      const log = "_sync_log(topic,version,table_name,row_id,op,created_at)";
      const mutation = "_sync_mutation(user_id,mutation_id,created_at)";
      const count = async (table: string) =>
        (await db
          .prepare("SELECT count(*) n FROM " + table)
          .first<{ n: number }>())!.n;
      try {
        await fill(log, "'t',i,'a','1','U',unixepoch()-700000", 700);
        await fill(mutation, "'u','old'||i,unixepoch()-700000", 700);
        await fill(log, "'t',i,'a','1','U',unixepoch()", 5000);
        await fill(mutation, "'u',i,unixepoch()", 5000);
        await fill("_sync_topic(topic,version,acked)", "'quiet'||i,1,1", 5000);
        await store.cleanup();
        expect(await count("_sync_log")).toBe(5200);
        expect(await count("_sync_mutation")).toBe(5200);
        await store.cleanup();
        expect(await count("_sync_log")).toBe(5000);
        expect(await count("_sync_mutation")).toBe(5000);
        reads = 0;
        await store.cleanup();
        expect(await store.pending(null)).toEqual([]);
        expect(reads).toBeLessThan(20);
        await run("UPDATE _sync_topic SET version=2 WHERE topic='quiet42'");
        expect(await store.pending(null)).toEqual([
          { topic: "quiet42", version: 2 },
        ]);
        expect(await store.pending("quiet42")).toEqual([]);
      } finally {
        for (const t of ["_sync_log", "_sync_mutation", "_sync_topic"])
          await run("DELETE FROM " + t);
      }
    });

    test("each affected topic advances exactly once per changed row", async () => {
      async function versions() {
        const { results } = await db
          .prepare("SELECT topic, version FROM _sync_topic")
          .all();
        return Object.fromEntries(results.map((r) => [r.topic, r.version]));
      }
      async function change(sql: string, ...topics: string[]) {
        const before = await versions();
        for (const topic of topics) before[topic] = (before[topic] ?? 0) + 1;
        await run(sql);
        expect(await versions()).toEqual(before);
      }
      if (app === "courses") {
        await change(
          "INSERT INTO courses VALUES('a','A'),('b','B')",
          "course:61",
          "catalog",
          "course:62",
          "catalog",
        );
        await change("INSERT INTO lectures VALUES('l','a','one')", "course:61");
        await change(
          "INSERT INTO lectures VALUES('l','a','two') ON CONFLICT(id) DO UPDATE SET title=excluded.title",
          "course:61",
        );
        await change(
          "INSERT OR REPLACE INTO lectures VALUES('l','b','three')",
          "course:61",
          "course:62",
        );
        await change("UPDATE lectures SET course_id=NULL", "course:62");
        await change("UPDATE lectures SET course_id='a'", "course:61");
        await change(
          "DELETE FROM courses WHERE id='a'",
          "catalog",
          "course:61",
          "course:61",
        );
      } else {
        await change(
          "INSERT INTO products VALUES(1,1),(2,2)",
          "product:31",
          "product:32",
          "inventory",
          "inventory",
        );
        await change("INSERT INTO orders VALUES(1,'open')", "order:31");
        await change(
          "INSERT INTO order_lines VALUES(1,1,7)",
          "order:31",
          "product:31",
        );
        await change(
          "UPDATE order_lines SET product_id=2",
          "product:31",
          "product:32",
          "order:31",
        );
        await change(
          "INSERT INTO order_lines VALUES(1,2,3) ON CONFLICT DO UPDATE SET quantity=3",
          "order:31",
          "product:32",
        );
        await change(
          "INSERT OR REPLACE INTO order_lines VALUES(1,2,4)",
          "order:31",
          "product:32",
        );
        await change(
          "DELETE FROM orders",
          "order:31",
          "order:31",
          "product:32",
        );
      }
    });
    test("failed batch rolls back writes, log and clocks", async () => {
      const state = async () =>
        (
          await db.batch(
            [
              "_sync_log",
              "_sync_topic",
              app === "courses" ? "courses" : "products",
            ].map((t) => db.prepare("SELECT * FROM " + t)),
          )
        ).map((r) => r.results);
      const before = await state();
      await expect(
        db.batch([
          db.prepare(
            app === "courses"
              ? "UPDATE courses SET title='x'"
              : "UPDATE products SET stock=0",
          ),
          db.prepare("INSERT INTO _sync_guard VALUES(0)"),
        ]),
      ).rejects.toThrow();
      expect(await state()).toEqual(before);
    });
    test("concurrent reads pair data with its committed clock", async () => {
      const table = app === "courses" ? "courses" : "products";
      const value = app === "courses" ? "title" : "stock";
      const id = app === "courses" ? "'z'" : 9;
      const topic = app === "courses" ? "course:7A" : "product:39";
      await run(`INSERT INTO ${table} VALUES(${id},1)`);
      await Promise.all(
        Array.from({ length: 40 }, async () => {
          await run(`UPDATE ${table} SET ${value}=${value}+1 WHERE id=${id}`);
          const snap = await readSnapshot(db, topic, (s) => [
            s.prepare(`SELECT ${value} AS n FROM ${table} WHERE id=${id}`),
          ]);
          expect(snap.version).toBe(Number(snap.results[0][0].n));
        }),
      );
    });
  });
