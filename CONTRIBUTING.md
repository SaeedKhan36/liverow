# Contributing

```sh
bun install --frozen-lockfile
bun run typecheck
bun run test
bun x playwright install chromium && bun run test:browser
bun run test:upgrade
bun run test:node
bun run test:guide
```

Everything runs locally without a Cloudflare account.

- Keep the engine free of any one app's names. The course and shop samples must keep working unchanged.
- Never edit a generated or committed migration. Add a new one.
- A fix needs a test that fails without it. For sync logic, break the engine on purpose and confirm `tests/soak.test.ts` notices.
- Old clients, old servers and old migrations must keep working. `bun run test:upgrade` checks this.
- Report security problems through [SECURITY.md](SECURITY.md).
