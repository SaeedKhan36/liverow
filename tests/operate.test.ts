import { expect, test, vi } from "vitest";
import { status } from "../packages/cli/operate";
import { DatabaseSync } from "node:sqlite";

test("status alerts for stuck topics beyond the displayed page", () => {
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const queries: string[] = [];
  try {
    const run = (args: string[]) => {
      const sql = args[args.indexOf("--command") + 1];
      queries.push(sql);
      const results = sql.startsWith("SELECT EXISTS(")
        ? [{ stuck: 1 }]
        : sql.includes("SELECT epoch")
          ? [{ epoch: "test", pending: 21, log: 21, newest: 1000, now: 1000 }]
          : Array.from({ length: 20 }, (_, i) => ({
              topic: String(i), version: 1, acked: 0, since: 999,
            }));
      return JSON.stringify([{ results }]);
    };
    expect(status(run, false)).toBe(1);
    expect(queries.find((sql) => sql.startsWith("SELECT EXISTS("))).not.toContain("LIMIT");
  } finally {
    output.mockRestore();
  }
});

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
    db.exec("UPDATE _sync_topic SET acked=version WHERE topic='20'");
    expect(status(run, false)).toBe(0);
  } finally {
    output.mockRestore();
    db.close();
  }
});
