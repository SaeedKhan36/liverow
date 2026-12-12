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
export function status(run: Run, remote: boolean) {
  const where = remote ? "--remote" : "--local";
  const [meta] = query(
    run,
    where,
    "SELECT epoch,(SELECT COUNT(*) FROM _sync_topic WHERE version>acked) pending,(SELECT MAX(id)-MIN(id)+1 FROM _sync_log) log,(SELECT created_at FROM _sync_log ORDER BY id DESC LIMIT 1) newest,unixepoch() now FROM _sync_meta",
  );
  if (!meta) throw Error("No LiveRow tables found. Apply migrations first");
  const ago = (at: number) => Math.max(0, Number(meta.now) - at);
  console.log("Epoch          " + meta.epoch);
  console.log("Log rows       " + (meta.log ?? 0));
  console.log(
    "Last change    " +
      (meta.newest === null ? "none" : ago(Number(meta.newest)) + "s ago"),
  );
  console.log("Pending topics " + meta.pending);
  if (!meta.pending) return 0;
  const rows = query(
    run,
    where,
    "SELECT t.topic,t.version,t.acked,(SELECT MIN(created_at) FROM _sync_log l WHERE l.topic=t.topic AND l.version>t.acked) since FROM _sync_topic t WHERE t.version>t.acked ORDER BY t.topic LIMIT 20",
  );
  // Alert across the whole backlog, including topics beyond the displayed first page.
  const [health] = query(
    run,
    where,
    "SELECT EXISTS(SELECT 1 FROM _sync_log l JOIN _sync_topic t ON t.topic=l.topic WHERE t.version>t.acked AND l.version>t.acked AND l.created_at<unixepoch()-300) stuck",
  );
  const stuck = Number(health.stuck);
  for (const row of rows) {
    const age = row.since === null ? 0 : ago(Number(row.since));
    console.log(
      `  ${row.topic}  version ${row.version}  handled ${row.acked}  waiting ${age}s${age > 300 ? "  STUCK" : ""}`,
    );
  }
  if (Number(meta.pending) > rows.length)
    console.log("  and " + (Number(meta.pending) - rows.length) + " more");
  // Lets a scheduled job alert on the exit code.
  return stuck ? 1 : 0;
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
  run(["d1", "time-travel", "restore", "DB", "--bookmark", bookmark, "--json"]);
  // Until this runs, viewers keep showing data from before the restore.
  for (let attempt = 1; ; attempt++)
    try {
      query(run, "--remote", reset);
      break;
    } catch (error) {
      if (attempt < 5) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        continue;
      }
      throw Error(
        'The database was restored but viewers were NOT told. Run now: wrangler d1 execute DB --remote --command "' +
          reset +
          '"',
        { cause: error },
      );
    }
  console.log("Restored. The next minute check updates every viewer.");
  console.log(
    'With sweep: "after-writes", also make one save through the app.',
  );
  console.log("Then run: liverow check --remote && liverow status --remote");
}
