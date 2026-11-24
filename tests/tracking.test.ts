import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getPlatformProxy } from "wrangler";
import type { Miniflare } from "miniflare";
import { readdirSync, readFileSync } from "node:fs";
import { readSnapshot } from "../packages/d1/snapshot";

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
