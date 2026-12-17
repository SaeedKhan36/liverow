import {
  defineApp,
  engine,
  liveQuery,
  makeRoom,
  mutation,
  type Api,
  type Env,
  type User,
} from "@liverow/server";
import { topicKey } from "@liverow/core";
import { z } from "zod";
import rules from "./sync.config";

// The public demo behind the website. Each visitor gets a private board, named by
// an unguessable ID in the link. Knowing the link is the only way in, so these
// boards must never hold anything private.

export const people = ["ava", "ben"] as const;
export const statuses = ["backlog", "doing", "review", "done"] as const;
export type Status = (typeof statuses)[number];
export type Task = { id: number; title: string; status: Status; rank: number; by: string; at: number };
export type Activity = {
  id: number;
  actor: string;
  verb: "added" | "moved" | "removed" | "reset";
  title: string | null;
  detail: string | null;
  task_id: number | null;
  at: number;
};

type Limit = { limit(input: { key: string }): Promise<{ success: boolean }> };
type SiteEnv = Env & { DB: D1Database; LIMIT_API?: Limit };

export const BOARD_ID = /^[A-Za-z0-9_-]{22}$/;
const MAX_BOARDS = 20_000;
const MAX_TASKS = 40;
const IDLE_MS = 24 * 3_600_000;

async function authenticate(request: Request): Promise<User> {
  const id = request.headers.get("X-Demo-User") ?? "";
  return { id: (people as readonly string[]).includes(id) ? id : "guest", expires: Date.now() + 3_600_000 };
}

const board = z.string().regex(BOARD_ID);
const taskId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const status = z.enum(statuses);
const rank = z.number().finite();
const everyone = (_: unknown, users: string[]): [string, string] => [
  "SELECT value AS user,'team' audience FROM json_each(?)",
  JSON.stringify(users),
];
const member = (u: User): [string, string] => ["SELECT ? IN ('ava','ben')", u.id];
const live = (b: string): [string, string] => ["SELECT EXISTS(SELECT 1 FROM boards WHERE id=?)", b];
const exists = (b: string, id: number): [string, string, number] => [
  "SELECT EXISTS(SELECT 1 FROM tasks WHERE board=? AND id=?)",
  b,
  id,
];
const touch = (b: string, now: number): [string, number, string] => [
  "UPDATE boards SET touched_at=? WHERE id=?",
  now,
  b,
];

const app = defineApp({
  rules,
  authenticate,
  queries: {
    tasks: liveQuery({
      args: z.object({ board }).strict(),
      topic: ({ board }) => "board:" + topicKey(board),
      template: "board:{board}",
      reads: ["tasks"],
      revision: "1",
      row: {} as Task,
      access: everyone,
      audiences: {
        team: ({ board }) => [
          "SELECT id,title,status,rank,updated_by AS by,updated_at AS at FROM tasks WHERE board=? ORDER BY rank,id LIMIT 60",
          board,
        ],
      },
    }),
    activity: liveQuery({
      args: z.object({ board }).strict(),
      topic: ({ board }) => "board:" + topicKey(board),
      template: "board:{board}",
      reads: ["activity"],
      revision: "1",
      row: {} as Activity,
      access: everyone,
      audiences: {
        team: ({ board }) => [
          "SELECT id,actor,verb,title,detail,task_id,at FROM activity WHERE board=? ORDER BY id DESC LIMIT 12",
          board,
        ],
      },
    }),
  },
  mutations: {
    // The browser picks the ID so its instant copy and the saved row are the same card.
    add: mutation({
      args: z.object({ board, id: taskId, title: z.string().trim().min(1).max(80), status, rank }),
      build: ({ board, id, title, status, rank }, u) => {
        const now = Date.now();
        return {
          guards: [member(u), live(board), ["SELECT (SELECT count(*) FROM tasks WHERE board=?)<?", board, MAX_TASKS]],
          writes: [
            ["INSERT INTO tasks VALUES(?,?,?,?,?,?,?)", board, id, title, status, rank, u.id, now],
            [
              "INSERT INTO activity(board,actor,verb,title,detail,task_id,at) VALUES(?,?,'added',?,?,?,?)",
              board,
              u.id,
              title,
              status,
              id,
              now,
            ],
            touch(board, now),
          ],
          result: { id },
        };
      },
    }),
    move: mutation({
      args: z.object({ board, id: taskId, status, rank }),
      build: ({ board, id, status, rank }, u) => {
        const now = Date.now();
        return {
          guards: [member(u), exists(board, id)],
          writes: [
            // Logged only when the card changes column, before the update changes it.
            [
              "INSERT INTO activity(board,actor,verb,title,detail,task_id,at) SELECT board,?,'moved',title,?,id,? FROM tasks WHERE board=? AND id=? AND status<>?",
              u.id,
              status,
              now,
              board,
              id,
              status,
            ],
            [
              "UPDATE tasks SET status=?,rank=?,updated_by=?,updated_at=? WHERE board=? AND id=?",
              status,
              rank,
              u.id,
              now,
              board,
              id,
            ],
            touch(board, now),
          ],
          result: { id },
        };
      },
    }),
    remove: mutation({
      args: z.object({ board, id: taskId }),
      build: ({ board, id }, u) => {
        const now = Date.now();
        return {
          guards: [member(u), exists(board, id)],
          writes: [
            [
              "INSERT INTO activity(board,actor,verb,title,task_id,at) SELECT board,?,'removed',title,id,? FROM tasks WHERE board=? AND id=?",
              u.id,
              now,
              board,
              id,
            ],
            ["DELETE FROM tasks WHERE board=? AND id=?", board, id],
            touch(board, now),
          ],
          result: { id },
        };
      },
    }),
    reset: mutation({
      args: z.object({ board }).strict(),
      build: ({ board }, u) => {
        const now = Date.now();
        return {
          guards: [member(u), live(board)],
          writes: [
            ["DELETE FROM tasks WHERE board=?", board],
            ["INSERT INTO tasks SELECT ?,id,title,status,rank,updated_by,? FROM seed_tasks", board, now],
            ["INSERT INTO activity(board,actor,verb,at) VALUES(?,?,'reset',?)", board, u.id, now],
            [
              "DELETE FROM activity WHERE board=? AND id<=(SELECT MAX(id) FROM activity WHERE board=?)-40",
              board,
              board,
            ],
            touch(board, now),
          ],
          result: {},
        };
      },
    }),
  },
});
export type BoardApi = Api<typeof app>;
export class SyncRoom extends makeRoom(app) {}
const sync = engine(app);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

async function boardFrom(request: Request) {
  if (request.method !== "POST") return null;
  // Same-origin only: these endpoints are for the site's own pages.
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return null;
  try {
    const { board } = (await request.json()) as { board?: unknown };
    return typeof board === "string" && BOARD_ID.test(board) ? board : null;
  } catch {
    return null;
  }
}

// Creates the board on first visit, with the sample tasks, or marks it as used.
// A board that expired comes back fresh under the same link.
async function ensure(env: SiteEnv, id: string) {
  const now = Date.now();
  const [, , , found] = await env.DB.batch<{ ok: number }>([
    env.DB.prepare(
      "INSERT OR IGNORE INTO boards(id,created_at,touched_at) SELECT ?1,?2,?2 WHERE (SELECT count(*) FROM boards)<?3",
    ).bind(id, now, MAX_BOARDS),
    env.DB.prepare(
      `INSERT INTO tasks SELECT ?1,id,title,status,rank,updated_by,?2 FROM seed_tasks
       WHERE EXISTS(SELECT 1 FROM boards WHERE id=?1 AND created_at=?2)
       AND NOT EXISTS(SELECT 1 FROM tasks WHERE board=?1)`,
    ).bind(id, now),
    env.DB.prepare("UPDATE boards SET touched_at=?2 WHERE id=?1").bind(id, now),
    env.DB.prepare("SELECT EXISTS(SELECT 1 FROM boards WHERE id=?) AS ok").bind(id),
  ]);
  return found.results[0]?.ok === 1;
}

// Moves one card straight in D1, outside the app, the way a console or another
// service would. No room is told, so the minute check has to find it.
async function sqlEdit(env: SiteEnv, id: string) {
  const now = Date.now();
  const result = await env.DB.prepare(
    `UPDATE tasks SET status='done',
       rank=(SELECT COALESCE(MIN(rank),2048) FROM tasks WHERE board=?1 AND status='done')-1024,
       updated_by='sql', updated_at=?2
     WHERE board=?1 AND id=(SELECT id FROM tasks WHERE board=?1 AND status<>'done'
       ORDER BY CASE status WHEN 'review' THEN 0 WHEN 'doing' THEN 1 ELSE 2 END, rank LIMIT 1)
     RETURNING title`,
  )
    .bind(id, now)
    .first<{ title: string }>();
  return result?.title ?? null;
}

// Removes boards nobody has used for a day, a few hundred at a time so the
// minute check keeps up with the deletions it has to deliver.
async function expire(env: SiteEnv) {
  const before = Date.now() - IDLE_MS;
  const stale = "SELECT id FROM boards WHERE touched_at<?1 ORDER BY touched_at LIMIT 200";
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM tasks WHERE board IN (${stale})`).bind(before),
    env.DB.prepare(`DELETE FROM activity WHERE board IN (${stale})`).bind(before),
    env.DB.prepare(`DELETE FROM boards WHERE id IN (${stale})`).bind(before),
  ]);
}

export default {
  async fetch(request: Request, env: SiteEnv, ctx: ExecutionContext) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) return sync.fetch(request, env, ctx);
    if (pathname !== "/api/board" && pathname !== "/api/sql") return json({ error: "not_found" }, 404);
    const key = request.headers.get("CF-Connecting-IP") ?? "local";
    if (env.LIMIT_API && !(await env.LIMIT_API.limit({ key: pathname + ":" + key })).success)
      return json({ error: "Too many requests. Wait a minute and try again." }, 429);
    const id = await boardFrom(request);
    if (!id) return json({ error: "bad_request" }, 400);
    if (pathname === "/api/board")
      return (await ensure(env, id))
        ? json({ ok: true })
        : json({ error: "The demo is full right now. Try again in a few minutes." }, 503);
    const title = await sqlEdit(env, id);
    return title ? json({ title }) : json({ error: "Every card is already in Done. Press Reset first." }, 409);
  },
  async scheduled(controller: ScheduledController, env: SiteEnv, ctx: ExecutionContext) {
    // Expire first, so the same run starts delivering the deletions.
    await expire(env).catch((error) => console.error("site.expire_failed", error));
    return sync.scheduled(controller, env, ctx);
  },
} satisfies ExportedHandler<SiteEnv>;
