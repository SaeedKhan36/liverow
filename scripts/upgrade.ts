// bun scripts/upgrade.ts [git ref]: install that release in a fresh project, create data, then
// upgrade it to the working tree. Runs locally. Needs the package cache or network for dependencies.
import { $ } from "bun";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { archive, pack, useTarballs } from "./pack";

const root = resolve(import.meta.dir, "..");
const ref = process.argv[2] ?? "75fb628";
const work = mkdtempSync(join(tmpdir(), "liverow-upgrade-"));
const app = join(work, "app");
const check = (name: string, ok: unknown, detail: unknown = "") => {
  console.log(ok ? "PASS" : "FAIL", name, ok ? "" : detail);
  if (!ok) throw Error(name);
};
process.env.WRANGLER_SEND_METRICS = "false";
process.env.PATH = join(app, "node_modules/.bin") + ":" + process.env.PATH;
const cli = (...args: string[]) =>
  $`liverow ${args}`.cwd(app).quiet().nothrow();
const sql = async (query: string) =>
  JSON.parse(
    await $`wrangler d1 execute DB --local --json --command ${query}`
      .cwd(app)
      .quiet()
      .text(),
  )[0].results;
const migrate = () =>
  $`wrangler d1 migrations apply DB --local`.cwd(app).quiet();
const migrations = () =>
  Object.fromEntries(
    readdirSync(join(app, "migrations"))
      .sort()
      .map((f) => [f, readFileSync(join(app, "migrations", f), "utf8")]),
  );
async function port() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as { port: number };
  await new Promise((r) => s.close(r));
  return port;
}
async function serve() {
  const base = "http://127.0.0.1:" + (await port());
  const proc = Bun.spawn(
    [
      "wrangler",
      "dev",
      "--local",
      "--port",
      new URL(base).port,
      "--test-scheduled",
    ],
    { cwd: app, stdout: "ignore", stderr: "ignore", stdin: "ignore" },
  );
  for (let i = 0; ; i++) {
    if (i > 300) throw Error("Worker did not start");
    try {
      if ((await post(base, "read", { name: "tasks", args: {} })).ok) break;
    } catch {}
    await Bun.sleep(100);
  }
  return {
    base,
    stop: async () => {
      proc.kill();
      await proc.exited;
    },
  };
}
const post = (base: string, path: string, body: unknown) =>
  fetch(base + "/sync/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
let addName = "add";
const add = (base: string, title: string, id: string = title) =>
  post(base, "mutate", { name: addName, args: { title }, mutationId: id });
// A browser running a given client release, isolated from the other releases.
async function browser(client: string, base: string) {
  const { createClient } = await import(client);
  const api = createClient(base);
  const seen: string[] = [];
  let status = "";
  const stop = api.watch("tasks", {}, () => {
    const view = api.get("tasks", {});
    status = view.status;
    seen.splice(0, seen.length, ...(view.data ?? []).map((r: any) => r.title));
  });
  const shows = async (titles: string[]) => {
    for (let i = 0; i < 200; i++) {
      if (status === "live" && JSON.stringify(seen) === JSON.stringify(titles))
        return true;
      await Bun.sleep(50);
    }
    return false;
  };
  return { shows, stop, get: () => [status, seen] };
}
async function bundle(name: string) {
  const out = join(work, name);
  const entry = join(app, name + ".ts");
  writeFileSync(entry, 'export * from "@liverow/client"');
  // A separate process, because Bun remembers the replaced release.
  await $`bun build ${entry} --outdir ${out} --target browser`.quiet();
  return join(out, name + ".js");
}
const Native = WebSocket;
// Browsers add Origin themselves.
(globalThis as any).WebSocket = class extends Native {
  constructor(url: string, protocols: string | string[]) {
    super(url, {
      protocols: [protocols].flat(),
      headers: { Origin: new URL(url).origin.replace("ws", "http") },
    } as any);
  }
};
let server: Awaited<ReturnType<typeof serve>> | undefined;
try {
  const old = join(work, "old");
  mkdirSync(old);
  await $`git archive ${ref} | tar x -C ${old}`.cwd(root).quiet();
  await $`bun install --frozen-lockfile --ignore-scripts`.cwd(old).quiet();
  // Releases since the compiled packages must be tried in the form users got them.
  const before = (
    existsSync(join(old, "tsconfig.build.json")) ? pack : archive
  )(old, join(work, "before"));
  const after = pack(root, join(work, "after"));

  mkdirSync(app);
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({
      name: "upgrade-trial",
      private: true,
      dependencies: {
        "@liverow/client": "",
        "@liverow/d1": "",
        "@liverow/server": "",
      },
      devDependencies: {
        "@liverow/cli": "",
        wrangler: process.env.WRANGLER_VERSION ?? "4.172.0",
      },
    }),
  );
  useTarballs(app, before);
  await $`bun install`.cwd(app).quiet();
  const init = await cli("init", "--yes");
  check("old release scaffolds", init.exitCode === 0, init.stderr.toString());
  writeFileSync(join(app, ".dev.vars"), "SYNC_SECRET=" + crypto.randomUUID());
  const worker = readFileSync(join(app, "worker.ts"), "utf8");
  // The original app keeps its query across upgrades. Newer starters show newest first.
  const newestFirst = /ORDER BY id DESC/i.test(worker);
  const expected = (...titles: string[]) => newestFirst ? titles.reverse() : titles;
  // The npm starter already provides its own mutation. Only the first fixture needs one.
  if (worker.includes("addTask:")) addName = "addTask";
  writeFileSync(
    join(app, "worker.ts"),
    worker.replace(
      "mutations: {}",
      `mutations: { add: { args: { parse: (v: any) => v }, build: ({ title }: any) => ({
        guards: [], writes: [["INSERT INTO tasks(title) VALUES(?)", title]], result: { title } }) } }`,
    ),
  );
  check("old release generates", (await cli("generate")).exitCode === 0);
  await migrate();
  const oldClient = await bundle("client-old");
  const original = migrations();
  server = await serve();
  check("old server saves", (await add(server.base, "One")).ok);
  let page = await browser(oldClient, server.base);
  check("old client, old server", await page.shows(["One"]), page.get());
  page.stop();
  const [{ epoch }] = await sql("SELECT epoch FROM _sync_meta");
  await server.stop();

  useTarballs(app, after);
  await $`rm -rf node_modules bun.lock`.cwd(app);
  await $`bun install`.cwd(app).quiet();
  const newClient = await bundle("client-new");
  check(
    "releases really differ",
    before["@liverow/server"] !== after["@liverow/server"],
  );
  const stale = await cli("check");
  // Only a release that changes the tracking needs a migration.
  const changes = stale.stderr.toString().includes("migrations differ");
  const stale_ok = changes || (ref !== "75fb628" && stale.exitCode === 0);
  check(
    "new release checks existing migrations",
    stale_ok,
    stale.stdout.toString(),
  );
  // The new Worker must survive the moment before its migration is applied.
  server = await serve();
  check("new server, old schema saves", (await add(server.base, "Two")).ok);
  page = await browser(oldClient, server.base);
  check("old client, new server", await page.shows(expected("One", "Two")), page.get());
  check("generate", (await cli("generate")).exitCode === 0);
  const next = migrations();
  check(
    "earlier migrations untouched",
    Object.entries(original).every(([f, body]) => next[f] === body),
  );
  check(
    "adds only required migrations",
    Object.keys(next).length === Object.keys(original).length + Number(changes),
  );
  await server.stop();

  // The deployed old Worker keeps running while the new migration is applied.
  await migrate();
  useTarballs(app, before);
  await $`rm -rf node_modules bun.lock`.cwd(app);
  await $`bun install`.cwd(app).quiet();
  server = await serve();
  check("old server, new schema saves", (await add(server.base, "Three")).ok);
  page.stop();
  page = await browser(newClient, server.base);
  check(
    "new client, old server",
    await page.shows(expected("One", "Two", "Three")),
    page.get(),
  );
  page.stop();
  await server.stop();

  useTarballs(app, after);
  await $`rm -rf node_modules bun.lock`.cwd(app);
  await $`bun install`.cwd(app).quiet();
  const node =
    await $`node --input-type=module -e "await import('@liverow/core');await import('@liverow/d1');await import('@liverow/client')"`
      .cwd(app)
      .quiet()
      .nothrow();
  check(
    "packages load in plain Node.js",
    !node.exitCode,
    node.stderr.toString(),
  );
  const clean = await cli("check");
  check(
    "check passes after upgrade",
    clean.exitCode === 0,
    clean.stderr.toString(),
  );
  const files = Object.keys(migrations()).length;
  await cli("generate");
  check("generate is settled", Object.keys(migrations()).length === files);
  server = await serve();
  check(
    "retry of an old save is not repeated",
    (await add(server.base, "One")).ok,
  );
  page = await browser(newClient, server.base);
  check(
    "new client, new server",
    await page.shows(expected("One", "Two", "Three")),
    page.get(),
  );
  const other = await browser(oldClient, server.base);
  await add(server.base, "Four");
  const all = ["One", "Two", "Three", "Four"];
  check(
    "live update to both client releases",
    (await page.shows(expected(...all))) && (await other.shows(expected(...all))),
  );
  await sql("INSERT INTO tasks(title) VALUES('Direct')");
  await fetch(server.base + "/__scheduled?cron=*+*+*+*+*");
  check(
    "minute check still repairs direct SQL",
    await page.shows(expected(...all, "Direct")),
    page.get(),
  );
  page.stop();
  other.stop();
  const [meta] = await sql("SELECT epoch FROM _sync_meta");
  check("epoch kept", meta.epoch === epoch);
  const [topic] = await sql(
    "SELECT version FROM _sync_topic WHERE topic='board'",
  );
  check("version counter kept", topic.version === 5, topic);
  console.log("Upgrade from", ref, "passed");
} finally {
  await server?.stop();
  if (existsSync(work)) rmSync(work, { recursive: true, force: true });
}
process.exit();
