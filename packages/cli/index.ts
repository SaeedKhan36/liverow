#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { DatabaseSync } from "node:sqlite";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { parse, type ParseError } from "jsonc-parser";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { triggers, metadata, ident, segments, type Rules } from "@liverow/d1";

// One plain line for people. LIVEROW_DEBUG=1 adds the details for a bug report.
process.on("uncaughtException", (error: Error) => {
  console.error("liverow: " + error.message);
  if (process.env.LIVEROW_DEBUG) console.error(error);
  process.exit(1);
});
const [command, ...args] = process.argv.slice(2);
if (!command || ["help", "--help", "-h"].includes(command)) {
  console.log(`liverow init       create an app, or add files to one (--postgres for PostgreSQL)
liverow generate   write tracking migrations from sync.config.ts
liverow check      compare rules, migrations and the database (--remote reads the deployed one)
liverow dev        run locally and watch for changes
liverow deploy     check, show the plan, ask, then migrate and deploy (--plan stops before, --yes skips asking)
liverow status     list pending topics (--remote for D1, LIVEROW_DATABASE_URL for PostgreSQL)
liverow restore    return remote D1 to --timestamp or --bookmark and tell viewers
Add --project <folder> to run elsewhere.`);
  process.exit(command ? 0 : 1);
}
// Never silently ignore a target or a request for a dry run.
const options: Record<string, string[]> = {
  init: ["--yes", "--postgres"],
  generate: [],
  check: ["--remote"],
  dev: [],
  deploy: ["--plan", "--yes"],
  status: ["--remote"],
  restore: ["--timestamp", "--bookmark", "--yes", "--remote"],
};
if (!Object.hasOwn(options, command))
  throw Error("Expected init, generate, check, dev, deploy, status or restore");
const seen = new Set<string>();
for (let i = 0; i < args.length; i++) {
  const flag = args[i];
  if (flag !== "--project" && !options[command].includes(flag))
    throw Error(
      "Unknown option for " + command + ": " + flag +
        (command === "deploy" ? ". Use --plan to preview deployment" : ""),
    );
  if (seen.has(flag)) throw Error("Duplicate option " + flag);
  seen.add(flag);
  if (["--project", "--timestamp", "--bookmark"].includes(flag)) {
    const value = args[++i];
    if (!value?.trim() || value.startsWith("-"))
      throw Error(flag + " requires a value");
  }
}
const project = args.indexOf("--project");
if (project >= 0) process.chdir(args[project + 1]);
if (command === "init") {
  await (
    await import("./setup")
  ).init(args.includes("--yes"), args.includes("--postgres"));
  process.exit(0);
}
// Bundled first, so the config can be TypeScript and import packages on any supported Node.js.
if (!existsSync("sync.config.ts"))
  throw Error(
    "No sync.config.ts here. Run liverow init, or add --project <folder>",
  );
const bundled = await build({
  absWorkingDir: process.cwd(),
  entryPoints: ["sync.config.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const rules: Rules = (
  await import(
    "data:text/javascript;base64," +
      Buffer.from(bundled.outputFiles[0].contents).toString("base64")
  )
).default;
const configFile =
  ["wrangler.json", "wrangler.jsonc"].find((f) => existsSync(f)) ?? "";
if (!configFile)
  throw Error(
    "Expected wrangler.json or wrangler.jsonc. Convert wrangler.toml to JSON to use this command",
  );
const errors: ParseError[] = [];
const config = parse(readFileSync(configFile, "utf8"), errors, {
  allowTrailingComma: true,
});
if (
  errors.length ||
  !config ||
  typeof config !== "object" ||
  Array.isArray(config)
)
  throw Error("Invalid Wrangler configuration in " + configFile);
const usesPostgres = !config.d1_databases?.length && config.hyperdrive?.length;
const desired = triggers(rules);
const db = new DatabaseSync(":memory:");
const migrations = readdirSync("migrations")
  .filter((n) => n.endsWith(".sql"))
  .sort();
if (!usesPostgres)
  for (const file of migrations)
    db.exec(readFileSync("migrations/" + file, "utf8"));
for (const [table, rule] of usesPostgres ? [] : Object.entries(rules)) {
  const schema = db
    .prepare("PRAGMA table_info(" + ident(table) + ")")
    .all() as unknown as {
    name: string;
    pk: number;
  }[];
  const pk = schema
    .filter((c) => c.pk)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.name);
  if (JSON.stringify(pk) !== JSON.stringify([rule.key].flat()))
    throw Error("Primary key mismatch for " + table);
  for (const part of rule.topics.flatMap(segments)) {
    if (part.column && !schema.some((c) => c.name === part.column))
      throw Error("Unknown column " + table + "." + part.column);
  }
}
const sql =
  "SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND lower(name) GLOB '_sync_*'";
type Trigger = { name: string; sql: string };
function changes(rows: Trigger[]) {
  const existing = new Map(rows.map((row) => [row.name, row.sql]));
  const statements = [];
  for (const [id, body] of existing)
    if (desired.get(id) !== body)
      statements.push("DROP TRIGGER " + ident(id) + ";");
  for (const [id, body] of desired)
    if (existing.get(id) !== body) statements.push(body + ";");
  return statements;
}
const delta = changes(db.prepare(sql).all() as unknown as Trigger[]);
const needsMeta = !db
  .prepare("SELECT 1 FROM sqlite_schema WHERE name='_sync_topic_pending'")
  .get();
// The project's own Wrangler, started through Node.js so it also works on Windows, where the
// installed command is a script that cannot be started directly.
function wranglerCommand(): [string, string[]] {
  // Looked up by hand: resolving through a module loader can download a missing package.
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const root = join(dir, "node_modules/wrangler");
    if (existsSync(join(root, "package.json"))) {
      const { bin } = JSON.parse(
        readFileSync(join(root, "package.json"), "utf8"),
      );
      const node = process.versions.bun ? "node" : process.execPath;
      return [node, [join(root, bin.wrangler)]];
    }
    if (dirname(dir) === dir) return ["wrangler", []];
  }
}
const [wranglerBin, wranglerArgs] = wranglerCommand();
function d1Target() {
  const bindings = config.d1_databases?.filter(
    (database: { binding: string }) => database.binding === "DB",
  );
  if (bindings?.length !== 1)
    throw Error("Configure exactly one D1 database with the DB binding");
  const { database_name: name, database_id: id } = bindings[0];
  return name && id ? `${name} (${id})` : (name ?? id ?? `${config.name}:DB`);
}
function wrangler(argv: string[], capture = false) {
  const proc = spawnSync(wranglerBin, [...wranglerArgs, ...argv], {
    stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
    encoding: "utf8",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  if (proc.error)
    throw Error("Wrangler is not installed in this project", {
      cause: proc.error,
    });
  if (proc.status !== 0) throw Error("Wrangler failed: " + argv[0]);
  return proc.stdout ?? "";
}
if (
  ["check", "dev", "deploy", "status", "restore"].includes(command) &&
  !(usesPostgres && command === "status")
) {
  const version = wrangler(["--version"], true).trim();
  const [major, minor] = version.split(".").map(Number);
  if (major !== 4 || !Number.isInteger(minor) || minor < 154)
    throw Error(
      "This release supports Wrangler 4.154 to 4.172. Found " + version,
    );
  if (minor > 172)
    console.warn("Tested with Wrangler 4.154 to 4.172. Found " + version);
}
function generate() {
  if (delta.length || needsMeta) {
    const n = Math.max(0, ...migrations.map((f) => parseInt(f) || 0)) + 1;
    writeFileSync(
      "migrations/" + String(n).padStart(4, "0") + "_sync.sql",
      [metadata, ...delta].join("\n") + "\n",
      { flag: "wx" },
    );
  }
  writeTypes();
}
function writeTypes() {
  const type =
    "export type TrackedTable = " +
    Object.keys(rules)
      .map((k) => JSON.stringify(k))
      .join(" | ") +
    "\n";
  if (
    !existsSync("sync.generated.ts") ||
    readFileSync("sync.generated.ts", "utf8") !== type
  )
    writeFileSync("sync.generated.ts", type);
}
async function buildAssets() {
  if (existsSync("browser.ts") && config.assets) {
    await build({
      absWorkingDir: process.cwd(),
      entryPoints: ["browser.ts"],
      outdir: config.assets.directory,
      bundle: true,
      format: "esm",
      platform: "browser",
      logLevel: "error",
    });
  }
}
if (usesPostgres) {
  const postgres = await import("./postgres");
  const text = postgres.generate(rules, migrations);
  if (command === "generate") {
    if (text) postgres.write(text, migrations);
    writeTypes();
  } else if (command === "check" || command === "deploy") {
    if (text) throw Error("Topic rules and committed migrations differ");
    const plan = args.includes("--plan");
    if (
      command === "deploy" &&
      !plan &&
      !args.includes("--yes") &&
      !process.stdin.isTTY
    )
      throw Error("Deployment requires --yes in non-interactive mode");
    // The database must already track everything the new Worker relies on.
    await postgres.check(rules);
    if (command === "deploy") {
      await buildAssets();
      wrangler(["deploy", "--dry-run", "--config", configFile]);
      if (!plan) {
        const { confirm } = await import("./setup");
        await confirm("Deploy " + config.name + "?", args.includes("--yes"));
        wrangler(["deploy", "--config", configFile]);
      }
    }
  } else if (command === "status") {
    if (args.includes("--remote"))
      throw Error("--remote selects a D1 target. Set LIVEROW_DATABASE_URL for PostgreSQL");
    process.exitCode = await postgres.status();
  } else if (command === "dev") {
    const name =
      "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_" +
      config.hyperdrive[0].binding;
    // A local connection, so development cannot reach the deployed database by accident.
    if (!process.env[name]) throw Error("Set " + name + " to a local database");
    if (config.hyperdrive.some((h: { remote?: boolean }) => h.remote))
      throw Error("Unsupported or remote development binding");
    if (text) postgres.write(text, migrations);
    writeTypes();
    await buildAssets();
    wrangler(["dev", "--local", "--config", configFile, "--test-scheduled"]);
  } else
    throw Error(
      "With PostgreSQL this command supports generate, check, status, dev and deploy",
    );
} else if (command === "generate") generate();
else if (command === "check") {
  if (delta.length || needsMeta)
    throw Error("Topic rules and committed migrations differ");
  const result = JSON.parse(
    wrangler(
      [
        "d1",
        "execute",
        "DB",
        args.includes("--remote") ? "--remote" : "--local",
        "--command",
        sql,
        "--json",
      ],
      true,
    ),
  );
  if (changes(result[0].results).length)
    throw Error("Installed triggers differ from topic rules");
} else if (command === "status" || command === "restore") {
  const target = d1Target();
  const { status, restore } = await import("./operate");
  const run = (argv: string[]) =>
    wrangler([...argv, "--config", configFile], true);
  if (command === "status")
    process.exitCode = status(run, args.includes("--remote"));
  else await restore(run, args, target);
} else if (command === "deploy") {
  const target = d1Target();
  if (delta.length || needsMeta)
    throw Error("Generate and commit current migrations before deployment");
  if (
    !args.includes("--yes") &&
    !process.stdin.isTTY &&
    !args.includes("--plan")
  )
    throw Error("Deployment requires --yes in non-interactive mode");
  const remoteRows = (query: string) =>
    JSON.parse(
      wrangler(
        [
          "d1",
          "execute",
          "DB",
          "--remote",
          "--config",
          configFile,
          "--command",
          query,
          "--json",
        ],
        true,
      ),
    )[0].results;
  const hasLedger =
    remoteRows(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name='d1_migrations'",
    ).length > 0;
  const applied: string[] = hasLedger
    ? remoteRows("SELECT name FROM d1_migrations ORDER BY id").map(
        (r: { name: string }) => r.name,
      )
    : [];
  if (applied.some((file, i) => migrations[i] !== file))
    throw Error("Remote migration history differs from local files");
  const baseline = new DatabaseSync(":memory:");
  for (const file of applied)
    baseline.exec(readFileSync("migrations/" + file, "utf8"));
  const expected = baseline.prepare(sql + " ORDER BY name").all();
  const actual = remoteRows(sql + " ORDER BY name");
  if (JSON.stringify(expected) !== JSON.stringify(actual))
    throw Error("Remote triggers differ from applied migrations");
  const pending = migrations.slice(applied.length);
  console.log(
    "Worker",
    config.name,
    "database",
    target,
    "pending migrations",
    pending,
  );
  if (applied.length && pending.length) {
    const compatible = existsSync("sync.compatibility.json")
      ? JSON.parse(readFileSync("sync.compatibility.json", "utf8"))
      : {};
    for (const file of pending) {
      const hash = createHash("sha256")
        .update(readFileSync("migrations/" + file))
        .digest("hex");
      if (compatible[file] !== hash)
        throw Error(
          "Test this migration against the deployed Worker and record its SHA-256 in sync.compatibility.json: " +
            file +
            " " +
            hash,
        );
    }
  }
  await buildAssets();
  wrangler(["deploy", "--dry-run", "--config", configFile]);
  if (!args.includes("--plan")) {
    await (
      await import("./setup")
    ).confirm(
      "Apply listed migrations and deploy " + config.name + "?",
      args.includes("--yes"),
    );
    if (pending.length)
      wrangler([
        "d1",
        "migrations",
        "apply",
        "DB",
        "--remote",
        "--config",
        configFile,
      ]);
    wrangler(["deploy", "--config", configFile]);
  }
} else if (command === "dev") {
  // Accept the minimal local profile only. Other binding kinds can implicitly reach remote resources.
  if (
    Object.keys(config).some(
      (k) =>
        ![
          "$schema",
          "name",
          "main",
          "vars",
          "compatibility_flags",
          "compatibility_date",
          "d1_databases",
          "durable_objects",
          "migrations",
          "triggers",
          "assets",
          "r2_buckets",
          "ratelimits",
          "observability",
          "workers_dev",
          "preview_urls",
          // Deployment routes do not bind remote resources in local development.
          "routes",
          // Where the Worker runs. Not a binding, so it cannot reach remote resources.
          "placement",
        ].includes(k),
    ) ||
    config.durable_objects?.bindings?.some((b: object) =>
      Object.keys(b).some((k) => !["name", "class_name"].includes(k)),
    ) ||
    config.r2_buckets?.some((b: object) =>
      Object.keys(b).some((k) => !["binding", "bucket_name"].includes(k)),
    ) ||
    config.d1_databases.length !== 1 ||
    Object.keys(config.d1_databases[0]).some(
      (k) => !["binding", "database_name", "database_id"].includes(k),
    )
  )
    throw Error("Unsupported or remote development binding");
  generate();
  wrangler([
    "d1",
    "migrations",
    "apply",
    "DB",
    "--local",
    "--config",
    configFile,
  ]);
  await buildAssets();
  const worker = spawn(
    wranglerBin,
    [
      ...wranglerArgs,
      "dev",
      "--local",
      "--config",
      configFile,
      "--test-scheduled",
    ],
    {
      stdio: "inherit",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    },
  );
  const exited = new Promise<number>((done) =>
    worker.on("exit", (code) => done(code ?? 1)),
  );
  const { watch } = await import("node:fs");
  let changed: ReturnType<typeof setTimeout> | undefined;
  function migrate() {
    clearTimeout(changed);
    changed = setTimeout(() => {
      try {
        const regen = spawnSync(
          process.execPath,
          [...process.execArgv, process.argv[1], "generate"],
          { stdio: ["ignore", "inherit", "inherit"] },
        );
        if (regen.status === 0)
          wrangler([
            "d1",
            "migrations",
            "apply",
            "DB",
            "--local",
            "--config",
            configFile,
          ]);
      } catch (error) {
        console.error(error);
      }
    }, 100);
  }
  const watchers = [
    watch(".", (_event, file) => {
      if (file === "sync.config.ts") migrate();
      if (file === "browser.ts") void buildAssets().catch(console.error);
    }),
    watch("migrations", (_event, file) => {
      if (file?.endsWith(".sql")) migrate();
    }),
  ];
  process.on("SIGTERM", () => worker.kill());
  process.on("SIGINT", () => worker.kill());
  const code = await exited;
  clearTimeout(changed);
  for (const watcher of watchers) watcher.close();
  process.exitCode = code;
}
