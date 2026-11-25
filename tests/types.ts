// Checked by the compiler, never run. Each error below must stay an error.
import { createClient } from "../packages/client";
import { createLiveQueryHook } from "../packages/react";
import { defineApp, liveQuery, mutation, type Api } from "../packages/server";
const app = defineApp({
  rules: { tasks: { topics: ["team:{team}"] } },
  authenticate: async () => ({ id: "guest", expires: 1 }),
  queries: {
    tasks: liveQuery({
      args: { parse: (v) => v as { team: string } },
      row: {} as { id: number; title: string },
      revision: "1",
      topic: ({ team }) => "team:" + team,
      template: "team:{team}",
      reads: ["tasks"],
      access: () => ["SELECT 1"],
      audiences: { all: () => ["SELECT id,title FROM tasks"] },
    }),
  },
  mutations: {
    add: mutation({
      args: { parse: (v) => v as { title: string } },
      build: () => ({ guards: [], writes: [], result: { id: 1 } }),
    }),
  },
});
const client = createClient<Api<typeof app>>();
const useLiveQuery = createLiveQueryHook(client);
export async function typed() {
  const title: string | undefined = client.get("tasks", { team: "A" }).data?.[0]
    .title;
  const id: number = (await client.mutate("add", { title: "x" })).id;
  const rows: { id: number }[] | undefined = useLiveQuery("tasks", {
    team: "A",
  }).data;
  // @ts-expect-error unknown query
  client.get("task", { team: "A" });
  // @ts-expect-error wrong arguments
  client.watch("tasks", { team: 1 }, () => {});
  // @ts-expect-error unknown mutation
  void client.mutate("ad", { title: "x" });
  // @ts-expect-error missing argument
  void client.mutate("add", {});
  // @ts-expect-error unknown column
  client.get("tasks", { team: "A" }).data?.[0].name;
  // @ts-expect-error unknown query in React
  useLiveQuery("nope", {});
  await client.mutate(
    "add",
    { title: "x" },
    {
      optimistic: (show) => {
        show("tasks", { team: "A" }, (rows) => [
          ...rows,
          { id: 0, title: "x" },
        ]);
        // @ts-expect-error wrong row
        show("tasks", { team: "A" }, (rows) => [...rows, { id: "0" }]);
        // @ts-expect-error unknown query
        show("nope", {}, (rows) => rows);
      },
    },
  );
  // Without a type the client stays open.
  createClient().watch("anything", { x: 1 }, () => {});
  return [title, id, rows];
}
