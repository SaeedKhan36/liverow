import { test, expect } from "vitest";
import {
  existsSync,
  renameSync,
  statSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
test("a third schema from init runs a live read using the same workspace packages", async () => {
  const dir = mkdtempSync(join(tmpdir(), "liverow-board-"));
  const cli = (...args: string[]) =>
    execFileSync(
      "bun",
      [resolve("packages/cli/index.ts"), ...args, "--project", dir],
      { stdio: "pipe" },
    );
  let mf: Miniflare | undefined;
  try {
    cli("init");
    const config = readFileSync(join(dir, "wrangler.json"), "utf8");
    cli("init", "--yes");
    expect(readFileSync(join(dir, "wrangler.json"), "utf8")).toBe(config);
    for (const file of ["public/index.html", "browser.ts", "package.json"])
      expect(existsSync(join(dir, file))).toBe(true);
    expect(statSync(join(dir, ".dev.vars")).mode & 0o077).toBe(0);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain(
      ".dev.vars",
    );
    mkdirSync(join(dir, "node_modules/@liverow"), { recursive: true });
    for (const pkg of ["d1", "server"])
      symlinkSync(
        resolve("packages", pkg),
        join(dir, "node_modules/@liverow", pkg),
      );
    // A commented wrangler.jsonc works the same way.
    renameSync(join(dir, "wrangler.json"), join(dir, "wrangler.jsonc"));
    writeFileSync(
      join(dir, "wrangler.jsonc"),
      "// comment\n" + readFileSync(join(dir, "wrangler.jsonc"), "utf8"),
    );
    cli("generate");
    const script = execFileSync(
      "bun",
      [
        "build",
        "worker.ts",
        "--target",
        "browser",
        "--external",
        "cloudflare:workers",
      ],
      { cwd: dir, encoding: "utf8" },
    );
    mf = new Miniflare(
      convertV4MiniflareOptions({
        name: "board",
        modules: true,
        script,
        compatibilityDate: "2025-01-01",
        durableObjects: { ROOMS: { className: "SyncRoom", useSQLite: true } },
        d1Databases: ["DB"],
        bindings: { SYNC_SECRET: crypto.randomUUID() },
      }),
    );
    const db = await mf.getD1Database("DB");
    for (const file of ["0001_tasks.sql", "0002_sync.sql"]) {
      const parts = readFileSync(join(dir, "migrations", file), "utf8")
        .trim()
        .split(/;\n(?=CREATE |INSERT OR IGNORE INTO _sync_meta|DROP TRIGGER)/);
      await db.batch(parts.map((sql) => db.prepare(sql)));
    }
    await db.prepare("INSERT INTO tasks(title) VALUES(?)").bind("Review").run();
    const res = await mf.dispatchFetch("http://localhost/sync/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "tasks", args: {} }),
    });
    expect(await res.json()).toMatchObject({
      version: 1,
      data: [{ id: 1, title: "Review" }],
    });
  } finally {
    await mf?.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("init in an existing project leaves its frontend, ignore rules and manifest alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "liverow-existing-"));
  try {
    writeFileSync(join(dir, "package.json"), '{"name":"mine"}');
    writeFileSync(join(dir, ".gitignore"), "dist/\n");
    const cli = (...args: string[]) =>
      execFileSync(
        "bun",
        [resolve("packages/cli/index.ts"), "init", ...args, "--project", dir],
        { stdio: "pipe" },
      );
    expect(() => cli()).toThrow();
    expect(existsSync(join(dir, "worker.ts"))).toBe(false);
    cli("--yes");
    expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(
      '{"name":"mine"}',
    );
    expect(existsSync(join(dir, "worker.ts"))).toBe(true);
    for (const file of [".dev.vars", "browser.ts", "public"])
      expect(existsSync(join(dir, file))).toBe(false);
    expect(
      JSON.parse(readFileSync(join(dir, "wrangler.json"), "utf8")).assets,
    ).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("init checks the final Git rule before writing a local secret", () => {
  const dir = mkdtempSync(join(tmpdir(), "liverow-ignore-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    for (const rules of [
      ".dev.vars.local\n",
      ".dev.vars*\n!.dev.vars\n",
      "/.dev.vars\n",
    ]) {
      writeFileSync(join(dir, ".gitignore"), rules);
      execFileSync(
        "bun",
        [resolve("packages/cli/index.ts"), "init", "--yes", "--project", dir],
        { stdio: "pipe" },
      );
      expect(existsSync(join(dir, ".dev.vars"))).toBe(rules === "/.dev.vars\n");
    }
    execFileSync("git", ["add", "-f", ".dev.vars"], { cwd: dir });
    rmSync(join(dir, ".gitignore"));
    rmSync(join(dir, ".dev.vars"));
    execFileSync(
      "bun",
      [resolve("packages/cli/index.ts"), "init", "--yes", "--project", dir],
      { stdio: "pipe" },
    );
    expect(existsSync(join(dir, ".dev.vars"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
