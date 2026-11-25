#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { triggers, metadata, ident, segments, type Rules } from "@liverow/d1";

const [command, ...args] = process.argv.slice(2);
const project = args.indexOf("--project");
if (project >= 0) process.chdir(args[project + 1]);
if (command === "init") {
  await (await import("./setup")).init(args.includes("--yes"));
  process.exit(0);
}
const rules: Rules = (await import(resolve("sync.config.ts"))).default;
const desired = triggers(rules);
const db = new Database(":memory:");
const migrations = readdirSync("migrations")
  .filter((n) => n.endsWith(".sql"))
  .sort();
for (const file of migrations)
  db.exec(readFileSync("migrations/" + file, "utf8"));
for (const [table, rule] of Object.entries(rules)) {
  const schema = db.query("PRAGMA table_info(" + ident(table) + ")").all() as {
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
const delta = changes(db.query(sql).all() as Trigger[]);
const needsMeta = !db
  .query("SELECT 1 FROM sqlite_schema WHERE name='_sync_topic_pending'")
  .get();
const configFile =
  ["wrangler.json", "wrangler.jsonc"].find((f) => existsSync(f)) ?? "";
if (!configFile)
  throw Error(
    "Expected wrangler.json or wrangler.jsonc. Convert wrangler.toml to JSON to use this command",
  );
const config = (await import(resolve(configFile), { with: { type: "jsonc" } }))
  .default;
function wrangler(argv: string[], capture = false) {
  const proc = Bun.spawnSync(["wrangler", ...argv], {
    stdout: capture ? "pipe" : "inherit",
    stderr: "inherit",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  if (proc.exitCode) throw Error("Wrangler failed: " + argv[0]);
  return proc.stdout?.toString() || "";
}
if (["check", "dev", "deploy"].includes(command)) {
  const version = wrangler(["--version"], true).trim();
  const [major, minor] = version.split(".").map(Number);
  if (major !== 4 || minor < 154)
    throw Error(
      "This release supports Wrangler 4.154 to 4.168. Found " + version,
    );
  if (minor > 168)
    console.warn("Tested with Wrangler 4.154 to 4.168. Found " + version);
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
    const result = await Bun.build({
      entrypoints: ["./browser.ts"],
      outdir: config.assets.directory,
      target: "browser",
    });
    if (!result.success) throw Error(result.logs.join("\n"));
  }
}
if (command === "generate") generate();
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
} else if (command === "deploy") {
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
  const baseline = new Database(":memory:");
  for (const file of applied)
    baseline.exec(readFileSync("migrations/" + file, "utf8"));
  const expected = baseline.query(sql + " ORDER BY name").all();
  const actual = remoteRows(sql + " ORDER BY name");
  if (JSON.stringify(expected) !== JSON.stringify(actual))
    throw Error("Remote triggers differ from applied migrations");
  const pending = migrations.slice(applied.length);
  console.log(
    "Worker",
    config.name,
    "database",
    config.d1_databases[0].database_name,
    "pending migrations",
    pending,
  );
  if (applied.length && pending.length) {
    const compatible = existsSync("sync.compatibility.json")
      ? JSON.parse(readFileSync("sync.compatibility.json", "utf8"))
      : {};
    for (const file of pending) {
      const hash = new Bun.CryptoHasher("sha256")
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
  const worker = Bun.spawn(
    ["wrangler", "dev", "--local", "--config", configFile, "--test-scheduled"],
    {
      stdout: "inherit",
      stderr: "inherit",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    },
  );
  const { watch } = await import("node:fs");
  let changed: ReturnType<typeof setTimeout> | undefined;
  function migrate() {
    clearTimeout(changed);
    changed = setTimeout(() => {
      try {
        const regen = Bun.spawnSync(
          [process.execPath, import.meta.path, "generate"],
          { stderr: "inherit" },
        );
        if (!regen.exitCode)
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
  await worker.exited;
  clearTimeout(changed);
  for (const watcher of watchers) watcher.close();
  process.exitCode = worker.exitCode ?? 1;
} else throw Error("Expected init, generate, check, dev or deploy");
