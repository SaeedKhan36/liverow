import { test, expect, type Page } from "@playwright/test";
async function login(page: Page) {
  await page.getByLabel("Password").fill("integration-only");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByLabel("Password")).toBeEmpty();
}
async function controllableSockets(page: Page) {
  await page.addInitScript(() => {
    const opened: WebSocket[] = [];
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        opened.push(this);
      }
    };
    Object.assign(window, {
      disconnectAll: () => opened.forEach((ws) => ws.close()),
    });
  });
}
async function disconnect(page: Page) {
  await page.context().setOffline(true);
  await page.evaluate(() => (window as any).disconnectAll());
}
test("stock converges live, after disconnect, and through HTTP fallback", async ({
  browser,
}) => {
  const url = "http://127.0.0.1:8891";
  const viewer = await browser.newContext(),
    page = await viewer.newPage(),
    editor = await browser.newPage();
  await controllableSockets(page);
  await Promise.all([page.goto(url), editor.goto(url)]);
  await login(editor);
  await expect(page.locator("#stock-status")).toHaveText("live");
  const set = async (n: number) => {
    await editor.locator("#quantity").fill(String(n));
    await editor.getByText("Save stock").click();
    await expect(editor.locator("#stock")).toContainText(n + " in stock");
  };
  await set(13);
  await expect(page.locator("#stock")).toContainText("13 in stock");
  await disconnect(page);
  await expect(page.locator("#stock-status")).toHaveText("reconnecting");
  await set(14);
  await viewer.setOffline(false);
  await expect(page.locator("#stock")).toContainText("14 in stock", {
    timeout: 25000,
  });
  const fallback = await browser.newPage();
  await fallback.addInitScript(() => {
    window.WebSocket = class {
      constructor() {
        throw Error("offline transport");
      }
    } as any;
  });
  await fallback.goto(url);
  await expect(fallback.locator("#stock")).toContainText("14 in stock", {
    timeout: 20000,
  });
  await set(15);
  await expect(fallback.locator("#stock")).toContainText("15 in stock", {
    timeout: 20000,
  });
  await viewer.close();
  await editor.close();
  await fallback.close();
});
test("course publishes R2 upload, hides drafts, and retries one mutation ten times", async ({
  browser,
}) => {
  const url = "http://127.0.0.1:8890",
    guest = await browser.newPage(),
    editor = await browser.newPage();
  await Promise.all([guest.goto(url), editor.goto(url)]);
  await login(editor);
  const body = {
    name: "draft",
    args: { courseId: "intro", title: "Hidden draft" },
    mutationId: "replayed",
  };
  const attempts = await Promise.all(
    Array.from({ length: 10 }, () =>
      editor.request.post(url + "/sync/mutate", { data: body }),
    ),
  );
  expect(attempts.map((r) => r.status())).toEqual(Array(10).fill(200));
  const drafts = await Promise.all(attempts.map((r) => r.json()));
  expect(new Set(drafts.map((d) => d.id)).size).toBe(1);
  await expect(editor.locator("#lectures li")).toHaveCount(1);
  await expect(guest.locator("#lectures li")).toHaveCount(0);
  expect(
    (
      await guest.request.post(url + "/sync/mutate", {
        data: { ...body, mutationId: "unauthorized" },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await editor.request.post(url + "/sync/mutate", {
        data: {
          name: "publish",
          args: { id: drafts[0].id },
          mutationId: "unready",
        },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await editor.request.post(url + "/sync/mutate", {
        data: { ...body, args: {}, mutationId: "invalid" },
      })
    ).status(),
  ).toBe(400);
  await editor.locator("#title").fill("Published lecture");
  await editor.locator("#file").setInputFiles({
    name: "lesson.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from("sample bytes"),
  });
  await editor.getByText("Upload and publish").click();
  await expect(guest.locator("#lectures li")).toHaveText(/Published lecture/);
  await expect(guest.locator("#lectures li")).toHaveCount(1);
  await guest.close();
  await editor.close();
});

test("idle private subscriptions expire and guests never receive restricted fields", async ({
  browser,
}) => {
  const url = "http://127.0.0.1:8890",
    editor = await browser.newPage(),
    student = await browser.newPage();
  await editor.goto(url);
  await login(editor);
  const mutate = (name: string, args: unknown) =>
    editor.request.post(url + "/sync/mutate", {
      data: { name, args, mutationId: crypto.randomUUID() },
    });
  expect(
    (
      await mutate("draft", { courseId: "private", title: "Staff fields" })
    ).ok(),
  ).toBeTruthy();
  expect(
    (
      await mutate("enroll", {
        courseId: "private",
        expires: Date.now() + 8000,
      })
    ).ok(),
  ).toBeTruthy();
  await student.goto(url + "/?course=private");
  await expect(student.locator("#lectures-status")).toHaveText("denied");
  await student.getByLabel("Password").fill("integration-student");
  await student.getByRole("button", { name: "Sign in" }).click();
  await expect(student.locator("#lectures-status")).toHaveText("live");
  await expect(student.locator("#lectures li")).toHaveCount(0);
  await expect(student.locator("#lectures-status")).toHaveText("denied", {
    timeout: 16000,
  });
  await editor.close();
  await student.close();
});
