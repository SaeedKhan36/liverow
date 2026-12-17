# @liverow/cli

Set up, check, deploy and restore LiveRow apps.

[LiveRow](https://github.com/SaeedKhan36/liverow) keeps every permitted screen in sync with your database. It runs in your own Cloudflare account on Workers and Durable Objects, with D1 or PostgreSQL 13+ through Hyperdrive.

> An independent security review is still pending. Use sample data while evaluating LiveRow and review the [production plan](https://github.com/SaeedKhan36/liverow/blob/main/docs/roadmap.md) before handling sensitive data.

## Start a new app

```sh
mkdir board && cd board
npx @liverow/cli init
npm install
npm run dev
```

Open http://localhost:8787 in two windows. Then follow [Add live data to an app](https://github.com/SaeedKhan36/liverow/blob/main/docs/integration.md).

## Commands

| Command | Does |
|---|---|
| `liverow init` | Create an app, or add LiveRow to one (`--postgres` for PostgreSQL) |
| `liverow generate` | Write tracking migrations from `sync.config.ts` |
| `liverow dev` | Run locally and rebuild on changes |
| `liverow check` | Compare rules, migrations and the database (`--remote` for the deployed one) |
| `liverow deploy` | Check, show the plan, ask, then migrate and deploy (`--plan`, `--yes`) |
| `liverow status` | Check the backlog on D1 (local or `--remote`) or PostgreSQL (`LIVEROW_DATABASE_URL`) |
| `liverow restore` | Return D1 to `--timestamp` or `--bookmark` and tell viewers |

Needs Node.js 22.13 or newer. It runs Wrangler 4.154 to 4.172 from your project.

## Read more

[API](https://github.com/SaeedKhan36/liverow/blob/main/docs/api.md) · [Deploy and operate](https://github.com/SaeedKhan36/liverow/blob/main/docs/operations.md) · [Security](https://github.com/SaeedKhan36/liverow/blob/main/docs/security.md) · [Costs](https://github.com/SaeedKhan36/liverow/blob/main/docs/costs.md) · [Changelog](https://github.com/SaeedKhan36/liverow/blob/main/CHANGELOG.md)

Install every `@liverow` package at the same version. MIT licensed.
