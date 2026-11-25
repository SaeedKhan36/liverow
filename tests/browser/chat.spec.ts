import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const base = "http://127.0.0.1:8892";
const tokens = () =>
  JSON.parse(readFileSync("test-results/state/chat-tokens", "utf8"));
const sql = (command: string) =>
  execFileSync(
    "wrangler",
    [
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      readFileSync("test-results/state/chat", "utf8"),
      "--command",
      command,
    ],
    { cwd: "examples/chat", stdio: "pipe" },
  );
const sweep = () => fetch(base + "/__scheduled?cron=*+*+*+*+*");
async function join(page: Page, user: string) {
  await page.goto(base + "/#" + tokens()[user]);
  return page;
}
const texts = (page: Page) => page.locator("#messages li").allTextContents();
async function people(browser: any, ...names: string[]) {
  return Promise.all(
    names.map(async (name) =>
      join(await (await browser.newContext()).newPage(), name),
    ),
  ) as Promise<Page[]>;
}
async function say(page: Page, text: string) {
  await page.locator("#draft").fill(text);
  await page.locator("#draft").press("Enter");
}
test("a message shows at once, reaches the other member once, and strangers see nothing", async ({
  browser,
}) => {
  const [ana, ben, eve, expired] = await people(
    browser,
    "ana",
    "ben",
    "eve",
    "expired",
  );
  await expect(ana.locator("#status")).toHaveText("live");
  await expect(ben.locator("#status")).toHaveText("live");
  for (const page of [eve, expired])
    await expect(page.locator("#status")).toHaveText("denied");
  // Hold the reply, so only the instant copy can be on screen.
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await ana.route("**/sync/mutate", async (route) => {
    await held;
    await route.continue();
  });
  await say(ana, "Hello team");
  await expect(ana.locator("#messages li")).toHaveText(["ana Hello team"]);
  expect(await texts(ben)).toEqual([]);
  release();
  await expect(ben.locator("#messages li")).toHaveText(["ana Hello team"]);
  await ana.unroute("**/sync/mutate");
  await say(ben, "Hi Ana");
  for (const page of [ana, ben])
    await expect(page.locator("#messages li")).toHaveText([
      "ben Hi Ana",
      "ana Hello team",
    ]);
  for (const page of [eve, expired])
    expect(await page.locator("body").textContent()).not.toContain("Hello");
});
test("a lost reply is retried without a second message", async ({
  browser,
}) => {
  const [ana, ben] = await people(browser, "ana", "ben");
  await expect(ben.locator("#status")).toHaveText("live");
  let lost = 0;
  await ana.route("**/sync/mutate", async (route) => {
    if (lost++) return route.continue();
    // The save happens, but its reply never arrives.
    await route.fetch();
    await route.abort();
  });
  await say(ana, "Only once");
  await expect(ben.locator("li", { hasText: "Only once" })).toHaveCount(1);
  await expect.poll(() => lost).toBe(2);
  await ana.waitForTimeout(1500);
  for (const page of [ana, ben])
    await expect(page.locator("li", { hasText: "Only once" })).toHaveCount(1);
});
test("a removed member's message is undone and the channel closes", async ({
  browser,
}) => {
  const [ana, ben] = await people(browser, "ana", "ben");
  await expect(ben.locator("#status")).toHaveText("live");
  // Removed behind the engine's back, so ben's page does not know yet.
  sql("DELETE FROM members WHERE user='ben'");
  await say(ben, "Am I still here?");
  await expect(ben.locator("#notice")).toHaveText("Not sent: Am I still here?");
  await expect(ben.locator("li", { hasText: "still here" })).toHaveCount(0);
  await sweep();
  await expect(ben.locator("#status")).toHaveText("denied");
  await expect(ben.locator("#messages li")).toHaveCount(0);
  expect((await texts(ana)).join()).not.toContain("still here");
  sql("INSERT INTO members VALUES('general','ben')");
});
test("older pages load, stay live, and never repeat or skip a message", async ({
  browser,
}) => {
  sql(
    "DELETE FROM messages; " +
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<50) INSERT INTO messages(id,channel,author,text) SELECT 1000+i,'general','ana','m' || i FROM n",
  );
  const [ana] = await people(browser, "ana");
  const expected = Array.from({ length: 50 }, (_, i) => "ana m" + (50 - i));
  await expect(ana.locator("#messages li")).toHaveText(expected.slice(0, 20));
  await ana.locator("#more").click();
  await expect(ana.locator("#messages li")).toHaveText(expected.slice(0, 40));
  await ana.locator("#more").click();
  await expect(ana.locator("#messages li")).toHaveText(expected);
  await expect(ana.locator("#more")).toHaveCount(0);
  // Edits on the oldest page, and a new message that pushes every page along.
  sql(
    "UPDATE messages SET text='edited' WHERE id=1003; DELETE FROM messages WHERE id=1030",
  );
  await sweep();
  const after = expected
    .filter((t) => t !== "ana m30")
    .map((t) => (t === "ana m3" ? "ana edited" : t));
  await expect(ana.locator("#messages li")).toHaveText(after);
  await say(ana, "newest");
  await expect(ana.locator("#messages li")).toHaveText([
    "ana newest",
    ...after,
  ]);
});
