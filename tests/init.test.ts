import { test, expect } from "vitest";
import {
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
    mkdirSync(join(dir, "node_modules/@liverow"), { recursive: true });
    for (const pkg of ["d1", "server"])
      symlinkSync(
        resolve("packages", pkg),
        join(dir, "node_modules/@liverow", pkg),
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
