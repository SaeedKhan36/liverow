// bun scripts/pack.ts <output directory>: build the package tarballs that would be published.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
export function pack(root: string, out: string) {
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
export function useTarballs(project: string, tarballs: Record<string, string>) {
  const path = join(project, "package.json");
  const pkg = JSON.parse(readFileSync(path, "utf8"));
  for (const field of ["dependencies", "devDependencies"])
    for (const name of Object.keys(pkg[field] ?? {}))
      if (tarballs[name]) pkg[field][name] = tarballs[name];
  pkg.overrides = { ...pkg.overrides, ...tarballs };
  writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
}
if (import.meta.main) {
  const [out, project] = process.argv.slice(2);
  if (!out) throw Error("Usage: bun scripts/pack.ts <output> [project]");
  const tarballs = pack(join(import.meta.dir, ".."), out);
  if (project) useTarballs(project, tarballs);
  console.log(Object.values(tarballs).join("\n"));
}
