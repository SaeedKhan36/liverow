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
