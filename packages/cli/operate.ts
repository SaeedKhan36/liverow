import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirm } from "./setup";
// Runs Wrangler and returns its output.
type Run = (argv: string[]) => string;
type Row = Record<string, string | number | null>;
const reset =
  "UPDATE _sync_meta SET epoch=lower(hex(randomblob(16))) WHERE singleton=1; UPDATE _sync_topic SET acked=0;";
function query(run: Run, where: string, sql: string): Row[] {
  const args = ["d1", "execute", "DB", where, "--command", sql, "--json"];
  return JSON.parse(run(args)).at(-1).results;
}
const literal = (text: string) => "'" + text.replaceAll("'", "''") + "'";
// A restore point can predate topics that viewers still have open. Their rows
// vanish with the restore, so nothing would ever tell those viewers. Save the
// names first, in pages, so a large table never needs one huge response.
export function readTopics(run: Run, page = 5000) {
  const topics: string[] = [];
  for (;;) {
    const after = topics.length ? " WHERE topic>" + literal(topics.at(-1)!) : "";
    const rows = query(run, "--remote",
      "SELECT topic FROM _sync_topic" + after + " ORDER BY topic LIMIT " + page);
    topics.push(...rows.map((row) => String(row.topic)));
    if (rows.length < page) return topics;
  }
}
// Queue each saved topic again; ones the backup kept are left alone. Batches stay
// under D1's 100 KB statement limit and Linux's 128 KB limit on one argument.
export function requeueSql(topics: string[], limit = 90_000) {
  const batches: string[] = [];
  let values: string[] = [], size = 0;
  const flush = () => {
    if (values.length)
      batches.push("INSERT OR IGNORE INTO _sync_topic(topic,version,acked) VALUES" + values.join(",") + ";");
    values = [];
    size = 0;
  };
  for (const topic of topics) {
    const value = "(" + literal(topic) + ",1,0)";
    if (size + value.length > limit) flush();
    values.push(value);
    size += value.length + 1;
  }
  flush();
  return [reset, ...batches];
}
// Read one snapshot. Window functions cover the full backlog before limiting output.
// If cleanup removed the first unacknowledged change, a later one cannot prove freshness.
export function statusSql(database: "d1" | "postgres") {
  const seconds = (column: string) => database === "postgres"
    ? `floor(extract(epoch FROM ${column}))`
    : column;
  const now = database === "postgres" ? seconds("now()") : "unixepoch()";
  const since = seconds("l.created_at");
  return `WITH pending_topics AS (
    SELECT t.topic,t.version,t.acked,${since} AS since,
      COUNT(*) OVER () AS pending,
      SUM(CASE WHEN l.created_at IS NULL OR ${since}<${now}-300 THEN 1 ELSE 0 END) OVER () AS stuck
    FROM _sync_topic t LEFT JOIN _sync_log l ON l.topic=t.topic AND l.version=t.acked+1
    WHERE t.version>t.acked
    ORDER BY t.topic LIMIT 20
  )
  SELECT m.epoch,${now} AS now,
    (SELECT COUNT(*) FROM _sync_log) AS log,
    (SELECT ${seconds("created_at")} FROM _sync_log ORDER BY id DESC LIMIT 1) AS newest,
    p.topic,p.version,p.acked,p.since,p.pending,p.stuck
  FROM _sync_meta m LEFT JOIN pending_topics p ON TRUE ORDER BY p.topic`;
}
export function status(run: Run, remote: boolean) {
  return printStatus(query(run, remote ? "--remote" : "--local", statusSql("d1")));
}
export function printStatus(rows: Row[]) {
  const [meta] = rows;
  if (!meta) throw Error("No LiveRow tables found. Apply migrations first");
  const ago = (at: number) => Math.max(0, Number(meta.now) - at);
  console.log("Epoch          " + meta.epoch);
  console.log("Log rows       " + (meta.log ?? 0));
  console.log(
    "Last change    " +
      (meta.newest === null ? "none" : ago(Number(meta.newest)) + "s ago"),
  );
  console.log("Pending topics " + (meta.pending ?? 0));
  if (!meta.pending) return 0;
  console.log("Stuck topics   " + meta.stuck);
  for (const row of rows) {
    const age = row.since === null ? null : ago(Number(row.since));
    const waiting = age === null ? "unknown" : age + "s";
    console.log(
      `  ${row.topic}  version ${row.version}  handled ${row.acked}  waiting ${waiting}${age === null || age > 300 ? "  STUCK" : ""}`,
    );
  }
  if (Number(meta.pending) > rows.length)
    console.log("  and " + (Number(meta.pending) - rows.length) + " more");
  // Lets a scheduled job alert on the exit code.
  return Number(meta.stuck) ? 1 : 0;
}
export async function restore(run: Run, args: string[], target: string) {
  const option = (name: string) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const timestamp = option("--timestamp"),
    given = option("--bookmark");
  if (!timestamp === !given)
    throw Error("Give one of --timestamp <time> or --bookmark <bookmark>");
  const info = (extra: string[] = []) =>
    JSON.parse(run(["d1", "time-travel", "info", "DB", "--json", ...extra]))
      .bookmark as string;
  const before = info();
  const bookmark = given ?? info(["--timestamp", timestamp!]);
  if (!before || !bookmark) throw Error("No restore point found");
  console.log("Database  " + target);
  console.log("Restore   " + (timestamp ?? bookmark));
  console.log("Every change after that point is removed.");
  console.log("To undo   liverow restore --bookmark " + before);
  await confirm("Restore " + target + "?", args.includes("--yes"));
  const topics = readTopics(run);
  run(["d1", "time-travel", "restore", "DB", "--bookmark", bookmark, "--json"]);
  // Until these run, viewers keep showing data from before the restore.
  const steps = requeueSql(topics);
  for (const [done, sql] of steps.entries())
    for (let attempt = 1; ; attempt++)
      try {
        query(run, "--remote", sql);
        break;
      } catch (error) {
        if (attempt < 5) {
          await new Promise((r) => setTimeout(r, 1000 * attempt));
          continue;
        }
        // Topic names can contain encoded keys, so keep them out of the project
        // and readable only by this user.
        const file = join(mkdtempSync(join(tmpdir(), "liverow-restore-")), "finish.sql");
        writeFileSync(file, steps.slice(done).join("\n") + "\n", { mode: 0o600 });
        throw Error(
          "The database was restored but viewers were NOT told. Run now: wrangler d1 execute DB --remote --file " +
            file + "  then delete that file.",
          { cause: error },
        );
      }
  console.log("Restored. The next minute check updates every viewer, including");
  console.log(topics.length + " open topics checked again in case the restore removed them.");
  console.log(
    'With sweep: "after-writes", also make one save through the app.',
  );
  console.log("Then run: liverow check --remote && liverow status --remote");
}
