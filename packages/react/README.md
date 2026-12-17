# @liverow/react

React hooks for LiveRow live queries and live pages.

[LiveRow](https://github.com/SaeedKhan36/liverow) keeps every permitted screen in sync with your database. It runs in your own Cloudflare account on Workers and Durable Objects, with D1 or PostgreSQL 13+ through Hyperdrive.

> An independent security review is still pending. Use sample data while evaluating LiveRow and review the [production plan](https://github.com/SaeedKhan36/liverow/blob/main/docs/roadmap.md) before handling sensitive data.

## Use

```tsx
import { createClient } from "@liverow/client";
import { createLiveQueryHook } from "@liverow/react";

import type { BoardApi } from "./worker";

const useLiveQuery = createLiveQueryHook(createClient<BoardApi>());

function Tasks() {
  const { status, data } = useLiveQuery("tasks", {});
  return <ul>{(data ?? []).map((t) => <li key={t.id}>{t.title}</li>)}</ul>;
}
```

`createLivePagesHook` keeps every loaded page of a long list live.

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
