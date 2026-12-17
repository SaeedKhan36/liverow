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
