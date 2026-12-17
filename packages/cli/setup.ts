import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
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
export async function init(yes: boolean, postgres = false) {
  const existing = readdirSync(".").length > 0;
  // Sources sit beside the templates. The published build sits one folder deeper.
  const here = import.meta.dirname;
  const root = existsSync(join(here, "templates")) ? here : join(here, "..");
  const template = (name: string) =>
    readFileSync(join(root, "templates", name + ".txt"), "utf8");
  const { version } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  const files: Record<string, string> = {
    "sync.config.ts": `import {defineSync} from '@liverow/d1'\nexport default defineSync({tasks:{key:'id',topics:['board']}})\n`,
    "migrations/0001_tasks.sql": postgres
      ? "CREATE TABLE tasks(id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,title text NOT NULL);\n"
      : "CREATE TABLE tasks(id INTEGER PRIMARY KEY,title TEXT NOT NULL);\n",
    "worker.ts": template(postgres ? "worker-postgres" : "worker"),
    "wrangler.json":
      JSON.stringify(
        {
          name: "live-board",
          main: "worker.ts",
          compatibility_date: "2025-01-01",
          // Each deployment would otherwise also get its own public address.
          preview_urls: false,
          ...(postgres
            ? {
                compatibility_flags: ["nodejs_compat"],
                hyperdrive: [
                  {
                    binding: "HYPERDRIVE",
                    id: "00000000000000000000000000000000",
                  },
                ],
              }
            : {
                d1_databases: [
                  {
                    binding: "DB",
                    database_name: "board",
                    database_id: "00000000-0000-0000-0000-000000000000",
                  },
                ],
              }),
          durable_objects: {
            bindings: [{ name: "ROOMS", class_name: "SyncRoom" }],
          },
          migrations: [{ tag: "v1", new_sqlite_classes: ["SyncRoom"] }],
          triggers: { crons: ["* * * * *"] },
          ...(!existsSync("package.json") && {
            assets: { directory: "./public" },
          }),
        },
        null,
        2,
      ) + "\n",
    "tsconfig.json":
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "Bundler",
            lib: ["ES2023", "DOM", "DOM.Iterable"],
            types: ["@cloudflare/workers-types"],
            strict: true,
            skipLibCheck: true,
            noEmit: true,
          },
          include: ["*.ts"],
        },
        null,
        2,
      ) + "\n",
    "browser.ts": template("browser"),
    "public/index.html": template("page"),
    ".gitignore": "node_modules/\n.wrangler/\n.dev.vars*\n.env\n.env.*\n!.env.example\npublic/browser.js\n",
    ".dev.vars":
      "SYNC_SECRET=" + crypto.randomUUID() + crypto.randomUUID() + "\n",
    "package.json":
      JSON.stringify(
        {
          name: "live-board",
          private: true,
          type: "module",
          scripts: {
            dev: "liverow dev",
            generate: "liverow generate",
            check: "liverow check",
            typecheck: "tsc",
          },
          dependencies: {
            "@liverow/client": version,
            "@liverow/d1": version,
            ...(postgres && { "@liverow/postgres": version }),
            "@liverow/server": version,
          },
          devDependencies: {
            "@cloudflare/workers-types": "5.20261124.1",
            "@liverow/cli": version,
            typescript: "~5.9.3",
            wrangler: "4.172.0",
          },
        },
        null,
        2,
      ) + "\n",
  };
  if (existsSync("package.json"))
    for (const path of ["browser.ts", "public/index.html", "tsconfig.json"])
      delete files[path];
  // Git handles negations and tracked files that have been deleted locally.
  if (existing && !existsSync(".dev.vars")) {
    const safe = existsSync(".gitignore")
      ? spawnSync("git", ["check-ignore", "-q", "--", ".dev.vars"]).status === 0
      : spawnSync("git", ["ls-files", "--error-unmatch", "--", ".dev.vars"]).status !== 0;
    if (!safe) {
      delete files[".dev.vars"];
      console.warn(
        "Skipped .dev.vars. Check that Git ignores it, then set SYNC_SECRET there.",
      );
    }
  }
  if (["wrangler.jsonc", "wrangler.toml"].some(existsSync))
    delete files["wrangler.json"];
  const pending = Object.entries(files).filter(([path]) => !existsSync(path));
  if (!pending.length) return;
  console.log("Create " + pending.map(([name]) => name).join(", "));
  if (existing) await confirm("Create these files?", yes);
  for (const [path, body] of pending) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body, {
      flag: "wx",
      mode: path === ".dev.vars" ? 0o600 : 0o644,
    });
  }
  console.log(
    existing
      ? "Compare your package.json and Wrangler configuration with the setup guide, then run: liverow generate"
      : postgres
        ? "Next: npm install && npm run generate, then follow the PostgreSQL steps in the guide"
        : "Next: npm install && npm run dev (or the same with bun)",
  );
}
