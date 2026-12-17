# Add live data to an app

In about 15 minutes you will have two browser windows that update each other, then add your own table. Everything runs on your computer. You need a Cloudflare account only for the last step.

**You need** Node.js 22.13 or newer (`node --version`).

## 1. Create the app

```sh
mkdir board && cd board
npx @liverow/cli@alpha init
npm pkg set devDependencies.wrangler=4.172.0
npm install
npm run dev
```

The npm `alpha` tag currently installs `0.1.0-alpha.2`. The extra command selects updated Wrangler development dependencies. The checkout includes the upcoming alpha.3 fixes. For that version, start from the repository root with [Bun](https://bun.sh) and an unused sibling directory.

```sh
bun install --frozen-lockfile
mkdir ../board
bun packages/cli/index.ts init --project ../board
bun scripts/pack.ts ../board-packages ../board
cd ../board
npm install
npm run dev
```

Confirm the local D1 migrations if prompted. Wait for `Ready on http://localhost:8787`, and open that address in two windows side by side. Both say `Connection: live`. Add a task in one. It appears in the other without a refresh.

| File | What it is |
|---|---|
| `migrations/` | Your tables, and the tracking LiveRow generates |
| `sync.config.ts` | Which rows change which topics |
| `worker.ts` | Queries, saves, login and permissions |
| `browser.ts`, `public/` | The page |
| `.dev.vars` | A private local key. Git ignores it |

Leave `npm run dev` running and use a second terminal in the `board` folder for the rest.

## 2. Change the database directly

```sh
npx wrangler d1 execute DB --local --command "INSERT INTO tasks(title) VALUES('Added with SQL')"
```

Nothing happens yet: no save went through LiveRow, so nobody was told. A deployed app checks every minute. Locally, run that check by opening <http://localhost:8787/__scheduled?cron=*+*+*+*+*>. Both windows update.

## 3. Add your own table

You will add live notes to each task. Create `migrations/0003_notes.sql`:

```sql file=migrations/0003_notes.sql
CREATE TABLE notes(id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL, text TEXT NOT NULL);
```

Replace `sync.config.ts`. A change to a note now belongs to its task's topic:

```ts file=sync.config.ts
import { defineSync } from "@liverow/d1";
export default defineSync({
  tasks: { key: "id", topics: ["board"] },
  notes: { key: "id", topics: ["task:{task_id}"] },
});
```

The running `dev` command writes `migrations/0004_sync.sql` and applies both files. If it is not running, use `npm run generate`.

In `worker.ts`, add `topicKey` to the import from `@liverow/server`, and add this query after `tasks`:

```ts query
    notes: liveQuery({
      args: { parse(value) {
        const task = (value as { task?: unknown } | null)?.task;
        if (!Number.isSafeInteger(task)) throw Error("Expected a task");
        return { task: task as number };
      } },
      revision: "1", template: "task:{task_id}", topic: ({ task }) => "task:" + topicKey(task), reads: ["notes"],
      row: {} as { id: number; text: string },
      access: (_, users) => ["SELECT value user,'public' audience FROM json_each(?)", JSON.stringify(users)],
      audiences: { public: ({ task }) => ["SELECT id,text FROM notes WHERE task_id=? ORDER BY id LIMIT 100", task] }
    }),
```

Add this save after `addTask`, with a comma between them:

```ts mutation
    addNote: mutation({
      args: { parse(value) {
        const { task, text } = (value ?? {}) as { task?: unknown; text?: unknown };
        if (!Number.isSafeInteger(task) || typeof text !== "string" || !text.trim() || text.length > 500) throw Error("Expected a note");
        return { task: task as number, text };
      } },
      build: ({ task, text }, user) => ({
        guards: [
          ["SELECT ? <> 'guest'", user.id],
          ["SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?)", task]
        ],
        writes: [["INSERT INTO notes(task_id,text) VALUES(?,?)", task, text]],
        result: {}
      })
    })
```

At the end of `browser.ts`, show the notes of task 1:

```ts browser
const notes = document.body.appendChild(document.createElement("pre"));
const show = () => {
  const { data } = client.get("notes", { task: 1 });
  notes.textContent = (data ?? []).map((note) => note.text).join("\n");
};
client.watch("notes", { task: 1 }, show);
const add = document.body.appendChild(document.createElement("button"));
add.id = "note";
add.textContent = "Add a note to task 1";
add.onclick = () => client.mutate("addNote", { task: 1, text: "Note at " + new Date().toLocaleTimeString() });
```

Reload both windows and press the new button in one. The note appears in both. Then check your work:

```sh
npm run typecheck
npm run check
```

**Rules to remember**

- A query's `topic` must match one of the topics of every table it `reads`. The Worker refuses to start otherwise.
- `access` decides who may see a query, and which `audience` they are. It returns no row for someone who may not. `public` here means everyone.
- Never edit a migration that exists. Add a new file.
- Test each table a query reads: change a row and watch the screen.

## 4. Use React

```sh
npm install react react-dom
npm install -D @types/react @types/react-dom
npm install @liverow/react@alpha
```

From a checkout, install `../board-packages/liverow-react-0.1.0-alpha.3.tgz` instead. Use a `.tsx` file and `"jsx": "react-jsx"` in `tsconfig.json`, with `"include": ["*.ts", "*.tsx"]`. Then:

```tsx
import { createLiveQueryHook } from "@liverow/react";

const useLiveQuery = createLiveQueryHook(client);
function Tasks() {
  const { status, data } = useLiveQuery("tasks", {});
  return <ul>{(data ?? []).map((task) => <li key={task.id}>{task.title}</li>)}</ul>;
}
```

`data` is missing until the first result. While `status` is `reconnecting`, the old data stays. See [instant updates and pages](api.md#browser-and-react).

## 5. Deploy

1. Replace `authenticate` in `worker.ts` with your login ([below](#use-your-login-provider)), and write real `access` rules. Until then, everyone can read tasks and nobody can save.
2. `npx wrangler login`
3. `npx wrangler d1 create board`, and put the `database_id` it prints in `wrangler.json`.
4. `npx liverow deploy --plan` shows what would happen. `npx liverow deploy` asks, then does it. The first time it also offers to create your `workers.dev` address.
5. `npx wrangler secret put SYNC_SECRET`, and paste at least 32 random characters. The app refuses connections without it.
6. Open the address. The minute check can take up to 15 minutes to start the first time.

This uses Cloudflare's free plan unless your account is on a paid one. See [costs](costs.md) and [operations](operations.md).

## If something goes wrong

| You see | Do |
|---|---|
| `Missing topic rule for ...` | A query reads a table whose rule lacks that topic. Fix `sync.config.ts` or `template` |
| `Topic rules and committed migrations differ` | `npm run generate` |
| `Connection: denied` | `access` returned no row for this user |
| `HTTP 403` from a save | A guard refused it, or the session expired |
| `Configure SYNC_SECRET` | Set it in `.dev.vars` locally, or step 5.5 when deployed |
| A direct SQL edit does not show | Open the `/__scheduled` address locally, or wait a minute |
| Anything else from the tool | Run it again with `LIVEROW_DEBUG=1` |

## Use PostgreSQL instead

`npx @liverow/cli@alpha init --postgres` makes the same board for PostgreSQL. Then:

1. For the published alpha.2, run `npm pkg set devDependencies.wrangler=4.172.0` first. Run `npm install && npm run generate`, and apply both files in `migrations/` to your database.
2. `npx wrangler hyperdrive create board --connection-string "<direct database URL>" --caching-disabled`, and put its ID in `wrangler.json`. The URL contains a password, so clear it from your shell history. For local work set `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` to a local database instead.
3. Set `"placement": {"region": "<your database's region>"}`. It matters more than anything else for speed. See [operations](operations.md#postgresql-adapter).
4. `npm run dev`, and `LIVEROW_DATABASE_URL=... npx liverow check` to compare the live database.

Any PostgreSQL 13+ server can supply the database. Configure Hyperdrive with a reachable endpoint and disable query caching.

| Provider | Connection endpoint |
|---|---|
| Neon | Direct endpoint |
| Supabase | Direct endpoint or session pooler on port 5432 |
| Amazon RDS | PostgreSQL instance endpoint with TLS |
| Cloud SQL or self-hosted | Reachable PostgreSQL endpoint |

Neon has passed live Worker tests. On Supabase PostgreSQL 17.12 via the session pooler, retry, revocation, rollback and direct-write recovery passed. The 20-writer test reached the session connection limit. On 2026-12-01 all three direct store tests passed over verified TLS on Amazon RDS PostgreSQL 18.3 (db.t4g.micro), including 20 concurrent writers. Worker tests through Hyperdrive are pending for Supabase and RDS.

## Add to an existing app

Run `npx @liverow/cli@alpha init` in the project, then:

- Install the packages: `npm install @liverow/server@alpha @liverow/d1@alpha @liverow/client@alpha` and `npm install -D @liverow/cli@alpha wrangler@4.172.0`. Add `"generate": "liverow generate"` and similar scripts.
- If you already have `wrangler.json`, merge the `DB` binding, the `ROOMS` Durable Object binding and its `new_sqlite_classes` migration, and the minute schedule. The CLI reads `wrangler.json` and `wrangler.jsonc`. Convert `wrangler.toml` first.
- Serve `/sync/*` with the engine and keep your other routes. Export the `SyncRoom` class from your Worker.
- If `init` skipped `.dev.vars`, add `.dev.vars*` to `.gitignore`, then set a `SYNC_SECRET` of at least 32 random characters in it.
- If your Worker already has a `scheduled` handler, call the engine's from it.

## Frontend on another site, or mobile

Your frontend can be hosted anywhere, such as Vercel, Netlify or your own server, or be a mobile app. The LiveRow Worker always runs on Cloudflare, because it needs Durable Objects to hold the live connections. Deploy the Worker as in [step 5](#5-deploy), and use its `workers.dev` address. For your own address, add `"routes": [{ "pattern": "api.example.com", "custom_domain": true }]` to `wrangler.json`. The domain must be on the same Cloudflare account.

List the exact sites in the app: `origins: ["https://app.example.com"]`. Everything else stays refused. Origins must match exactly, so a preview deployment with its own address, such as a Vercel preview URL, is refused unless you list it too. Then point the client at the Worker:

```ts
const client = createClient({
  base: "https://api.example.com",
  headers: async () => ({ Authorization: "Bearer " + (await getToken()) }),
});
```

Read that header in `authenticate`. If you use cookies instead, they must be `SameSite=None; Secure` when the two are on unrelated domains, and your own routes then need CSRF protection. The live connection always requires an `Origin` header that matches the one its ticket was issued to. Browsers send it. Native apps must set it.

## Use your login provider

Copyable [Auth0 and Clerk adapters](../examples/auth/README.md) include server
verification and client token refresh wiring for an existing provider login.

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
