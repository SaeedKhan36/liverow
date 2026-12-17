# Changelog

## 0.1.0 (2026-12-17)

- Install all seven `@liverow` packages at version `0.1.0`. Start a project with `npx @liverow/cli init`.
- `liverow dev` accepts the Worker placement setting in Wrangler configuration.
- The [production plan](docs/roadmap.md) tracks outstanding independent security review, hosted PostgreSQL failure tests and external trials.

## 0.1.0-alpha.3 (2026-12-17)

- `liverow restore` saves every topic name before a D1 restore and queues each again afterwards. Previously, viewers of a topic created after the restore point kept showing removed data. If the final step fails, the remaining SQL goes to a private temporary file.
- Document a PostgreSQL restore that keeps topic names from before the backup, with a test that runs the documented SQL against a real `pg_dump` restore.
- Ignore late fallback reads and denials after a socket reconnects, including after a database restore.
- Include login refresh in the client's 30-second request timeout and share concurrent signing-key refreshes on the server.
- Report a failed scheduled run when any room notification fails or exceeds 25 seconds. Continue processing other rooms and persist the recovery cursor.
- Add read-only PostgreSQL backlog checks to `liverow status`. Both adapters report missing pending log history as unknown and exit with a failure.
- Honor the exact `sweepTopics` limit, including limits smaller than one database page.
- Reject invalid CLI options and malformed Wrangler configuration before deployment. Check Git ignore rules before creating local secrets in existing projects.
- Update starter apps to Wrangler 4.172.0 and audit the generated npm project in CI.
- Keep the latest 100 tasks visible and reuse the save ID when retrying a lost reply in the starter.
- Add `bun run demo` and `bun run demo:sql`, improve the split board and test direct SQL recovery in both views.

## 0.1.0-alpha.2 (published 2026-12-13)

- Each package has a README on npm, with a working example, and npm keywords and links.

## 0.1.0-alpha.1 (published 2026-12-13)

First npm release, under the `alpha` tag. Create an app with `npx @liverow/cli init`.

- The PostgreSQL adapter is `@liverow/postgres` and its factory is `postgresStore`. The CLI checks server version and database privileges.
- Includes the fixes from the [maintainer security review](docs/evidence/2026-12-13-security-review.md), the opt-in operator diagnostics page and the Auth0 and Clerk examples.

- The minute check reads a small index instead of every topic. Run `liverow generate` to get the new migration. The previous server works with it, and this server works before it is applied.
- Optional `sweep: "after-writes"` lets an idle Neon database sleep.
- `liverow init` creates a complete app with a page, scripts and a private local key.
- `origins` allows named other sites, and the client accepts `headers` for token login.
- `SYNC_SECRET_PREVIOUS` allows rotating the signing secret without refusing connections.
- Published packages contain JavaScript and type declarations.
- The CLI runs on Node.js 22.13 or newer. Bun is optional.
- The CLI supports Wrangler 4.154 to 4.168 and reads `wrangler.jsonc`.
- Viewers spread out their retries.
- Failures are logged as structured events. A random-failure test runs with the suite.
- Saves write fewer D1 rows: 10 instead of 15 for a typical edit.
- Unchanged results are confirmed without resending them. Older clients still receive full results.
- `defineApp` and `Api` give the client typed names, arguments, rows and results.
- New apps turn off public preview addresses.
- PostgreSQL: writers that collide take turns instead of running out of retries, a lost close reply no longer holds up a save, and stuck connections and queries fail.
- PostgreSQL saves and reads use far fewer round trips. Writes after a refused guard, or in a repeated save, never run.
- Malformed socket messages are refused for good instead of asking the client to retry. `socketsPerUser` caps connections. Attack tests run with the suite.
- `liverow restore` restores D1 and tells viewers in one step. `liverow status` shows stuck topics.
- `parts` splits a busy topic across rooms, past 1,200 viewers.
- `mutate` can show a change at once and undo it if refused.
- `jwtLogin` checks standard login tokens.
- The CLI generates and checks PostgreSQL tracking.
- A change sends only the changed rows when that is at least 30% smaller. Older clients still receive full results.
- `livePages` and `createLivePagesHook` load live lists page by page.
- The CLI explains mistakes in one line and has help.
- A slow part of a split topic no longer delays viewers joining its main room.
- A team chat sample uses token login, live pages and instant sends.
- The protocol is documented. The CLI starts the project's own Wrangler.
- `onFailure` sends failures to an alert service.
- `liverow init --postgres` creates a Neon app.
- The minute check handles 512 topics a run and continues where it stopped, so failing topics cannot hold back others.
- PostgreSQL: a restore that overlapped a save could mark a topic as handled and leave its viewers out of date. Fixed, with a test that reproduces it.
- New apps can save from the page and come with TypeScript settings. `topicKey` is exported by `@liverow/server`. The setup guide is rewritten and runs as a test.
- Upgrades from the first release are tested with `bun run test:upgrade`.

## 0.1.0-alpha.0 (not published)

- First engine release.
