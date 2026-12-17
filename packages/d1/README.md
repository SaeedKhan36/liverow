# @liverow/d1

LiveRow change tracking and storage for Cloudflare D1.

[LiveRow](https://github.com/SaeedKhan36/liverow) keeps every permitted screen in sync with your database. It runs in your own Cloudflare account on Workers and Durable Objects, with D1 or PostgreSQL 13+ through Hyperdrive.

> An independent security review is still pending. Use sample data while evaluating LiveRow and review the [production plan](https://github.com/SaeedKhan36/liverow/blob/main/docs/roadmap.md) before handling sensitive data.

## Use

```ts
// sync.config.ts
import { defineSync } from "@liverow/d1";
export default defineSync({
  tasks: { key: "id", topics: ["tasks", "task:{id}"] },
});
```

`liverow generate` turns this into SQLite triggers that record which topics each insert, update and delete touches, including changes made with plain SQL outside your app. D1 is the default store, so the server needs no extra setup.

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
