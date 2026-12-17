// Edits the local database directly, the way another service or a console would,
// then runs the minute check at once so open tabs show it without waiting.
import { spawnSync } from "node:child_process";

const fallback = `UPDATE tasks SET status='done',
  rank=(SELECT COALESCE(MIN(rank),2048) FROM tasks WHERE status='done')-1024,
  updated_by='sql', updated_at=unixepoch()*1000
  WHERE id=(SELECT id FROM tasks WHERE status<>'done'
    ORDER BY CASE status WHEN 'review' THEN 0 WHEN 'doing' THEN 1 ELSE 2 END, rank LIMIT 1)`;
const statement = process.argv.slice(2).join(" ").trim() || fallback;
const run = spawnSync(
  "../../node_modules/.bin/wrangler",
  ["d1", "execute", "DB", "--local", "--config", "wrangler.json", "--command", statement],
  { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);
if (run.status !== 0) process.exit(run.status ?? 1);
console.log("Wrote to the database with plain SQL.");
try {
  const res = await fetch("http://localhost:8787/__scheduled?cron=*+*+*+*+*");
  if (!res.ok) throw Error(String(res.status));
  console.log("Recovery check complete. Look for the change in both tabs.");
} catch {
  console.error("The SQL ran, but the recovery check failed. Start the board and open http://localhost:8787/__scheduled?cron=*+*+*+*+*");
  process.exitCode = 1;
}
