# Add a task board

The packages are workspace packages. From the repository root, create a new workspace and link its dependencies.

```sh
mkdir -p examples/board
cd examples/board
echo '{"name":"example-board","private":true,"dependencies":{"@liverow/d1":"workspace:*","@liverow/server":"workspace:*","@liverow/client":"workspace:*"}}' > package.json
cd ../..
bun install
bun run liverow init --project examples/board
bun run liverow generate --project examples/board
```

The scaffold includes the application migration, a topic rule, a public named query called `tasks`, and a Worker exporting `SyncRoom`. Review its SQL. Existing files are preserved. If you already have Wrangler configuration, merge the D1 binding, room binding, class migration and minute schedule into it. The CLI currently reads `wrangler.json`.

Set a local ticket-signing secret once, then start the Worker.

```sh
cd examples/board
bun -e 'const fs=require("node:fs"); fs.writeFileSync(".dev.vars","SYNC_SECRET="+crypto.randomUUID()+"\n",{flag:"wx",mode:0o600})'
cd ../..
bun run liverow dev --project examples/board
```

Bundle this code into a browser page served from the same origin as the Worker. The samples use a Wrangler static assets binding for the page. Mount the sync handler under `/sync/` and serve your normal frontend on other routes.

```ts
import { createClient } from "@liverow/client";

const client = createClient();
const stop = client.watch("tasks", {}, () => {
  const { status, data } = client.get("tasks", {});
  document.querySelector("output")!.textContent = JSON.stringify({ status, data });
});
// Call stop() when the page or component unmounts.
```

From the board directory, use the project’s local Wrangler binary to insert a task.

```sh
bun x wrangler d1 execute DB --local --command "INSERT INTO tasks(title) VALUES('Review the board')"
```

The minute sweep picks up the direct SQL edit. With local Wrangler you can invoke it immediately by visiting `/__scheduled?cron=*+*+*+*+*`. A named mutation sends the room a notification immediately after commit.

When extending the board, add an ordinary numbered SQL migration, define topic rules for the new tables, then run `generate`. Apply local migrations through `dev` and run `check`. Test each table declared by each query by changing a row and observing the screen.
