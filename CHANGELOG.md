# Changelog

## 0.1.0-alpha.1 (not published)

- The minute check reads a small index instead of every topic. Run `liverow generate` to get the new migration. The previous server works with it, and this server works before it is applied.
- Optional `sweep: "after-writes"` lets an idle Neon database sleep.
- PostgreSQL saves retry longer when many writers share a topic.
- `liverow init` creates a complete app with a page, scripts and a private local key.
- Upgrades from the first release are tested with `bun run test:upgrade`.

## 0.1.0-alpha.0 (not published)

- First engine release.
