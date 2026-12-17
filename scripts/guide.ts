// bun scripts/guide.ts: does what docs/integration.md says, using its own code blocks, and checks
// in a browser that every promised result appears. The guide cannot go stale unnoticed.
import { chromium } from "@playwright/test";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pack, useTarballs } from "./pack";
const root = join(import.meta.dir, "..");
const guide = readFileSync(join(root, "docs/integration.md"), "utf8");
const block = (label: string) => {
  const found = [...guide.matchAll(/```(\S+)[ ]([^\n]+)\n([\s\S]*?)```/g)].find(
    (m) => m[2] === label,
  );
  if (!found) throw Error("The guide has no block " + label);
  return found[3];
};
const work = mkdtempSync(join(tmpdir(), "liverow-guide-"));
const app = join(work, "board");
mkdirSync(app);
const base = "http://localhost:8787";
process.env.WRANGLER_SEND_METRICS = "false";
const run = (...cmd: string[]) => {
  const proc = Bun.spawnSync(cmd, { cwd: app, stderr: "pipe" });
  if (proc.exitCode)
    throw Error(cmd.join(" ") + "\n" + proc.stdout + proc.stderr);
};
const edit = (file: string, from: string, to: string) => {
  const path = join(app, file);
  const text = readFileSync(path, "utf8");
  if (text.split(from).length !== 2)
    throw Error(`${file} does not have one "${from}"`);
  writeFileSync(
    path,
    text.replace(from, () => to),
  );
};
let dev: ReturnType<typeof Bun.spawn> | undefined;
const browser = await chromium.launch();
try {
  for (const address of [base])
    if (await fetch(address).catch(() => null))
      throw Error("Stop whatever is running on " + address);
  // 1. Create the app.
  run("bun", join(root, "packages/cli/index.ts"), "init", "--project", app);
  useTarballs(app, pack(root, join(work, "packed")), "npm");
  run("npm", "install");
  run("npm", "run", "typecheck");
  dev = Bun.spawn(["npm", "run", "dev"], {
    cwd: app,
    stdin: "ignore",
    stdout: Bun.file(join(work, "log")),
    stderr: Bun.file(join(work, "err")),
  });
  for (let i = 0; !(await fetch(base).catch(() => null)); i++) {
    if (i > 240)
      throw Error("dev did not start\n" + readFileSync(join(work, "log")));
    await Bun.sleep(500);
  }
  const pages = [await browser.newPage(), await browser.newPage()];
  const live = async () => {
    for (const page of pages) {
      await page.goto(base);
      await page.waitForFunction(
        () => document.querySelector("output")?.textContent === "live",
      );
    }
  };
  const both = async (text: string) => {
    for (const page of pages)
      await page.getByText(text).first().waitFor({ timeout: 15000 });
    console.log("PASS both windows show:", text);
  };
  await live();
  await pages[0].getByLabel("New task").fill("First task");
  await pages[0].getByRole("button", { name: "Add" }).click();
  await both("First task");
  // Let a save commit, lose the response and retry from the actual starter UI.
  const first = pages[0];
  await first.route("**/sync/mutate", async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await first.getByLabel("New task").fill("Lost reply");
  const add = first.getByRole("button", { name: "Add", exact: true });
  await add.click();
  await first.getByRole("alert").getByText(/retry/).waitFor();
  await both("Lost reply");
  await add.click();
  await first.waitForFunction(() => document.querySelector("input")?.value === "");
  await first.reload();
  await first.getByText("Lost reply", { exact: true }).first().waitFor();
  if (await first.getByText("Lost reply", { exact: true }).count() !== 1)
    throw Error("Retry duplicated a task");
  console.log("PASS retry after a lost reply saved one task");
  // 2. Change the database directly.
  run(
    "npx",
    "wrangler",
    "d1",
    "execute",
    "DB",
    "--local",
    "--command",
    "INSERT INTO tasks(title) VALUES('Added with SQL')",
  );
  await fetch(base + "/__scheduled?cron=*+*+*+*+*");
  await both("Added with SQL");
  // 3. Add a table, in the order the guide gives.
  for (const file of ["migrations/0003_notes.sql", "sync.config.ts"])
    writeFileSync(join(app, file), block("file=" + file));
  const generated = join(app, "migrations/0004_sync.sql");
  for (let i = 0; !existsSync(generated); i++) {
    if (i > 60) throw Error("dev did not write 0004_sync.sql");
    await Bun.sleep(500);
  }
  console.log("PASS dev wrote migrations/0004_sync.sql");
  edit("worker.ts", "liveQuery, mutation }", "liveQuery, mutation, topicKey }");
  edit(
    "worker.ts",
    "  },\n  mutations: {",
    "    ,\n" + block("query") + "  },\n  mutations: {",
  );
  edit(
    "worker.ts",
    "    })\n  }\n});",
    "    }),\n" + block("mutation") + "  }\n});",
  );
  writeFileSync(
    join(app, "browser.ts"),
    readFileSync(join(app, "browser.ts"), "utf8") + "\n" + block("browser"),
  );
  run("npm", "run", "typecheck");
  // The running server reloads on its own.
  for (let i = 0; ; i++) {
    const res = await fetch(base + "/sync/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "notes", args: { task: 1 } }),
    }).catch(() => null);
    if (res?.ok) break;
    if (i > 60)
      throw Error("The new query never answered " + (await res?.text()));
    await Bun.sleep(500);
  }
  // Wrangler can still serve the previous bundle while reloading the rebuilt files.
  for (let i = 0; ; i++) {
    const script = await fetch(base + "/browser.js").catch(() => null);
    if (script?.ok && (await script.text()).includes("addNote")) break;
    if (i > 60) throw Error("dev did not serve the rebuilt page");
    await Bun.sleep(500);
  }
  await live();
  await pages[0].locator("#note").click();
  await both("Note at");
  run("npm", "run", "check");
  // 5. Not deployed here, but it must be ready to.
  run("npx", "wrangler", "deploy", "--dry-run");
  // Away from this computer everyone is a guest, who can read but not save.
  const worker = readFileSync(join(app, "worker.ts"), "utf8");
  if (!worker.includes('"localhost", "127.0.0.1"'))
    throw Error("The scaffold must not trust other addresses");
  console.log("The guide works as written");
} catch (error) {
  for (const file of ["err", "log"])
    if (existsSync(join(work, file)))
      console.error(readFileSync(join(work, file), "utf8").slice(-1500));
  throw error;
} finally {
  await browser.close();
  // Through npm or bun the signal can stop at the script runner, so end the whole tree.
  if (dev) {
    for (const pid of String(Bun.spawnSync(["pgrep", "-f", app]).stdout).split(
      "\n",
    ))
      if (pid && Number(pid) !== process.pid)
        try {
          process.kill(Number(pid));
        } catch {}
    dev.kill();
    await dev.exited;
  }
  rmSync(work, { recursive: true, force: true });
}
process.exit();
