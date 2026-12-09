import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getPlatformProxy } from "wrangler";
import type { Miniflare } from "miniflare";
import { readdirSync, readFileSync } from "node:fs";
import { readSnapshot } from "../packages/d1/snapshot";
import { d1Store } from "../packages/d1/store";

// Engine tables behave the same under every app, so one sample's migrations are enough.
const app = "shop";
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
        .split(/;\n(?=CREATE |INSERT OR IGNORE INTO _sync_meta|DROP TRIGGER)/);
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

  test("concurrent reads pair data with its committed clock", async () => {
    await run("INSERT INTO products VALUES(9,1)");
    await Promise.all(
      Array.from({ length: 40 }, async () => {
        await run("UPDATE products SET stock=stock+1 WHERE id=9");
        const snap = await readSnapshot(db, "product:39", (s) => [
          s.prepare("SELECT stock AS n FROM products WHERE id=9"),
        ]);
        expect(snap.version).toBe(Number(snap.results[0][0].n));
      }),
    );
  });
});
