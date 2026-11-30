// A database made by the first release, with this release's code before and after its migration.
import { expect, test } from "vitest";
import { Client } from "pg";
import { readFileSync } from "node:fs";
import { postgresStore, postgresMigration } from "../packages/postgres";
import { localDatabase } from "./postgres";
const rules = {
  tasks: { key: "id", topics: ["team:{team}"] },
  members: { key: "id", topics: ["team:{team}"] },
};
test("a PostgreSQL database from the first release keeps working through the upgrade", async () => {
  const { url, close } = await localDatabase();
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    await c.query(
      "CREATE TABLE tasks(id integer PRIMARY KEY,team text,title text); CREATE TABLE members(id integer PRIMARY KEY,team text)",
    );
    await c.query(
      readFileSync("tests/fixtures/postgres-first-release.sql", "utf8"),
    );
    await c.query("INSERT INTO tasks VALUES(1,'A','Old')");
    const before = (await c.query("SELECT epoch FROM _sync_meta")).rows;
    const store = postgresStore({ connectionString: url });
    const save = (id: string, sql: string) =>
      store.commit({
        id,
        user: "u",
        expires: Date.now() + 60000,
        guards: [["SELECT true"]],
        writes: [[sql]],
        result: { id },
        fingerprint: sql,
      });
    const work = async (round: number) => {
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          save(
            `r${round}-${i}`,
            `INSERT INTO tasks VALUES(${round * 100 + i},'A','New')`,
          ),
        ),
      );
      const versions = results.flatMap((r) => r.changes.map((x) => x.version));
      expect(new Set(versions).size).toBe(8);
      const clock = (await store.clock("team:41"))!;
      expect(clock.version).toBe(Math.max(...versions));
      expect((await store.pending(null))[0]).toEqual({
        topic: "team:41",
        version: clock.version,
      });
      await store.acknowledge("team:41", clock.epoch, clock.version);
      expect(await store.pending(null)).toEqual([]);
      await store.cleanup();
    };
    const first = await save("kept", "INSERT INTO tasks VALUES(50,'A','Kept')");
    expect(first.changes[0].version).toBe(2);
    await work(1);
    for (let i = 0; i < 2; i++) await c.query(postgresMigration(rules));
    await work(2);
    // A retry from before the upgrade still returns its result and writes nothing.
    expect(
      await save("kept", "INSERT INTO tasks VALUES(50,'A','Kept')"),
    ).toEqual({ result: { id: "kept" }, changes: [] });
    expect((await c.query("SELECT epoch FROM _sync_meta")).rows).toEqual(
      before,
    );
    expect((await store.clock("team:41"))!.version).toBe(18);
  } finally {
    await c.end();
    await close();
  }
}, 60000);
