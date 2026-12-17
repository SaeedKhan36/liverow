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

test("minute sweep repairs a direct write without a notification and handles a restored epoch", async ({
  page,
}) => {
  const url = "http://127.0.0.1:8891";
  await page.goto(url);
  await expect(page.locator("#stock-status")).toHaveText("live");
  const { execFileSync } = await import("node:child_process");
  const { readFileSync } = await import("node:fs");
  const state = readFileSync("test-results/state/shop", "utf8");
  const sql = (statement: string) =>
    execFileSync(
      "wrangler",
      [
        "d1",
        "execute",
        "DB",
        "--local",
        "--persist-to",
        state,
        "--command",
        statement,
      ],
      { cwd: "examples/shop", stdio: "pipe" },
    );
  sql("INSERT INTO products VALUES(77,44)");
  const sweep = () =>
    page.request.get(
      url + "/__scheduled?cron=" + encodeURIComponent("* * * * *"),
    );
  expect((await sweep()).ok()).toBeTruthy();
  await expect(page.locator("#stock")).toContainText("77 · 44 in stock");
  sql(
    "UPDATE products SET stock=45 WHERE id=77; UPDATE _sync_meta SET epoch='restored'; UPDATE _sync_topic SET acked=0,version=1",
  );
  expect((await sweep()).ok()).toBeTruthy();
  await expect(page.locator("#stock")).toContainText("77 · 45 in stock");
  // A restore point from before product 77 and the inventory topic existed.
  // Resetting clocks alone leaves the viewer showing the removed product.
  const { requeueSql } = await import("../../packages/cli/operate");
  sql(
    "DELETE FROM products WHERE id=77; DELETE FROM _sync_log WHERE topic='inventory'; DELETE FROM _sync_topic WHERE topic='inventory'",
  );
  sql(requeueSql([])[0]);
  expect((await sweep()).ok()).toBeTruthy();
  await page.waitForTimeout(1500);
  await expect(page.locator("#stock")).toContainText("77 · 45 in stock");
  for (const statement of requeueSql(["inventory"])) sql(statement);
  expect((await sweep()).ok()).toBeTruthy();
  await expect(page.locator("#stock")).not.toContainText("77 ·");
});

test("50 sockets converge after 20 rapid commits and another topic stays quiet", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:8891");
  await login(page);
  const result = await page.evaluate(async () => {
    const post = async (path: string, body: unknown) => {
      const res = await fetch("/sync/" + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw Error("HTTP " + res.status);
      return res.json();
    };
    const views = new Array<number>(50).fill(-1),
      sockets: WebSocket[] = [];
    let orderMessages = 0;
    const open = async (i: number) => {
      const name = i === 50 ? "order" : "inventory",
        args = i === 50 ? { id: 1 } : {};
      const { ticket } = await post("ticket", { name, args });
      const ws = new WebSocket(
        "ws://" + location.host + "/sync/socket",
        ticket,
      );
      sockets.push(ws);
      await new Promise<void>((resolve, reject) => {
        ws.onerror = () => reject(Error("socket failed"));
        ws.onopen = () =>
          ws.send(
            JSON.stringify({
              type: "subscribe",
              v: 1,
              subId: "s",
              query: name,
              args,
            }),
          );
        ws.onmessage = (ev) => {
          const m = JSON.parse(ev.data);
          if (m.type === "result") {
            if (i === 50) orderMessages++;
            else
              views[i] = m.data.find((row: any) => row.id === 99)?.stock ?? 0;
            resolve();
          } else if (m.type === "error" || m.type === "denied")
            reject(Error(m.type));
        };
      });
    };
    try {
      for (let i = 0; i < 51; i += 5)
        await Promise.all(
          Array.from({ length: Math.min(5, 51 - i) }, (_, j) => open(i + j)),
        );
      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          post("mutate", {
            name: "stock",
            args: { id: 99, stock: i + 1 },
            mutationId: crypto.randomUUID(),
          }),
        ),
      );
      const snapshot = await post("read", { name: "inventory", args: {} }),
        target = snapshot.data.find((row: any) => row.id === 99).stock;
      const deadline = Date.now() + 10000;
      while (!views.every((v) => v === target) && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 30));
      return {
        matched: views.filter((v) => v === target).length,
        orderMessages,
      };
    } finally {
      sockets.forEach((ws) => ws.close());
    }
  });
  expect(result).toEqual({ matched: 50, orderMessages: 1 });
});

test("subscription survives idle hibernation and notification after wake", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:8891");
  await expect(page.locator("#stock-status")).toHaveText("live");
  // Leave the object idle beyond the local runtime hibernation window.
  await new Promise((resolve) => setTimeout(resolve, 13000));
  const editor = await page.context().browser()!.newPage();
  await editor.goto("http://127.0.0.1:8891");
  await login(editor);
  await editor.locator("#product").fill("88");
  await editor.locator("#quantity").fill("27");
  await editor.getByText("Save stock").click();
  await expect(page.locator("#stock")).toContainText("88 · 27 in stock");
  await editor.close();
});

test("course viewer catches up after offline publishing and a missing notification", async ({
  browser,
}) => {
  const url = "http://127.0.0.1:8890",
    viewer = await browser.newPage(),
    editor = await browser.newPage();
  await controllableSockets(viewer);
  await Promise.all([viewer.goto(url), editor.goto(url)]);
  await login(editor);
  await expect(viewer.locator("#lectures-status")).toHaveText("live");
  await disconnect(viewer);
  await expect(viewer.locator("#lectures-status")).toHaveText("reconnecting");
  await editor.locator("#title").fill("Offline lecture");
  await editor.locator("#file").setInputFiles({
    name: "offline.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from("stored offline lesson"),
  });
  await editor.getByText("Upload and publish").click();
  await expect(editor.locator("#message")).toHaveText("Saved");
  await viewer.context().setOffline(false);
  await expect(viewer.locator("#lectures")).toContainText("Offline lecture");
  const { execFileSync } = await import("node:child_process"),
    { readFileSync } = await import("node:fs");
  execFileSync(
    "wrangler",
    [
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      readFileSync("test-results/state/courses", "utf8"),
      "--command",
      "UPDATE lectures SET title='Recovered lecture' WHERE title='Offline lecture'",
    ],
    { cwd: "examples/courses", stdio: "pipe" },
  );
  await viewer.request.get(
    url + "/__scheduled?cron=" + encodeURIComponent("* * * * *"),
  );
  await expect(viewer.locator("#lectures")).toContainText("Recovered lecture");
  await viewer.close();
  await editor.close();
});
