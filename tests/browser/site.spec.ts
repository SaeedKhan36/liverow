import { test, expect } from "@playwright/test";
const url = "http://127.0.0.1:8894";

test("the launch video loads on demand and pauses when dismissed", async ({ browser }) => {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390 });
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith(".mp4")) requests.push(request.url());
    });
    await page.goto(url);
    const watch = page.getByRole("link", { name: "Watch demo 1:26" });
    const dialog = page.getByRole("dialog", { name: "LiveRow in 86 seconds" });
    const video = page.locator("#film video");
    await expect(watch).toBeVisible();
    await expect(page.locator("#init")).toHaveText("npx @liverow/cli init");
    await expect(page.locator("#start-cmds")).toContainText("npx @liverow/cli init");
    await expect(page.locator("body")).not.toContainText(/\balpha\b/i);
    await expect(page.locator('meta[name="description"]')).not.toHaveAttribute("content", /alpha/i);
    expect(requests).toEqual([]);
    await watch.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(video).toBeInViewport({ ratio: 1 });
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(0);
    await expect(video).toHaveJSProperty("duration", 86);
    await expect(video).toHaveJSProperty("videoWidth", 1920);
    expect(requests).toContain(url + "/launch.mp4");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(video).toHaveJSProperty("paused", true);
    await expect(watch).toBeFocused();
    await watch.click();
    await dialog.getByRole("button", { name: "Close video" }).click();
    await expect(dialog).toBeHidden();
    await expect(video).toHaveJSProperty("paused", true);
    await page.close();
  }
});

test("the home page board syncs between both views, a phone link and a direct SQL edit", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(url);
  const [ava, ben] = ["ava", "ben"].map((p) => page.frameLocator("#" + p + "-frame"));
  for (const f of [ava, ben]) await expect(f.locator(".pill.live")).toBeVisible({ timeout: 20000 });
  await expect(ava.locator('[data-col="done"]')).toContainText("npx @liverow/cli init");
  await ava.getByRole("button", { name: "Reset" }).click();
  await expect(ben.locator('[data-col="done"]')).toContainText("npx @liverow/cli init");
  await expect(ben.locator('[data-col="backlog"]')).toContainText("Drag me to Done");

  const frame = page.frame({ url: /as=ava/ })!;
  const from = (await frame.locator("[data-card]", { hasText: "Drag me to Done" }).boundingBox())!;
  const to = (await frame.locator('[data-col="done"] [data-list]').boundingBox())!;
  await page.mouse.move(from.x + 30, from.y + 15);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 30, { steps: 4 });
  await page.mouse.move(to.x + 30, to.y + 5, { steps: 12 });
  await page.mouse.up();
  await expect(ben.locator('[data-col="done"]')).toContainText("Drag me to Done");

  // The phone opens Ben's view from the link in the QR code.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.goto(url + (await page.locator("#open-ben").getAttribute("href"))!.replace(/^https?:\/\/[^/]+/, ""));
  await expect(phone.locator(".pill.live")).toBeVisible({ timeout: 20000 });
  await expect(phone.locator('[data-col="done"]')).toContainText("Drag me to Done");

  // Edited outside the app, so only the minute check can deliver it.
  await page.getByRole("button", { name: "Edit a row with SQL" }).click();
  await expect(page.locator("#demo-status")).toContainText("moved to Done in D1");
  expect((await fetch(url + "/__scheduled?cron=*+*+*+*+*")).ok).toBe(true);
  for (const f of [ava, ben]) await expect(f.locator(".toast").filter({ hasText: "Direct SQL edit" })).toBeVisible();
  await expect(phone.locator(".toast").filter({ hasText: "Direct SQL edit" })).toBeVisible();

  // A new board starts from the sample cards and leaves the old one alone.
  await page.getByRole("button", { name: "New board" }).click();
  await expect(ava.locator('[data-col="backlog"]')).toContainText("Drag me to Done");
  await expect(phone.locator('[data-col="done"]')).toContainText("Drag me to Done");
  expect(errors).toEqual([]);
});

test("boards reject malformed IDs and the API limits each address", async ({ request }) => {
  const post = (path: string, data: unknown, headers = {}) => request.post(url + path, { data, headers });
  expect((await post("/api/board", { board: "short" })).status()).toBe(400);
  expect((await post("/api/board", { board: "A".repeat(22) }, { Origin: "https://elsewhere.example" })).status()).toBe(400);
  const read = await post("/sync/read", { name: "tasks", args: { board: "../other" } }, { "X-Demo-User": "ava" });
  expect(read.status()).toBe(400);
  const statuses: number[] = [];
  for (let i = 0; i < 24; i++) statuses.push((await post("/api/sql", { board: "B".repeat(22) })).status());
  expect(statuses).toContain(429);
});

test("scrolling through how it works drives the diagram, on desktop and phones", async ({ browser }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport });
    await page.goto(url);
    await expect(page.locator("html")).toHaveAttribute("data-tone", "light");
    for (const n of ["1", "2", "3", "4"]) {
      await page.evaluate((n) => {
        const step = document.querySelector<HTMLElement>(`.step[data-step="${n}"]`)!;
        scrollTo(0, step.getBoundingClientRect().top + scrollY - innerHeight * 0.55);
      }, n);
      await expect(page.locator("#diagram")).toHaveAttribute("data-step", n);
      await expect(page.locator(`.step[data-step="${n}"]`)).toHaveClass(/on/);
      // The page turns dark while the story is on screen.
      await expect(page.locator("html")).toHaveAttribute("data-tone", "dark");
    }
    expect(await page.evaluate(() => scrollX)).toBe(0);
    await page.close();
  }
});
