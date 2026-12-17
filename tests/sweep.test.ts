import { expect, test, vi } from "vitest";
import { engine, type App, type Env } from "../packages/server";
import type { Store } from "../packages/core";
vi.mock("../packages/server/room", () => ({ makeRoom: vi.fn() }));

test.each([2, 33])("sweepTopics=%i caps each run and progresses past stuck topics", async (limit) => {
  const changes = Array.from({ length: limit + 3 }, (_, i) => ({
    topic: String(i).padStart(2, "0"), version: 1,
  }));
  const store = {
    // Simulate a backlog that stays pending even after notification.
    pending: async (after: string | null) =>
      changes.filter(({ topic }) => !after || topic > after).slice(0, 32),
    cleanup: async () => {},
  } as Store;
  let cursor: string | null = null;
  const sent: string[] = [];
  const env = {
    ROOMS: {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        async fetch(url: string, init?: { body: string }) {
          if (url.endsWith("/backlog")) {
            if (init) cursor = JSON.parse(init.body).topic;
            return Response.json({ topic: cursor });
          }
          sent.push(name);
          return new Response(null, { status: 204 });
        },
      }),
    },
  } as unknown as Env;
  const worker = engine({
    store: () => store, queries: {}, sweepTopics: limit,
  } as App);
  for (let run = 0; run < Math.ceil(changes.length / limit); run++) {
    await worker.scheduled({} as ScheduledController, env);
    expect(sent).toEqual(changes.slice(0, (run + 1) * limit).map((c) => c.topic));
  }
});

test.each([0, -1, 1.5, Infinity, NaN])("rejects invalid sweepTopics %s", (sweepTopics) => {
  expect(() => engine({ queries: {}, sweepTopics } as App)).toThrow(/sweepTopics/);
});

test("one failed room fails the check after other notifications, cursor and cleanup", async () => {
  let cursor: string | null = null;
  const sent: string[] = [];
  const cleanup = vi.fn(async () => {});
  const onFailure = vi.fn();
  const store = {
    pending: async (after: string | null) => ["a", "b", "c"]
      .filter((topic) => !after || topic > after)
      .map((topic) => ({ topic, version: 1 })),
    cleanup,
  } as unknown as Store;
  const env = {
    ROOMS: {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        async fetch(url: string, init?: { body: string }) {
          if (url.endsWith("/backlog")) {
            if (init) cursor = JSON.parse(init.body).topic;
            return Response.json({ topic: cursor });
          }
          sent.push(name);
          return new Response(null, { status: name === "a" ? 503 : 204 });
        },
      }),
    },
  } as unknown as Env;
  const worker = engine({ store: () => store, queries: {}, sweepTopics: 2, onFailure } as App);
  const run = () => worker.scheduled({} as ScheduledController, env);
  await expect(run()).rejects.toThrow(/room notification/i);
  expect(sent).toEqual(["a", "b"]);
  expect(cursor).toBe("b");
  expect(cleanup).toHaveBeenCalledOnce();
  expect(onFailure).toHaveBeenCalledOnce();
  expect(onFailure.mock.calls[0][0]).toMatchObject({ event: "sync.sweep_failed", topic: "a" });
  await run();
  expect(sent).toEqual(["a", "b", "c"]);
  expect(cursor).toBeNull();
});

test("a silent room cannot hold the recovery cursor indefinitely", async () => {
  vi.useFakeTimers();
  try {
    const cleanup = vi.fn(async () => {});
    const store = {
      pending: async (after: string | null) => after ? [] : [{ topic: "slow", version: 1 }],
      cleanup,
    } as unknown as Store;
    let signal: AbortSignal | undefined;
    const env = {
      ROOMS: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch(_: string, init: RequestInit) {
            signal = init.signal ?? undefined;
            return new Promise(() => {});
          },
        }),
      },
    } as unknown as Env;
    const worker = engine({ store: () => store, queries: {} } as App);
    const failed = vi.fn();
    void worker.scheduled({} as ScheduledController, env).catch(failed);
    await vi.advanceTimersByTimeAsync(30000);
    expect(failed).toHaveBeenCalledOnce();
    expect(signal?.aborted).toBe(true);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
