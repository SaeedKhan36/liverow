# Contributing

Use Node.js 22.13+, Bun 1.4.4 and a clone with full Git history for the upgrade tests. The guide uses port 8787. The browser suite uses ports 8890–8893.

```sh
bun install --frozen-lockfile
bun run typecheck
bun run test
bun x playwright install chromium && bun run test:browser
bun run test:upgrade
bun run test:upgrade 6e64e9f
bun run test:node
bun run test:guide
```

The tests use local D1 and temporary PostgreSQL databases. No Cloudflare account is needed. Dependency installation and audits need registry access.

- Keep the engine free of any one app's names. The course and shop samples must keep working unchanged.
- Never edit a generated or committed migration. Add a new one.
- A fix needs a test that fails without it. For sync logic, break the engine on purpose and confirm `tests/soak.test.ts` notices.
- Old clients, old servers and old migrations must keep working. `bun run test:upgrade` checks this.
- Report security problems through [SECURITY.md](SECURITY.md).
