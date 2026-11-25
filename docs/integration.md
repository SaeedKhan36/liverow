# Add live data to an app

You need Node.js 22.13 or newer. Bun also works. You do not need a Cloudflare account until you deploy.

## 1. Create the app

```sh
mkdir board && cd board
npx @liverow/cli init
npm install
npm run dev
```

LiveRow is not on npm yet. Until it is, replace the first block with these commands, run from a checkout of this repository. Building the packages needs Bun. Afterwards the app itself does not. They build the same package files npm would serve and point the new app at them.

```sh
bun install --frozen-lockfile
mkdir ../board
bun packages/cli/index.ts init --project ../board
bun scripts/pack.ts ../board-packages ../board
cd ../board
bun install
bun run dev
```

`init` writes a small task board: a table, a topic rule, a public live query, a Worker, a page, and a private local signing key in `.dev.vars`. It never overwrites a file, and asks before adding files to a folder that is not empty.

Open the printed address in two browser windows. Both show an empty list and `live`.

## 2. See a change arrive

In another terminal, from the app folder:

```sh
npx wrangler d1 execute DB --local --command "INSERT INTO tasks(title) VALUES('Review the board')"
```

That edit bypassed the engine, so it waits for the minute check. Local Wrangler does not run schedules, so trigger it by opening `/__scheduled?cron=*+*+*+*+*` on the same address. Both windows update without a refresh.

## 3. Add a save

Saves made through a mutation appear immediately. In `worker.ts`, import `mutation` from `@liverow/server` and replace `mutations: {}`:

```ts
mutations: {
  addTask: mutation({
    args: {
      parse(value) {
        const title = (value as { title?: unknown } | null)?.title;
        if (typeof title !== "string" || !title || title.length > 200)
          throw Error("Expected a title");
        return { title };
      },
    },
    build: ({ title }, user) => ({
      // Guards run inside the save. This one refuses guests.
      guards: [["SELECT ? <> 'guest'", user.id]],
      writes: [["INSERT INTO tasks(title) VALUES(?)", title]],
      result: { title },
    }),
  }),
},
```

Call it from the page with `await client.mutate("addTask", { title: "Plan" })`. It is refused until `authenticate` identifies a user, because the scaffold treats everyone as a guest. Replace `authenticate` with your own session check. It must return a user ID your server trusts and a finite expiry. Zod schemas also work for `args`.

## 4. Use your own tables

1. Add an ordinary numbered SQL file in `migrations/`. Keep old files unchanged.
2. Add the table to `sync.config.ts` with its primary key and topics, for example `notes: { key: "id", topics: ["task:{task_id}"] }`.
3. Run `npm run generate`. It writes the tracking triggers as a new migration. `npm run dev` also does this when files change.
4. Register a query. Its `topic` must match the rule. Build values with `topicKey` from `@liverow/core` (add it with `npm install`): `"task:" + topicKey(id)`.
5. Run `npm run check`. For every table a query `reads`, change a row and confirm the screen changes.

## Use Neon or PostgreSQL instead

`npx @liverow/cli init --postgres` makes the same board for PostgreSQL. Then:

1. `npm install && npm run generate`, and apply both files in `migrations/` to your database.
2. `npx wrangler hyperdrive create board --connection-string "<direct database URL>" --caching-disabled`, and put its ID in `wrangler.json`. The URL contains a password, so clear it from your shell history. For local work set `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` to a local database instead.
3. Set `"placement": {"region": "<your database's region>"}`. It matters more than anything else for speed. See [operations](operations.md#postgresql--neon-adapter).
4. `npm run dev`, and `LIVEROW_DATABASE_URL=... npx liverow check` to compare the live database.

## Add to an existing app

Run `npx @liverow/cli init` in the project, then:

- Install the packages: `npm install @liverow/server @liverow/d1 @liverow/client` and `npm install -D @liverow/cli wrangler@4.154.0`. Add `"generate": "liverow generate"` and similar scripts.
- If you already have `wrangler.json`, merge the `DB` binding, the `ROOMS` Durable Object binding and its `new_sqlite_classes` migration, and the minute schedule. The CLI reads `wrangler.json` and `wrangler.jsonc`. Convert `wrangler.toml` first.
- Serve `/sync/*` with the engine and keep your other routes. Export the `SyncRoom` class from your Worker.
- If `init` skipped `.dev.vars`, add `.dev.vars*` to `.gitignore`, then set a `SYNC_SECRET` of at least 32 random characters in it.
- If your Worker already has a `scheduled` handler, call the engine's from it.

## Frontend on another site, or mobile

List the exact sites in the app: `origins: ["https://app.example.com"]`. Everything else stays refused. Then point the client at the Worker:

```ts
const client = createClient({
  base: "https://api.example.com",
  headers: async () => ({ Authorization: "Bearer " + (await getToken()) }),
});
```

Read that header in `authenticate`. If you use cookies instead, they must be `SameSite=None; Secure` when the two are on unrelated domains, and your own routes then need CSRF protection. The live connection always requires an `Origin` header that matches the one its ticket was issued to. Browsers send it. Native apps must set it.

## Use your login provider

Any provider that issues signed JWTs (RS256 or ES256) works. Copy its issuer, your audience, and its key set address:

```ts
import { jwtLogin } from "@liverow/server";

authenticate: jwtLogin({
  issuer: "https://your-team.example.com/",
  audience: "your-app",
  keys: "https://your-team.example.com/.well-known/jwks.json",
  guest: { id: "guest", minutes: 60 }, // leave out to require login
}),
```

The user ID is the token's `sub`. The session ends when the token does, and the client asks `headers()` for a new one. Use `jwtClaims` with the same options to read roles in your own `authenticate`. Check that your provider puts your audience in the token: some use a different claim by default, and those tokens are refused.

Read [operations](operations.md) before deploying.
