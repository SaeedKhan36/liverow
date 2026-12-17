// bun scripts/pack.ts <output directory>: build the package tarballs that would be published.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
// The workspace runs TypeScript directly. Published packages carry JavaScript and type
// declarations.
function compile(root: string, stage: string) {
  const built = join(stage, "built");
  const proc = Bun.spawnSync(
    [
      join(root, "node_modules/.bin/tsc"),
      "-p",
      join(root, "tsconfig.build.json"),
      "--outDir",
      built,
    ],
    { cwd: root, stdout: "pipe" },
  );
  if (proc.exitCode) throw Error(proc.stdout.toString());
  for (const name of readdirSync(join(root, "packages"))) {
    const cwd = join(stage, "packages", name);
    const source = join(root, "packages", name);
    mkdirSync(cwd, { recursive: true });
    // Stage only release files. Never pick up a stale dist or local template backups.
    for (const file of ["package.json", "LICENSE", "README.md"]) {
      if (file === "README.md" && !existsSync(join(source, file))) continue;
      cpSync(join(source, file), join(cwd, file));
    }
    const path = join(cwd, "package.json");
    const pkg = JSON.parse(readFileSync(path, "utf8"));
    for (const dep of Object.keys(pkg.dependencies ?? {}))
      if (pkg.dependencies[dep] === "workspace:*")
        pkg.dependencies[dep] = pkg.version;
    {
      cpSync(join(built, name), join(cwd, "dist"), { recursive: true });
      for (const file of readdirSync(join(cwd, "dist"))) {
        const at = join(cwd, "dist", file);
        writeFileSync(
          at,
          readFileSync(at, "utf8").replace(
            /((?:from\s+|import\()")(\.\/\w+)(")/g,
            "$1$2.js$3",
          ),
        );
      }
      pkg.files = ["dist", "LICENSE"];
      if (pkg.bin) {
        pkg.bin = { liverow: "dist/index.js" };
        pkg.files.push("templates");
        for (const template of readdirSync(join(source, "templates"))) {
          if (template.endsWith(".txt"))
            cpSync(join(source, "templates", template), join(cwd, "templates", template));
        }
      } else
        pkg.exports = {
          ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
        };
    }
    writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
  }
  return stage;
}
export function pack(root: string, out: string) {
  mkdirSync(out, { recursive: true });
  const stage = mkdtempSync(join(tmpdir(), "liverow-pack-"));
  try {
    return archive(compile(root, stage), out);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
export function archive(root: string, out: string) {
  mkdirSync(out, { recursive: true });
  const tarballs: Record<string, string> = {};
  for (const name of readdirSync(join(root, "packages"))) {
    const cwd = join(root, "packages", name);
    const { version } = JSON.parse(
      readFileSync(join(cwd, "package.json"), "utf8"),
    );
    const proc = Bun.spawnSync(
      [process.execPath, "pm", "pack", "--destination", resolve(out)],
      { cwd, stderr: "pipe" },
    );
    if (proc.exitCode) throw Error(proc.stderr.toString());
    tarballs["@liverow/" + name] =
      "file:" + resolve(out, `liverow-${name}-${version}.tgz`);
  }
  return tarballs;
}
// Point a project at local tarballs, so it installs exactly what npm would serve.
export function useTarballs(
  project: string,
  tarballs: Record<string, string>,
  manager: "bun" | "npm" = "bun",
) {
  const path = join(project, "package.json");
  const pkg = JSON.parse(readFileSync(path, "utf8"));
  for (const field of ["dependencies", "devDependencies"])
    for (const name of Object.keys(pkg[field] ?? {}))
      if (tarballs[name]) pkg[field][name] = tarballs[name];
  // React is optional. The guide installs it separately.
  const { "@liverow/react": _, ...needed } = tarballs;
  if (manager === "npm") {
    // npm rejects file: overrides. Install the transitive workspace packages
    // directly so npm can satisfy their exact versions without the registry.
    pkg.dependencies ??= {};
    for (const [name, file] of Object.entries(needed))
      if (!pkg.devDependencies?.[name]) pkg.dependencies[name] = file;
  } else pkg.overrides = { ...pkg.overrides, ...needed };
  writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
}
if (import.meta.main) {
  const [out, project] = process.argv.slice(2);
  if (!out) throw Error("Usage: bun scripts/pack.ts <output> [project]");
  const tarballs = pack(join(import.meta.dir, ".."), out);
  if (project) useTarballs(project, tarballs, "npm");
  console.log(Object.values(tarballs).join("\n"));
}
