import { afterAll, beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "pg";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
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
  const role = "check_" + crypto.randomUUID().replaceAll("-", "");
  await db.query("CREATE ROLE " + role);
  try {
    const restricted = new URL(url);
    restricted.searchParams.set("options", "-c role=" + role);
    const checkRestricted = () => cli("check", { LIVEROW_DATABASE_URL: restricted.href });
    expect(checkRestricted).toThrow(/needs TRIGGER on "tasks"/);
    expect(checkRestricted).toThrow(/needs .*INSERT.* on "_sync_topic"/);
  } finally {
    await db.query("DROP ROLE " + role);
  }
  await db.query(`INSERT INTO "Odd ""it's" VALUES(5)`);
  expect((await db.query("SELECT topic FROM _sync_topic")).rows).toEqual([
    { topic: "odd:35" },
  ]);
  expect(() => cli("status", { LIVEROW_DATABASE_URL: "" })).toThrow(/LIVEROW_DATABASE_URL/);
  expect(() => cli("status", {}, "--remote")).toThrow(/D1 target/);
  expect(cli("status")).toMatch(/odd:35  version 1  handled 0  waiting [0-9]+s/);
  const stuck = (pattern: RegExp) => {
    try {
      cli("status");
      throw Error("Expected a nonzero status");
    } catch (error) {
      expect(error).toMatchObject({ status: 1 });
      expect(String((error as { stdout: Buffer }).stdout)).toMatch(pattern);
    }
  };
  await db.query("UPDATE _sync_log SET created_at=now()-interval '10 minutes'");
  stuck(/waiting [0-9]+s  STUCK/);
  await db.query("DELETE FROM _sync_log");
  stuck(/waiting unknown  STUCK/);
  await db.query("UPDATE _sync_topic SET acked=version");
  expect(cli("status")).toContain("Pending topics 0");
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
  expect(() => cli("dev")).toThrow(/Set CLOUDFLARE_HYPERDRIVE_LOCAL/);
}, 120000);

test("init --postgres makes an app that reads live data from PostgreSQL", async () => {
  const app = mkdtempSync(join(tmpdir(), "liverow-pg-app-"));
  const inside = (...args: string[]) =>
    execFileSync(
      "bun",
      [resolve("packages/cli/index.ts"), ...args, "--project", app],
      { stdio: "pipe" },
    );
  let mf: Miniflare | undefined;
  try {
    await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
    inside("init", "--postgres", "--yes");
    mkdirSync(join(app, "node_modules/@liverow"), { recursive: true });
    for (const pkg of ["d1", "server", "postgres", "client"])
      symlinkSync(
        resolve("packages", pkg),
        join(app, "node_modules/@liverow", pkg),
      );
    inside("generate");
    for (const file of readdirSync(join(app, "migrations")).sort())
      await db.query(readFileSync(join(app, "migrations", file), "utf8"));
    execFileSync(
      "wrangler",
      ["deploy", "--dry-run", "--outdir", join(app, "out")],
      { cwd: app, stdio: "pipe" },
    );
    mf = new Miniflare(
      convertV4MiniflareOptions({
        name: "board",
        modules: true,
        script: readFileSync(join(app, "out/worker.js"), "utf8"),
        compatibilityDate: "2025-01-01",
        compatibilityFlags: ["nodejs_compat"],
        hyperdrives: { HYPERDRIVE: url },
        durableObjects: { ROOMS: { className: "SyncRoom", useSQLite: true } },
        bindings: { SYNC_SECRET: crypto.randomUUID() },
      }),
    );
    await db.query("INSERT INTO tasks(title) VALUES('First')");
    const res = await mf.dispatchFetch("http://localhost/sync/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "tasks", args: {} }),
    });
    expect(await res.json()).toMatchObject({
      version: 1,
      data: [{ id: 1, title: "First" }],
    });
  } finally {
    await mf?.dispose();
    rmSync(app, { recursive: true, force: true });
  }
}, 60000);
