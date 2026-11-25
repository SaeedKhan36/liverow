import { test, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

test("local CLI detects missing rules and installed trigger drift", () => {
  const project = mkdtempSync(resolve("examples/.cli-test-"));
  const cli = (command: string) =>
    execFileSync(
      "bun",
      [resolve("packages/cli/index.ts"), command, "--project", project],
      { stdio: "pipe" },
    );
  const wrangler = (...args: string[]) =>
    execFileSync("wrangler", args, { cwd: project, stdio: "pipe" });
  try {
    cpSync("examples/shop", project, {
      recursive: true,
      filter: (p) => !p.endsWith(".wrangler"),
    });
    const files = () =>
      readdirSync(project + "/migrations").map((name) => [
        name,
        readFileSync(project + "/migrations/" + name, "utf8"),
      ]);
    const before = files();
    cli("generate");
    cli("generate");
    expect(files()).toEqual(before);
    wrangler("d1", "migrations", "apply", "DB", "--local");
    cli("check");
    const sql = (statement: string) =>
      wrangler("d1", "execute", "DB", "--local", "--command", statement);
    expect(String(cli("status"))).toContain("Pending topics 0");
    sql("INSERT INTO products VALUES(1,1)");
    expect(String(cli("status"))).toMatch(
      /inventory {2}version 1 {2}handled 0/,
    );
    sql("UPDATE _sync_log SET created_at=unixepoch()-400");
    try {
      cli("status");
      throw Error("status should fail");
    } catch (e) {
      expect(String((e as { stdout: Buffer }).stdout)).toContain("STUCK");
    }
    const path = project + "/sync.config.ts";
    const original = readFileSync(path, "utf8");
    writeFileSync(path, original.replace('"inventory"', '"warehouse"'));
    expect(() => cli("check")).toThrow(/Topic rules/);
    writeFileSync(path, original);
    wrangler(
      "d1",
      "execute",
      "DB",
      "--local",
      "--command",
      'DROP TRIGGER "_sync_AFTER_UPDATE_products"',
    );
    expect(() => cli("check")).toThrow(/Installed triggers/);
    const config = JSON.parse(readFileSync(project + "/wrangler.json", "utf8"));
    config.d1_databases[0].remote = true;
    writeFileSync(project + "/wrangler.json", JSON.stringify(config));
    expect(() => cli("dev")).toThrow(/remote development binding/);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}, 240000);
