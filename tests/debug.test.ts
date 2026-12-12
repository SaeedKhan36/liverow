import { expect, test, vi } from "vitest";
import { debugPage, type App, type Env } from "../packages/server";
import type { Store } from "../packages/core";
vi.mock("../packages/server/room", () => ({ makeRoom: vi.fn() }));

function fixture(allowed = true) {
  const store = {
    pending: vi.fn(async () => [{ topic: '<script>alert("x")</script>', version: 2 }]),
    clock: vi.fn(async () => ({ version: 2, acked: 1, epoch: "test" })),
  };
  const app = { store: () => store as unknown as Store } as App;
  const fetch = vi.fn(async () => Response.json({ viewers: 3, parts: [] }));
  const env = { ROOMS: { idFromName: (name: string) => name, get: () => ({ fetch }) } } as unknown as Env;
  return { page: debugPage(app, async () => allowed), env, store, fetch };
}

test("diagnostics denies unauthorized requests before reading database or rooms", async () => {
  const { page, env, store, fetch } = fixture(false);
  const response = await page(new Request("https://app/debug?topic=private"), env);
  expect(response.status).toBe(403);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(store.pending).not.toHaveBeenCalled();
  expect(store.clock).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test("diagnostics escapes topic names and counts viewers across remembered rooms", async () => {
  const { page, env, fetch } = fixture();
  fetch.mockResolvedValueOnce(Response.json({ viewers: 2, parts: [1, 2] }));
  const response = await page(new Request('https://app/debug?topic=%3Cscript%3E'), env);
  const html = await response.text();
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("<dd>8</dd>");
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
});

test("diagnostics refuses writes and malformed topics without touching storage", async () => {
  const { page, env, store } = fixture();
  expect((await page(new Request("https://app/debug", { method: "POST" }), env)).status).toBe(405);
  expect((await page(new Request("https://app/debug?topic=%00"), env)).status).toBe(400);
  expect(store.pending).not.toHaveBeenCalled();
});
