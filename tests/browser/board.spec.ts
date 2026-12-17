import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const url = "http://127.0.0.1:8893";
const column = (page: Page, status: string) => page.locator(`[data-col="${status}"] [data-list]`);
const card = (page: Page, title: string) => page.locator("[data-card]", { hasText: title });

async function open(page: Page, who: string) {
  await page.goto(url + "/?as=" + who);
  await expect(page.locator(".pill.live")).toBeVisible();
  await expect(page.locator("[data-card]").first()).toBeVisible();
}

test("two people see each other's board changes live", async ({ browser }) => {
  const ava = await browser.newPage();
  const ben = await browser.newPage();
  await open(ava, "ava");
  await ava.getByRole("button", { name: "Reset" }).click();
  await expect(column(ava, "review").locator("[data-card]")).toHaveCount(1);
  await open(ben, "ben");

  // Drag in one tab, see it land in the other.
  const from = (await card(ava, "Security review fixes").boundingBox())!;
  const to = (await column(ava, "done").boundingBox())!;
  await ava.mouse.move(from.x + 30, from.y + 15);
  await ava.mouse.down();
  await ava.mouse.move(from.x + 60, from.y + 30, { steps: 4 });
  await ava.mouse.move(to.x + 30, to.y + 5, { steps: 10 });
  await ava.mouse.up();
  await expect(column(ben, "done")).toContainText("Security review fixes");
  await expect(ben.locator(".toast")).toContainText("Ava moved Security review fixes");

  // Add in the second tab, then move it with the keyboard in the first.
  await ben.getByRole("button", { name: "Add a task to Backlog" }).click();
  await ben.getByLabel("New task").fill("Post the demo");
  await ben.getByLabel("New task").press("Enter");
  await expect(column(ava, "backlog")).toContainText("Post the demo");
  await expect(card(ben, "Post the demo")).toHaveCount(1);
  await card(ava, "Post the demo").focus();
  await ava.keyboard.press("ArrowRight");
  await expect(column(ben, "doing")).toContainText("Post the demo");
  await expect(card(ava, "Post the demo")).toBeFocused();

  await card(ben, "Post the demo").hover();
  await ben.getByRole("button", { name: "Remove Post the demo" }).click();
  await expect(card(ava, "Post the demo")).toHaveCount(0);
  await expect(ava.locator(".feed")).toContainText("Ben removed Post the demo");
});

test("the split demo resets and picks up a direct SQL edit in both views", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url + "/?split");
  const tabs = ["ava", "ben"].map((id) => page.frameLocator(`iframe[src*="as=${id}"]`));
  for (const tab of tabs) await expect(tab.locator(".pill.live")).toBeVisible();
  await tabs[0].getByRole("button", { name: "Reset" }).click();
  for (const tab of tabs)
    await expect(tab.locator('[data-col="review"] [data-card="6"]')).toBeInViewport();
  execFileSync("wrangler", [
    "d1", "execute", "DB", "--local", "--persist-to",
    readFileSync("test-results/state/board", "utf8"), "--command",
    "UPDATE tasks SET status='done', updated_by='sql' WHERE id=6",
  ], { cwd: "examples/board", stdio: "pipe" });
  expect((await fetch(url + "/__scheduled?cron=*+*+*+*+*")).ok).toBe(true);
  for (const tab of tabs) {
    await expect(tab.locator('[data-col="done"] [data-card="6"]')).toBeVisible();
    await expect(tab.locator(".toast").filter({ hasText: "Direct SQL edit" })).toBeVisible();
  }
});

test("a visitor without a demo name can watch but not change the board", async ({ page }) => {
  await page.goto(url);
  const status = await page.evaluate(async () => {
    const r = await fetch("/sync/mutate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "reset", args: {}, mutationId: crypto.randomUUID() }),
    });
    return r.status;
  });
  expect(status).toBeGreaterThanOrEqual(400);
  const read = await page.evaluate(async () => {
    const r = await fetch("/sync/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "tasks", args: {} }),
    });
    return r.status;
  });
  expect(read).toBe(200);
});
