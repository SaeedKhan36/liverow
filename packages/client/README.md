# @liverow/client

Browser client for LiveRow live queries and saves.

[LiveRow](https://github.com/SaeedKhan36/liverow) keeps every permitted screen in sync with your database. It runs in your own Cloudflare account on Workers and Durable Objects, with D1 or PostgreSQL 13+ through Hyperdrive.

> An independent security review is still pending. Use sample data while evaluating LiveRow and review the [production plan](https://github.com/SaeedKhan36/liverow/blob/main/docs/roadmap.md) before handling sensitive data.

## Use

```ts
import { createClient } from "@liverow/client";
import type { BoardApi } from "./worker";

const client = createClient<BoardApi>();
client.watch("tasks", {}, () => console.log(client.get("tasks", {})));
await client.mutate("addTask", { title: "Hello" }, {
  optimistic: (show) => show("tasks", {}, (rows) => [{ id: -1, title: "Hello" }, ...rows]),
});
```

It shares sockets by topic, retries with jitter, falls back to HTTP reads, repeats an uncertain save with the same ID so it happens once, and undoes an instant update if the save is refused.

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
