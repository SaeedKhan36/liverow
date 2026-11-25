<img src="assets/icon.svg" width="64" height="64" alt="">

# LiveRow

LiveRow pushes named database queries to browsers using Cloudflare Workers, D1 and WebSocket Durable Objects. Applications define their own tables, SQL, login and audiences. The course and shop examples import the same engine packages.

## Run a sample

Use Bun and Node.js 22.12 or newer. Wrangler 4.154 to 4.168 is supported.

```sh
bun install --frozen-lockfile
cd examples/courses
bun run dev
```

Open the printed local URL in two separate browser profiles. In one, sign in with the generated editor password, choose an MP4 and publish a lecture. The guest profile receives the title and playback button. The video bytes stay in local R2. Local credentials persist in the sample’s ignored `.dev.vars` file. Stop the server with Ctrl+C.

For the shop, run `bun run dev` in `examples/shop`. Change a product quantity as the editor and watch it change in the guest profile. The order tracker requires an editor session.

## Verify

```sh
bun run typecheck
bun run test
bun x playwright install chromium
bun run test:browser
```

Vitest runs adapter, CLI, client and forced-hibernation tests. The Postgres contract suite starts a disposable local PostgreSQL instance. Playwright launches both Workers with disposable D1 and R2 state, including a 50-socket fan-out test. `bun run test:upgrade` installs the first release in a fresh app and upgrades it to this one. Everything runs without a Cloudflare account.

[Add live data to an app](docs/integration.md) · [Server and client API](docs/api.md) · [Deployment and operations](docs/operations.md) · [Costs](docs/costs.md) · [When to use it](docs/compare.md) · [Security](docs/security.md) · [Changelog](CHANGELOG.md) · [Production plan](docs/roadmap.md)
