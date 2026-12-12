# Security review brief

For the person reviewing LiveRow. Read [the threat model](threat-model.md) first. It lists every defence and the test that checks it.

## What LiveRow is

A sync engine on Cloudflare Workers and Durable Objects with D1 or PostgreSQL through Hyperdrive. When a row changes, every screen allowed to see it updates without a refresh. Apps bring their own login, SQL and permissions.

## In scope

| Area | Files |
|---|---|
| Tickets, origins, routing, limits | `packages/server/index.ts` |
| Rooms: sockets, re-checking access, message limits | `packages/server/room.ts` |
| Login tokens | `packages/server/jwt.ts` |
| Saves and guards in D1 | `packages/d1/store.ts`, `packages/d1/index.ts` |
| PostgreSQL snapshots, tracking triggers, guarded writes and recovery | `packages/postgres/index.ts`, `packages/cli/postgres.ts` |
| Browser client | `packages/client/index.ts`, `packages/client/pages.ts` |
| CLI that deploys and restores | `packages/cli/index.ts`, `packages/cli/operate.ts` |
| A real app built on it | `liverow-realtest/app`: login, permissions, file upload and download |

The repositories are private. The owner gives the reviewer read access to `liverow` and `liverow-realtest`.

Cloudflare itself and the other projects in the account are outside the review scope. Use a dedicated PostgreSQL test database to validate the PostgreSQL adapter. Follow the [Hyperdrive rehearsal](../scripts/rehearsal/README.md) for deployment and verification.

## Test deployment

- Address: sent privately by the owner.
- Accounts and passwords: sent privately by the owner.
- Its data is test data. Changing or deleting it is fine.

## Rules

- Test only the address the owner sends. Do not test anything else in the account.
- Keep load under about 300 requests a minute. The account is on Cloudflare's free plan.
- Do not try to get into the Cloudflare account, email or GitHub.

## What to send back

For each finding:
1. What an attacker can do, in one sentence.
2. Steps or a script that reproduces it against the test deployment.
3. Severity: critical (private data or writes for a stranger), high (for a signed-in user), medium (denial of service or a leak that needs extra conditions), low.
4. A suggested fix, if you have one.

Also say what you checked and found nothing in, so it is clear what was covered.

Send it privately, as in [the security policy](../SECURITY.md). Do not open a public issue.

## Afterwards

Each finding gets a fix and a test that would have caught it. The reviewer then checks the fixes. The [production plan](roadmap.md) marks the review done only after that.
