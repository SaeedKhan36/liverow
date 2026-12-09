import { test, expect } from "vitest";
import {
  existsSync,
  statSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
// Building and running a new app is covered by scripts/node.ts and scripts/guide.ts.
test("init keeps its secret file private and is safe to run twice", () => {
  const dir = mkdtempSync(join(tmpdir(), "liverow-board-"));
  const cli = (...args: string[]) =>
    execFileSync(
      "bun",
      [resolve("packages/cli/index.ts"), ...args, "--project", dir],
      { stdio: "pipe" },
    );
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
  } finally {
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
