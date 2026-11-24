import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
export async function confirm(message: string, yes: boolean) {
  if (yes) return;
  if (!process.stdin.isTTY)
    throw Error("Confirmation requires --yes in non-interactive mode");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if ((await rl.question(message + " [y/N] ")).trim().toLowerCase() !== "y")
      throw Error("Cancelled");
  } finally {
    rl.close();
  }
}
export async function init(yes: boolean) {
  const existing = readdirSync(".").length > 0;
  const files: Record<string, string> = {
    "sync.config.ts": `import {defineSync} from '@liverow/d1'\nexport default defineSync({tasks:{key:'id',topics:['board']}})\n`,
    "migrations/0001_tasks.sql":
      "CREATE TABLE tasks(id INTEGER PRIMARY KEY,title TEXT NOT NULL);\n",
    "worker.ts": readFileSync(
      join(import.meta.dir, "templates/worker.txt"),
      "utf8",
    ),
    "wrangler.json":
      JSON.stringify(
        {
          name: "live-board",
          main: "worker.ts",
          compatibility_date: "2025-01-01",
          d1_databases: [
            {
              binding: "DB",
              database_name: "board",
              database_id: "00000000-0000-0000-0000-000000000000",
            },
          ],
          durable_objects: {
            bindings: [{ name: "ROOMS", class_name: "SyncRoom" }],
          },
          migrations: [{ tag: "v1", new_sqlite_classes: ["SyncRoom"] }],
          triggers: { crons: ["* * * * *"] },
        },
        null,
        2,
      ) + "\n",
  };
  if (["wrangler.jsonc", "wrangler.toml"].some(existsSync))
    delete files["wrangler.json"];
  const pending = Object.entries(files).filter(([path]) => !existsSync(path));
  if (!pending.length) return;
  console.log("Create " + pending.map(([name]) => name).join(", "));
  if (existing) await confirm("Create these files?", yes);
  for (const [path, body] of pending) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body, { flag: "wx" });
  }
}
