<img src="assets/icon.svg" width="64" height="64" alt="">

# LiveRow

**Live SQL queries for Cloudflare Workers.** Move a card in one window and it moves in the other. Edit the row directly in SQL and the next recovery check picks it up.

LiveRow runs in your Cloudflare account using Durable Objects and either D1 or PostgreSQL 13+ through Hyperdrive. You keep your schema, SQL and login. Use the TypeScript client directly or with React.

**[Try it live on two devices](https://liverow-site.judiciary-gateway.workers.dev)** · [MIT license](LICENSE) · [Quickstart](docs/integration.md) · [API](docs/api.md) · [Examples](#examples) · [Contributing](CONTRIBUTING.md)

> **Public alpha.** Try it with sample data. Independent security review, hosted PostgreSQL failure testing and outside production trials are still open. See the [production plan](docs/roadmap.md) before handling sensitive data.

## Try the two-person board

You need Node.js 22.13+ and [Bun](https://bun.sh) 1.4.4. The demo runs locally without a Cloudflare account.

```sh
git clone https://github.com/SaeedKhan36/liverow.git
cd liverow
bun install --frozen-lockfile
bun run demo
```

On the first run, confirm the local D1 migrations and wait for Wrangler to print its address. Open [both views side by side](http://localhost:8787/?split). Drag a card from **Review** to **Done** in Ava’s board and watch Ben’s board. In a second terminal at the repository root, run `bun run demo:sql`. It moves a card directly in D1 and triggers the recovery check. **Reset** brings the sample cards back.

## Use it in your own app

The [npm alpha](https://www.npmjs.com/package/@liverow/cli?activeTab=versions) creates a smaller task list using Node.js and npm alone. The current checkout includes [unreleased fixes](CHANGELOG.md). To try those in a new app, follow the [checkout instructions](docs/integration.md#1-create-the-app).

```sh
mkdir board && cd board
npx @liverow/cli@alpha init
npm pkg set devDependencies.wrangler=4.172.0
npm install
npm run dev
```

Open [localhost:8787](http://localhost:8787) in two windows and add a task. The Wrangler pin updates the development tools used by the published alpha. The [guide](docs/integration.md) walks through adding a table, writing access rules and deploying.

Here’s how the browser subscribes to the starter’s query and saves a task.

```ts
import { createClient } from "@liverow/client";
import type { BoardApi } from "./worker";

const client = createClient<BoardApi>();
const stop = client.watch("tasks", {}, () => {
  const { status, data } = client.get("tasks", {});
  console.log(status, data);
});

await client.mutate("addTask", { title: "Ship the demo" });
// Call stop() when the view closes.
```

## How it works

1. Database triggers track each change against a named topic, such as a board or team.
2. A save wakes the topic’s Durable Object. It reads permissions and rows in the same database snapshot and sends each viewer the result they can see.
3. The client reconnects after a drop. A scheduled check catches missed notifications and direct SQL edits. The PostgreSQL starter uses `after-writes` to let an idle database sleep. Set `sweep: "always"` to catch direct edits while idle.

Writes can use SQL guards and a mutation ID for safe retries within the seven-day retention window. The client also supports [optimistic updates and live pagination](docs/api.md#browser-and-react).

## Examples

Run these commands from the repository root after installing dependencies. The demo identities are for local use only.

| Example | What to try | Run |
|---|---|---|
| [Board](examples/board) | Drag a card, then change a row with SQL | `bun run demo` |
| [Courses](examples/courses) | Roles, video uploads to R2 and drafts | `cd examples/courses && bun run dev` |
| [Shop](examples/shop) | Public and private views, busy topics split across rooms | `cd examples/shop && bun run dev` |
| [Chat](examples/chat) | Token login, live pages and instant sends | `cd examples/chat && bun run dev` |

## What’s been tested

In [one hosted D1 rehearsal](docs/evidence/2026-12-13-hosted-d1-recovery.md), 3,000 viewers across four rooms received 9,000 updates. All reconnected and saw a write made while offline. This was a single load generator. Multi-region capacity is still unverified.

[Validation record](docs/validation.md) · [When to use it](docs/compare.md) · [Protocol](docs/protocol.md) · [Deploy and operate](docs/operations.md) · [Costs](docs/costs.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)
