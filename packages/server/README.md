# @liverow/server

Live queries, mutations and rooms for Cloudflare Workers.

[LiveRow](https://github.com/SaeedKhan36/liverow) keeps every permitted screen in sync with your database. It runs in your own Cloudflare account on Workers and Durable Objects, with D1 or PostgreSQL 13+ through Hyperdrive.

> An independent security review is still pending. Use sample data while evaluating LiveRow and review the [production plan](https://github.com/SaeedKhan36/liverow/blob/main/docs/roadmap.md) before handling sensitive data.

## Use

```ts
import { defineApp, engine, liveQuery, makeRoom, mutation, type Api } from "@liverow/server";
import { z } from "zod";
import rules from "./sync.config";

const app = defineApp({
  rules,
  authenticate: async (request) => ({
    id: ["localhost", "127.0.0.1"].includes(new URL(request.url).hostname) ? "local" : "guest",
    expires: Date.now() + 3_600_000,
  }),
  queries: {
    tasks: liveQuery({
      args: z.object({}).strict(),
      topic: () => "tasks",
      template: "tasks",
      reads: ["tasks"],
      revision: "1",
      row: {} as { id: number; title: string },
      access: (_, users) => ["SELECT value AS user,'all' audience FROM json_each(?)", JSON.stringify(users)],
      audiences: { all: () => ["SELECT id,title FROM tasks ORDER BY id LIMIT 200"] },
    }),
  },
  mutations: {
    addTask: mutation({
      args: z.object({ title: z.string().min(1).max(200) }),
      build: ({ title }, user) => ({
        guards: [["SELECT ? <> 'guest'", user.id]],
        writes: [["INSERT INTO tasks(title) VALUES(?)", title]],
        result: {},
      }),
    }),
  },
});
// The browser imports this type to check query names, arguments and rows.
export type BoardApi = Api<typeof app>;
export class SyncRoom extends makeRoom(app) {}
export default engine(app);
```

This D1 example uses the rules from [@liverow/d1](https://www.npmjs.com/package/@liverow/d1). Tasks are public and only local users can add them. Replace the demo login and access SQL before deploying.

Bind `DB` (or a Hyperdrive store), `ROOMS` and a `SYNC_SECRET` of at least 32 characters, and add the minute cron trigger. `liverow init` writes all of this for you. Permissions are checked in the same database read as the data, before every update. Also exports `jwtLogin` for standard login tokens.

## Start a new app

```sh
mkdir board && cd board
npx @liverow/cli init
npm install
npm run dev
```

Open http://localhost:8787 in two windows. Then follow [Add live data to an app](https://github.com/SaeedKhan36/liverow/blob/main/docs/integration.md).

## Read more

[API](https://github.com/SaeedKhan36/liverow/blob/main/docs/api.md) · [Deploy and operate](https://github.com/SaeedKhan36/liverow/blob/main/docs/operations.md) · [Security](https://github.com/SaeedKhan36/liverow/blob/main/docs/security.md) · [Costs](https://github.com/SaeedKhan36/liverow/blob/main/docs/costs.md) · [Changelog](https://github.com/SaeedKhan36/liverow/blob/main/CHANGELOG.md)

Install every `@liverow` package at the same version. MIT licensed.
