// Random tables, names, keys and edits. After each one, exactly the right topics must advance by one.
import { expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { Client } from "pg";
import { ident, metadata, triggers, type Rules } from "../packages/d1";
import { postgresMigration } from "../packages/postgres";
import { topicKey } from "../packages/core";
import { localDatabase } from "./postgres";

const names = [
  "plain",
  "Mixed Case",
  'quo"te',
  "it's",
  "select",
  "naïve",
  "with-dash",
  "semi;colon",
  "$$dollar$$",
  "new",
  "old",
  "日本",
];
const values = [
  "a",
  "A",
  "",
  " ",
  "x:y",
  "{id}",
  "it's",
  'q"q',
  "%",
  "é",
  "é",
  "🙂",
  "null",
  "0",
  "00",
];
type Value = string | number | null;
type Row = Record<string, Value>;
interface Database {
  all(sql: string, ...params: Value[]): Promise<Record<string, unknown>[]>;
}
function generator(seed: number) {
  let state = seed;
  const below = (n: number) => {
    state = (state * 48271) % 2147483647;
    return state % n;
  };
  return { below, pick: <T>(list: readonly T[]) => list[below(list.length)] };
}
const literal = (v: Value) =>
  v === null
    ? "NULL"
    : typeof v === "number"
      ? String(v)
      : "'" + v.replaceAll("'", "''") + "'";
async function exercise(db: Database, pg: boolean, seed: number) {
  const { below, pick } = generator(seed);
  const tables = [...names].sort(() => below(3) - 1).slice(0, 3);
  const rules: Rules = {};
  const shape: Record<string, { columns: string[]; types: string[] }> = {};
  for (const table of tables) {
    const columns = [...names].sort(() => below(3) - 1).slice(0, 4);
    const types = columns.map(() => pick(["TEXT", "INTEGER"]));
    const keys = columns.slice(0, 1 + below(2));
    rules[table] = {
      key: keys.length > 1 || below(2) ? keys : keys[0],
      topics: Array.from({ length: 1 + below(3) }, (_, n) =>
        pick([
          () => "all",
          () => `t${n}:{${pick(columns)}}`,
          () => `t${n}:{${pick(columns)}}:{${pick(columns)}}`,
          () => `same:{${columns[2]}}`,
        ])(),
      ),
    };
    shape[table] = { columns, types };
    await db.all(
      `CREATE TABLE ${ident(table)}(${columns.map((c, i) => ident(c) + " " + types[i] + (keys.includes(c) ? " NOT NULL" : "")).join(",")}, PRIMARY KEY(${keys.map(ident).join(",")}))`,
    );
  }
  for (const sql of pg
    ? [postgresMigration(rules)]
    : [
        ...metadata.split(";").filter((s) => s.trim()),
        ...triggers(rules).values(),
      ])
    await db.all(sql);
  // The model: which topics one row belongs to.
  const topics = (table: string, row: Row) =>
    rules[table].topics.flatMap((template) => {
      const parts = template.split(":").map((part) => {
        const column = /^\{(.+)\}$/.exec(part)?.[1];
        if (column === undefined) return part;
        const value = row[column];
        return value === null ? null : topicKey(value);
      });
      return parts.includes(null) ? [] : [parts.join(":")];
    });
  const contents: Record<string, Row[]> = Object.fromEntries(
    tables.map((t) => [t, []]),
  );
  const expected = new Map<string, number>();
  const bump = (...groups: string[][]) => {
    for (const topic of new Set(groups.flat()))
      expected.set(topic, (expected.get(topic) ?? 0) + 1);
  };
  for (let step = 0; step < 60; step++) {
    const table = pick(tables);
    const { columns, types } = shape[table];
    const keys = [rules[table].key].flat();
    const rows = contents[table];
    const value = (i: number): Value =>
      !keys.includes(columns[i]) && below(4) === 0
        ? null
        : types[i] === "TEXT"
          ? pick(values)
          : below(5) - 1;
    const fresh = () =>
      Object.fromEntries(columns.map((c, i) => [c, value(i)])) as Row;
    const same = (a: Row, b: Row) => keys.every((k) => a[k] === b[k]);
    const where = (row: Row) =>
      keys.map((k) => ident(k) + "=" + literal(row[k])).join(" AND ");
    const into = (row: Row) =>
      `INTO ${ident(table)}(${columns.map(ident).join(",")}) VALUES(${columns.map((c) => literal(row[c])).join(",")})`;
    const kind = below(6);
    if (kind === 0 && rows.length) {
      const row = pick(rows);
      await db.all(`DELETE FROM ${ident(table)} WHERE ${where(row)}`);
      rows.splice(rows.indexOf(row), 1);
      bump(topics(table, row));
    } else if (kind === 1 && rows.length) {
      // Any column may change, including the key.
      const row = pick(rows);
      const next = {
        ...row,
        ...Object.fromEntries(
          [below(4), below(4)].map((i) => [columns[i], value(i)]),
        ),
      };
      if (rows.some((r) => r !== row && same(r, next))) continue;
      await db.all(
        `UPDATE ${ident(table)} SET ${columns.map((c) => ident(c) + "=" + literal(next[c])).join(",")} WHERE ${where(row)}`,
      );
      rows[rows.indexOf(row)] = next;
      bump(topics(table, row), topics(table, next));
    } else if (kind === 2) {
      // A conflict that is ignored changes nothing.
      const row = fresh();
      await db.all(`INSERT ${into(row)} ON CONFLICT DO NOTHING`);
      if (rows.some((r) => same(r, row))) continue;
      rows.push(row);
      bump(topics(table, row));
    } else if (kind === 3) {
      const row = fresh();
      const old = rows.find((r) => same(r, row));
      const rest = columns.filter((c) => !keys.includes(c));
      await db.all(
        `INSERT ${into(row)} ON CONFLICT(${keys.map(ident).join(",")}) DO UPDATE SET ${rest.map((c) => `${ident(c)}=excluded.${ident(c)}`).join(",")}`,
      );
      if (old) rows.splice(rows.indexOf(old), 1);
      rows.push(row);
      bump(old ? topics(table, old) : [], topics(table, row));
    } else if (kind === 4 && !pg) {
      const row = fresh();
      const old = rows.find((r) => same(r, row));
      await db.all(`INSERT OR REPLACE ${into(row)}`);
      if (old) rows.splice(rows.indexOf(old), 1);
      rows.push(row);
      bump(old ? topics(table, old) : [], topics(table, row));
    } else {
      const row = fresh();
      const clash = rows.some((r) => same(r, row));
      const insert = db.all(`INSERT ${into(row)}`);
      if (clash) await expect(insert).rejects.toThrow();
      else {
        await insert;
        rows.push(row);
        bump(topics(table, row));
      }
    }
    const actual = new Map(
      (await db.all("SELECT topic,version FROM _sync_topic")).map((r) => [
        String(r.topic),
        Number(r.version),
      ]),
    );
    expect(
      Object.fromEntries([...actual].sort()),
      `seed ${seed} step ${step} kind ${kind} ${JSON.stringify(rules[table])}`,
    ).toEqual(Object.fromEntries([...expected].sort()));
  }
}
const runs = Number(process.env.TRIGGER_RUNS ?? 60);
test("SQLite tracking matches the model for random schemas", async () => {
  for (let seed = 1; seed <= runs; seed++) {
    const sqlite = new DatabaseSync(":memory:");
    const db: Database = {
      all: async (sql) =>
        sqlite.prepare(sql).all() as Record<string, unknown>[],
    };
    await exercise(db, false, seed);
    sqlite.close();
  }
}, 600000);
test("PostgreSQL tracking matches the model for random schemas", async () => {
  const { url, close } = await localDatabase();
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    for (let seed = 1; seed <= runs; seed++) {
      await c.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
      await exercise(
        { all: async (sql) => (await c.query(sql)).rows ?? [] },
        true,
        seed,
      );
    }
  } finally {
    await c.end();
    await close();
  }
}, 600000);
