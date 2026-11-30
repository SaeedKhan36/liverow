// bun scripts/node.ts: packs the packages, then builds and checks a new app using only Node.js and
// npm, the way a first-time user would. Uses the npm registry or cache for other packages.
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pack } from "./pack";
const work = mkdtempSync(join(tmpdir(), "liverow-node-"));
try {
  const tarballs = pack(join(import.meta.dir, ".."), join(work, "packed"));
  // A path with Node.js and npm only, so nothing can quietly fall back to Bun.
  const bin = join(work, "bin");
  mkdirSync(bin);
  for (const tool of ["node", "npm", "npx"]) {
    const found = Bun.which(tool);
    if (!found) throw Error(tool + " is required for this test");
    symlinkSync(found, join(bin, tool));
  }
  const path = [bin, "/usr/bin", "/bin"].filter(
    (dir) => dir === bin || !Bun.which("bun", { PATH: dir }),
  );
  const run = (cwd: string, ...cmd: string[]) => {
    const proc = Bun.spawnSync(cmd, {
      cwd,
      env: {
        ...process.env,
        PATH: path.join(":"),
        CI: "1",
        WRANGLER_SEND_METRICS: "false",
      },
      stderr: "pipe",
    });
    if (proc.exitCode)
      throw Error(cmd.join(" ") + "\n" + proc.stdout + proc.stderr);
    console.log("PASS", cmd.slice(0, 3).join(" "));
    return String(proc.stdout);
  };
  const boot = join(work, "boot"),
    app = join(work, "app");
  mkdirSync(boot);
  mkdirSync(app);
  const local = ["core", "d1", "postgres", "cli"].map(
    (n) => tarballs["@liverow/" + n],
  );
  writeFileSync(join(boot, "package.json"), '{"private":true}');
  run(boot, join(bin, "npm"), "install", ...local);
  run(boot, join(boot, "node_modules/.bin/liverow"), "init", "--project", app);
  const file = join(app, "package.json");
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  // npm refuses an override that disagrees with a direct dependency, so list them all.
  for (const name of Object.keys(tarballs))
    if (name !== "@liverow/react" && !pkg.devDependencies[name])
      pkg.dependencies[name] = tarballs[name];
  pkg.devDependencies["@liverow/cli"] = tarballs["@liverow/cli"];
  writeFileSync(file, JSON.stringify(pkg));
  run(app, join(bin, "npm"), "install");
  const npx = join(bin, "npx");
  run(app, npx, "liverow", "generate");
  run(app, npx, "wrangler", "d1", "migrations", "apply", "DB", "--local");
  run(app, npx, "liverow", "check");
  // Mistakes are explained in one line, not a stack.
  const wrong = Bun.spawnSync([npx, "liverow", "nonsense"], {
    cwd: app,
    env: { ...process.env, PATH: path.join(":") },
    stderr: "pipe",
  });
  if (
    wrong.exitCode !== 1 ||
    !/^liverow: Expected init.*\n$/.test(String(wrong.stderr))
  )
    throw Error("Unclear error: " + wrong.stderr);
  if (!run(app, npx, "liverow", "status").includes("Pending topics 0"))
    throw Error("Unexpected status");
  run(
    app,
    npx,
    "wrangler",
    "deploy",
    "--dry-run",
    "--outdir",
    join(work, "out"),
  );
  console.log(
    "New app works with",
    run(app, join(bin, "node"), "--version").trim(),
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
