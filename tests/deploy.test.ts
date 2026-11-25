import { test, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
test("deployment checks and confirmation precede remote writes; failed deploy leaves migrations applied", () => {
  const dir = mkdtempSync(join(tmpdir(), "liverow-deploy-")),
    project = join(dir, "shop"),
    log = join(dir, "calls");
  cpSync(resolve("examples/shop"), project, {
    recursive: true,
    filter: (p) => !p.endsWith(".wrangler") && !p.endsWith(".dev.vars"),
  });
  cpSync(resolve("examples/shared"), join(dir, "shared"), { recursive: true });
  writeFileSync(
    join(dir, "wrangler"),
    `#!/usr/bin/env bun
import {appendFileSync} from 'node:fs';
const args=process.argv.slice(2);
appendFileSync(process.env.CALLS,JSON.stringify(args)+'\\n')
if(args[0]==='--version')console.log('4.154.0')
else if(args[1]==='time-travel'&&args[2]==='info')console.log(JSON.stringify({bookmark:args.includes('--timestamp')?'then':'now'}))
else if(args[1]==='time-travel')console.log('{}')
else if(process.env.RESET_FAILS&&args.some(s=>s.startsWith('UPDATE _sync_meta')))process.exit(1)
else if(args.includes('execute'))console.log(JSON.stringify([{results:process.env.DRIFT && args.includes('--command') && args.some(s=>s.includes("type='trigger'"))?[{name:'changed',sql:'changed'}]:[]}]))
else if(args[0]==='deploy'&&!args.includes('--dry-run'))process.exit(1)
`,
    { mode: 0o755 },
  );
  const cli = (command: string, args: string[], extra = {}) =>
    execFileSync(
      "bun",
      [
        resolve("packages/cli/index.ts"),
        command,
        "--project",
        project,
        ...args,
      ],
      {
        env: {
          ...process.env,
          PATH: dir + ":" + process.env.PATH,
          CALLS: log,
          ...extra,
        },
        stdio: "pipe",
      },
    );
  const deploy = (args: string[], extra = {}) => cli("deploy", args, extra);
  const calls = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
  try {
    expect(() => deploy([])).toThrow(/requires --yes/);
    expect(calls().some((args) => args.includes("--remote"))).toBe(false);
    expect(() => deploy(["--yes"], { DRIFT: "1" })).toThrow(
      /Remote triggers differ/,
    );
    expect(calls().some((args) => args.includes("apply"))).toBe(false);
    deploy(["--plan"]);
    expect(calls().some((args) => args.includes("apply"))).toBe(false);
    expect(() => deploy(["--yes"])).toThrow(/Wrangler failed/);
    expect(calls().at(-2)).toContain("apply");
    expect(calls().at(-1)).toEqual(["deploy", "--config", "wrangler.json"]);
    const changed = (from: number) =>
      calls()
        .slice(from)
        .filter((c) => c.includes("restore") || c.join().includes("UPDATE"))
        .map((c) => (c.includes("restore") ? c[c.length - 4] : "reset"));
    let from = calls().length;
    for (const args of [[], ["--timestamp", "x", "--bookmark", "y"]])
      expect(() => cli("restore", [...args, "--yes"])).toThrow(/Give one of/);
    expect(() =>
      cli("restore", ["--timestamp", "2026-01-01T00:00:00Z"]),
    ).toThrow(/requires --yes/);
    expect(changed(from)).toEqual([]);
    const out = String(
      cli("restore", ["--timestamp", "2026-01-01T00:00:00Z", "--yes"]),
    );
    expect(out).toContain("liverow restore --bookmark now");
    expect(changed(from)).toEqual(["then", "reset"]);
    from = calls().length;
    expect(() =>
      cli("restore", ["--bookmark", "mine", "--yes"], { RESET_FAILS: "1" }),
    ).toThrow(/viewers were NOT told/);
    expect(changed(from)).toEqual(["mine", ...Array(5).fill("reset")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120000);
