# Launch board

A shared task board for showing LiveRow in a video. Open it as two people, move a card in one tab, and watch the other tab follow. The receiving tab shows a toast with the time from the click to its screen.

## Run it

```sh
bun install --frozen-lockfile   # once, from the repository root
cd examples/board
bun run dev
```

You can also use `bun run demo` and `bun run demo:sql` directly from the repository root.

Confirm the local migrations when prompted. Wait for Wrangler to print its address, then choose a view below.

| Address | Shows |
|---|---|
| http://localhost:8787/?as=ava | Ava's tab |
| http://localhost:8787/?as=ben | Ben's tab |
| http://localhost:8787/?split | Both, side by side in one window |
| http://localhost:8787/ | A start page that links to all three |

In another terminal, `bun run sql` moves a card with plain SQL, outside the app, and both tabs show it. Pass your own statement to run something else, for example `bun run sql "UPDATE tasks SET title='Ship it' WHERE id=1"`.

## Record the demo

1. Put two browser windows side by side, one at `?as=ava` and one at `?as=ben`. Both tabs need to be in the same browser for the time badge, because the tabs share it through `BroadcastChannel`. `?split` also works if you want to record one window.
2. Press **Reset** so the board starts from the sample tasks.
3. Drag a card in Ava's window. Ben's card glides to the new column, glows purple, and a toast shows the time.
4. Add a task in Ben's window with **+**. It appears in Ava's window.
5. Run `bun run sql` in a terminal you have on screen. The card moves in both windows.

Cards can also be moved with the keyboard: focus one, then use the arrow keys. Delete removes it.

## How it works

- `sync.config.ts` puts both tables on the `board` topic, so every change reaches every open tab.
- `worker.ts` has two live queries (`tasks`, `activity`) and four mutations (`add`, `move`, `remove`, `reset`). Each mutation writes the task and an activity row in one transaction.
- `browser.ts` shows each change at once, with optimistic updates, and LiveRow replaces it with the saved result. Cards that moved animate from their old position to their new one.

## Identity

Each tab names its person in the address, and the browser sends it as `X-Demo-User`. Anyone can claim either name. This is fine for a demo board. Use a real login, such as the [Auth0 or Clerk examples](../auth/README.md), before storing anything private. Visitors without a name can watch but not edit. The board holds at most 40 tasks, and **Reset** puts the sample back.

## Hosting

LiveRow runs on Cloudflare Workers, Durable Objects and D1, so the backend can't run on Vercel. To share a public link, deploy the whole example to Cloudflare. It serves the page and the sync endpoints from one Worker:

```sh
npx wrangler d1 create liverow-board      # put the printed database_id in wrangler.json
npx wrangler secret put SYNC_SECRET       # at least 32 random characters
bun ../../packages/cli/index.ts deploy
```
