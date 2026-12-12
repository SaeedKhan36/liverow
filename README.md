<img src="assets/icon.svg" width="64" height="64" alt="">

# LiveRow

When data changes in your database, every permitted screen shows it without a refresh. LiveRow runs in your own Cloudflare account, on Workers and Durable Objects, with D1 or any PostgreSQL 13+ database reachable from Hyperdrive. You bring your tables, SQL, login and permissions.

**Alpha.** On npm as `0.1.0-alpha.1`. No independent security review and no production customers yet.

## What you get

- **Live queries** with a React hook, or without a framework
- **Recovery:** a dropped connection, lost message or direct SQL edit still ends with the right screen
- **Permissions** checked in the same database read as the data, before every update
- **Safe saves:** a repeat happens once, a refusal writes nothing
- **Instant updates** that are undone if refused, and **live pages** for long lists
- **Login** with any provider that issues standard tokens
- **Tools** to create, check, deploy, inspect and restore an app

## Start

You need Node.js 22.13 or newer.

```sh
mkdir board && cd board
npx @liverow/cli init
npm install
npm run dev
```

Then follow [Add live data to an app](docs/integration.md).

## Samples

All four use the same engine packages. They need Bun.

| Sample | Shows | Run |
|---|---|---|
| [Board](examples/board) | Two people, live drag and drop, raw SQL edits, made for a demo video | `cd examples/board && bun run dev` |
| [Courses](examples/courses) | Roles, video upload to R2, drafts | `cd examples/courses && bun run dev` |
| [Shop](examples/shop) | Public and private data, a busy topic split across rooms | `cd examples/shop && bun run dev` |
| [Chat](examples/chat) | Token login, live pages, instant sends | `cd examples/chat && bun run dev` |

Run `bun install --frozen-lockfile` first, then open the printed address in two browser profiles.

## Read more

[API](docs/api.md) · [Deploy and operate](docs/operations.md) · [Protocol](docs/protocol.md) · [Costs](docs/costs.md) · [When to use it](docs/compare.md) · [Security](docs/security.md) · [Changelog](CHANGELOG.md) · [Production plan](docs/roadmap.md) · [Launch kit](docs/launch.md) · [Contributing](CONTRIBUTING.md)
