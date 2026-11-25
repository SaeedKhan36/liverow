import { afterAll, beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "pg";
import { localDatabase } from "./postgres";
let db: Client, url: string, close: () => Promise<void>;
const dir = mkdtempSync(join(tmpdir(), "liverow-pg-cli-"));
const cli = (command: string, env = {}, ...args: string[]) =>
  String(
    execFileSync(
      "bun",
      [resolve("packages/cli/index.ts"), command, ...args, "--project", dir],
      {
        stdio: "pipe",
        env: { ...process.env, LIVEROW_DATABASE_URL: url, ...env },
      },
    ),
  );
const config = (rules: object) =>
  writeFileSync(
    join(dir, "sync.config.ts"),
    "export default " + JSON.stringify(rules),
  );
const files = () => readdirSync(join(dir, "migrations")).sort();
const apply = (file: string) =>
  db.query(readFileSync(join(dir, "migrations", file), "utf8"));
const tasks = { key: "id", topics: ["team:{team}"] };
const odd = { key: "id", topics: ["odd:{id}"] };
beforeAll(async () => {
  const local = await localDatabase();
  ({ url, close } = local);
  db = new Client({ connectionString: url });
  await db.connect();
  mkdirSync(join(dir, "migrations"));
  writeFileSync(
    join(dir, "wrangler.jsonc"),
    '{ // comment\n"name":"pg","hyperdrive":[{"binding":"HYPERDRIVE","id":"x"}]}',
  );
  await db.query(
    `CREATE TABLE tasks(id int PRIMARY KEY,team text,title text);CREATE TABLE "Odd ""it's"(id int PRIMARY KEY)`,
  );
}, 45000);
afterAll(async () => {
  await db?.end();
  await close?.();
  rmSync(dir, { recursive: true, force: true });
});
test("generates, checks and drops PostgreSQL tracking", async () => {
  const quoted = `Odd "it's`;
  config({ tasks, [quoted]: odd });
  cli("generate");
  cli("generate");
  expect(files()).toEqual(["0001_sync.sql"]);
  expect(() => cli("check", { LIVEROW_DATABASE_URL: "" })).toThrow(
    /LIVEROW_DATABASE_URL/,
  );
  expect(() => cli("check")).toThrow(/tasks is not tracked/);
  await apply("0001_sync.sql");
  cli("check");
  await db.query(`INSERT INTO "Odd ""it's" VALUES(5)`);
  expect((await db.query("SELECT topic FROM _sync_topic")).rows).toEqual([
    { topic: "odd:35" },
  ]);
  // A changed rule needs a new migration, before and after it is written.
  config({
    tasks: { ...tasks, topics: ["team:{team}", "all"] },
    [quoted]: odd,
  });
  expect(() => cli("check")).toThrow(/migrations differ/);
  const first = readFileSync(join(dir, "migrations/0001_sync.sql"), "utf8");
  cli("generate");
  expect(() => cli("check")).toThrow(/tasks has different tracking/);
  await apply("0002_sync.sql");
  cli("check");
  expect(readFileSync(join(dir, "migrations/0001_sync.sql"), "utf8")).toBe(
    first,
  );
  // A table leaves tracking, including one that no longer exists.
  config({ tasks: { ...tasks, topics: ["team:{team}", "all"] } });
  cli("generate");
  await apply("0003_sync.sql");
  cli("check");
  await db.query(`INSERT INTO "Odd ""it's" VALUES(6)`);
  expect(
    (await db.query("SELECT 1 FROM _sync_topic WHERE topic='odd:36'")).rows,
  ).toEqual([]);
  await db.query(`DROP TABLE "Odd ""it's"`);
  await apply("0003_sync.sql");
  // Drift made by hand is found.
  await db.query(`ALTER TABLE tasks DISABLE TRIGGER "_sync_track"`);
  expect(() => cli("check")).toThrow(/disabled/);
  await db.query(`ALTER TABLE tasks ENABLE TRIGGER "_sync_track"`);
  await db.query(
    `CREATE TABLE extra(id int PRIMARY KEY); CREATE TRIGGER "_sync_track" AFTER INSERT ON extra FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger()`,
  );
  expect(() => cli("check")).toThrow(/extra is tracked but not/);
  await db.query("DROP TABLE extra");
  expect(() => cli("deploy")).toThrow(/requires --yes/);
  expect(() => cli("dev")).toThrow(/supports generate, check and deploy/);
}, 120000);
