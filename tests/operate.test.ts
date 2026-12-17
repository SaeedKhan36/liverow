import { expect, test, vi } from "vitest";
import { status } from "../packages/cli/operate";
import { DatabaseSync } from "node:sqlite";

test("status SQL detects an old unacknowledged change and clears after acknowledgement", () => {
  const db = new DatabaseSync(":memory:");
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    db.exec(`CREATE TABLE _sync_meta(epoch TEXT);
      INSERT INTO _sync_meta VALUES('test');
      CREATE TABLE _sync_topic(topic TEXT PRIMARY KEY,version INTEGER,acked INTEGER);
      CREATE TABLE _sync_log(id INTEGER PRIMARY KEY,topic TEXT,version INTEGER,created_at INTEGER);`);
    for (let i = 0; i < 21; i++) {
      const topic = String(i).padStart(2, "0");
      db.prepare("INSERT INTO _sync_topic VALUES(?,2,1)").run(topic);
      db.prepare("INSERT INTO _sync_log(topic,version,created_at) VALUES(?,2,unixepoch()-?)").run(topic, i === 20 ? 600 : 1);
    }
    const run = (args: string[]) => JSON.stringify([{ results: db.prepare(args[args.indexOf("--command") + 1]).all() }]);
    expect(status(run, false)).toBe(1);
    expect(output).toHaveBeenCalledWith("  and 1 more");
    expect(output).toHaveBeenCalledWith("Stuck topics   1");
    db.exec("DELETE FROM _sync_log WHERE topic='20'");
    expect(status(run, false)).toBe(1);
    db.exec("UPDATE _sync_topic SET acked=version WHERE topic='20'");
    expect(status(run, false)).toBe(0);
    db.exec(`DELETE FROM _sync_log WHERE topic='00';
      UPDATE _sync_topic SET version=3 WHERE topic='00';
      INSERT INTO _sync_log(topic,version,created_at) VALUES('00',3,unixepoch());`);
    expect(status(run, false)).toBe(1);
    expect(output).toHaveBeenCalledWith(expect.stringMatching(/00 .*waiting unknown/));
    db.exec("UPDATE _sync_topic SET acked=2 WHERE topic='00'");
    expect(status(run, false)).toBe(0);
  } finally {
    output.mockRestore();
    db.close();
  }
});

test("restore queues topics the restore point predates, so their viewers are checked again", async () => {
  const { restore, requeueSql } = await import("../packages/cli/operate");
  const { readFileSync, statSync } = await import("node:fs");
  const db = new DatabaseSync(":memory:");
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  db.exec(`CREATE TABLE _sync_meta(singleton INTEGER PRIMARY KEY, epoch TEXT);
    INSERT INTO _sync_meta VALUES(1,'before');
    CREATE TABLE _sync_topic(topic TEXT PRIMARY KEY, version INTEGER NOT NULL, acked INTEGER NOT NULL DEFAULT 0);
    INSERT INTO _sync_topic VALUES('kept',5,5),('it''s new',2,2);`);
  const add = db.prepare("INSERT INTO _sync_topic VALUES(?,3,3)");
  for (let i = 0; i < 12000; i++) add.run("order:" + String(i).padStart(5, "0") + "x".repeat(20));
  const backup = () => db.exec("DELETE FROM _sync_topic WHERE topic<>'kept'");
  const commands: string[] = [];
  let failInserts = false;
  const run = (args: string[]) => {
    if (args.includes("info")) return JSON.stringify({ bookmark: "point" });
    if (args.includes("restore")) return backup(), "{}";
    const sql = args[args.indexOf("--command") + 1];
    commands.push(sql);
    if (sql.startsWith("SELECT")) return JSON.stringify([{ results: db.prepare(sql).all() }]);
    if (failInserts && sql.startsWith("INSERT")) throw Error("network");
    db.exec(sql);
    return JSON.stringify([{ results: [] }]);
  };
  try {
    await restore(run, ["--bookmark", "point", "--yes"], "test");
    expect(commands.filter((c) => c.startsWith("SELECT topic")).length).toBe(3);
    expect(db.prepare("SELECT epoch FROM _sync_meta").get()!.epoch).not.toBe("before");
    expect(db.prepare("SELECT version,acked FROM _sync_topic WHERE topic='kept'").get()).toEqual({ version: 5, acked: 0 });
    expect(db.prepare("SELECT version,acked FROM _sync_topic WHERE topic='it''s new'").get()).toEqual({ version: 1, acked: 0 });
    expect(db.prepare("SELECT count(*) n FROM _sync_topic WHERE version>acked").get()!.n).toBe(12002);
    const batches = commands.filter((c) => c.startsWith("INSERT"));
    expect(batches.length).toBeGreaterThan(1);
    expect(Math.max(...batches.map((b) => Buffer.byteLength(b)))).toBeLessThan(100_000);

    // If queueing fails after the restore, the remaining SQL is handed to the operator.
    vi.useFakeTimers();
    failInserts = true;
    const failed = restore(run, ["--bookmark", "point", "--yes"], "test");
    const outcome = expect(failed).rejects.toThrow(/viewers were NOT told.*--file (\S+)/);
    await vi.runAllTimersAsync();
    await outcome;
    const file = String(await failed.catch((e) => e.message)).match(/--file (\S+)/)![1];
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const rest = readFileSync(file, "utf8");
    expect(rest).not.toContain("UPDATE _sync_meta");
    expect(rest).toContain("('it''s new',1,0)");
    db.exec(rest);
    expect(db.prepare("SELECT count(*) n FROM _sync_topic").get()!.n).toBe(12002);
    expect(requeueSql([])).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    output.mockRestore();
    db.close();
  }
});
