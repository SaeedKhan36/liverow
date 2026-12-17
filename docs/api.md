# SDK reference

## Storage

`defineSync` accepts a map from table names to primary keys and topic templates. Text and integer keys and ordered composite primary keys are supported. A placeholder occupies a complete colon-separated segment. Its UTF-8 text representation is encoded as uppercase hexadecimal. A null placeholder suppresses that topic. Use `topicKey(value)` from the core package to construct matching names on the server.

Generated insert, update and delete triggers advance each distinct affected topic once per row operation. A same-primary-key replacement also invalidates the displaced row’s topics. Use an upsert when other unique constraints could be involved. Application migrations and generated migrations are append-only. The retained topic clock drives reconnection independently of log retention.

## Server

Register queries and mutations by name on an `App`. Export `engine(app)` as the Worker and a class extending `makeRoom(app)` as the Durable Object. Bind `DB`, `ROOMS`, and a secret `SYNC_SECRET` of at least 32 characters. Set the minute cron trigger.

- `authenticate(request, env)` returns a trusted principal ID and a finite session expiry in Unix milliseconds. Use a distinct guest ID for public reads. Give independently writing guests distinct identities for mutation deduplication.
- `jwtClaims` and `jwtLogin` honor verification permissions declared by the provider's JWK. Concurrent login attempts share an in-progress signing-key refresh. A fetch of remote keys times out after ten seconds. During a provider outage, previously fetched keys can be used for up to one hour after the last successful fetch.
- `liveQuery` takes an argument parser, topic function, template, declared tables, query revision, access SQL, named audience projections and an optional limit. Include tables consulted by access SQL in `reads`.
- SQL statements are tuples containing SQL followed by bound values. Access SQL receives the validated args and distinct connected principal IDs. It returns at most one row per principal with columns `user`, `audience` and optional `expires` in Unix milliseconds. A missing row denies access. Put time-dependent membership expiry in this row so the room can arm its alarm.
- Each audience builds a fixed statement or batch. A single statement returns rows. Multiple statements return one row array per statement. The default total row limit is 200 and the serialized data limit is 256 KiB. Add a deterministic order and cursor for pagination. Bump `revision` when query semantics or fields change.
- `sweep` chooses when the minute check queries the database: `"always"` (default) or `"after-writes"`. See [operations](operations.md#postgresql-adapter) for the trade-off.
- `parts(topic, env)` splits a topic's viewers across up to 64 rooms. One room holds 1,200. Each change reads the topic's queries once per room in use, so raise it only for topics that need it. A topic counts as handled only when every room finished, and the number can change at any time.
- `socketsPerUser` caps one user ID's connections to a topic. With it set, a user's connections share a room.
- `mutation` validates args and builds guards, writes and a JSON result. Generate IDs during the build. A guard is a single SQL scalar predicate such as `SELECT EXISTS(...)`. Session expiry, guards, writes and the mutation record share a transaction. Supply the same mutation ID when retrying the same operation. A reused ID with different inputs returns 409.
- `POST /sync/read` and `POST /sync/ticket` accept JSON with `name` and `args`. `POST /sync/mutate` additionally requires `mutationId`. A ticket is issued only when the query's access rule permits the caller. Tickets bind a session, topic, origin and short connection deadline. The browser passes the ticket in the WebSocket subprotocol.
- Reads, access and audience results use one primary snapshot. For each distinct query and arguments combination, the room evaluates each declared audience once. Rooms read up to 20 combinations per batch. If one query fails in SQL, its viewers receive a retryable error and the rest of the room still updates. If the database is unavailable, the topic stays pending for the minute check. Define a per-principal topic or query when users have different projections.

## App options

| Option | Default | Use |
|---|---|---|
| `rules`, `queries`, `mutations`, `authenticate` | required | See above |
| `store` | D1 binding `DB` | `(env) => postgresStore(env.HYPERDRIVE)` for PostgreSQL |
| `origins` | none | Other sites allowed to call this Worker |
| `parts` | 1 | Rooms that share a busy topic's viewers |
| `socketsPerUser` | no limit | Connections one user ID may hold to a topic |
| `sweep` | `"always"` | `"after-writes"` lets an idle database sleep |
| `sweepTopics` | 512 | Maximum pending topics per minute check, a positive integer |
| `onFailure` | none | Send failures to an alert service |

Environment: `ROOMS`, `SYNC_SECRET` (at least 32 characters), and optionally `SYNC_SECRET_PREVIOUS`, `SYNC_RATE_LIMIT` and `SYNC_METRICS`.

## Types

Wrap the app in `defineApp`, add `row: {} as { id: number; title: string }` to each query, and export its type. The compiler then rejects unknown names, wrong arguments and missing columns. Row types are your statement about the SQL, so test them. `import type` adds no server code to the browser bundle.

```ts
// worker.ts
const app = defineApp({ /* rules, authenticate, queries, mutations */ });
export type BoardApi = Api<typeof app>;

// browser.ts
import type { BoardApi } from "./worker";
const client = createClient<BoardApi>();
```

## Browser and React

`createClient()` uses the page origin. `createClient({ base, headers })` calls a Worker at another address. Its `headers` callback runs before each request, so it can return a refreshed token. A frontend hosted elsewhere also needs that site in the server's `origins`; see [frontend on another site](integration.md#frontend-on-another-site-or-mobile). `watch(name, args, callback)` returns an unsubscribe function. `get(name, args)` returns a stable snapshot for external-store subscriptions. `mutate(name, args, mutationId?)` issues a normal HTTP write. The client keeps subscriptions in memory, shares sockets by topic, retries with jitter, and switches to 15-second HTTP reads after repeated socket failures.

Each HTTP attempt has 30 seconds for the `headers` callback, request and response
together. If the callback finishes after the deadline, the client discards its
result. If a sent save times out, retry with the same mutation ID.

```tsx
import { createClient } from "@liverow/client";
import { createLiveQueryHook } from "@liverow/react";

const useLiveQuery = createLiveQueryHook(createClient());
function Inventory() {
  const { status, data } = useLiveQuery("inventory", {});
  return <output>{status} {JSON.stringify(data)}</output>;
}
```

Protocol version 1 carries full results. Cached versions apply within an epoch, query revision and audience. Access denial clears the result. A denied view stays `denied` and asks again about every 30 seconds, so it recovers without a reload when access is granted. The client sends a `ping` every 20 seconds and replaces a connection that does not answer by the next one. The runtime answers without waking a hibernating room. Session and membership deadlines also expire cached data while disconnected.

### Instant updates

```ts
await client.mutate("addTask", { title }, {
  optimistic: (show) =>
    show("tasks", {}, (rows) => [...rows, { id: -1, title }]),
});
```

The change appears at once. It is undone if the save is refused, and replaced by the first result that includes the save. While the outcome is unclear, the client repeats the save with the same ID for up to 30 seconds (`retryFor`), so it is never saved twice. It affects only queries on screen, never shows without access, and is not kept after the page closes.

### Pages

Give the query a fixed order, a limit and an `after` argument, such as `SELECT id,title FROM tasks WHERE id>? ORDER BY id LIMIT 50`, with one topic for the whole list.

```tsx
const useLivePages = createLivePagesHook(client);
const { rows, status, more, loadMore } = useLivePages("tasksAfter", {
  size: 50,
  first: { after: 0 },
  next: (last) => ({ after: last.id }),
});
```

Every loaded page stays live. Order by something unique, or rows can be skipped. Each page is one subscription, and a connection holds 20. `livePages` is the same without React.

## Upgrade rules

LiveRow uses the `@liverow` package names and the MIT license. Install every `@liverow` package at the same version. Read [the changelog](../CHANGELOG.md), upgrade them together, run `liverow generate`, commit the new migration, then follow the deploy steps in [operations](operations.md). `bun run test:upgrade` proves this path from the first release: both client releases work with both server releases, before and after the migration. Keep published query names stable while older clients are connected. Change a query’s revision when its code changes and append migrations for trigger changes. Protocol 1 is the initial protocol. When introducing protocol 2, keep protocol 1 on the server throughout the client rollout, run both generations against the same database, and retire the older protocol in a documented breaking release.

Before publishing, run `bun run test:upgrade`, have a developer unfamiliar with the repository follow the guide, and enable private vulnerability reporting. GitHub and npm publication require separate approval.
