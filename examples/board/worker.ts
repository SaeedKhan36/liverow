import {
  defineApp,
  engine,
  liveQuery,
  makeRoom,
  mutation,
  type Api,
  type User,
} from "@liverow/server";
import { z } from "zod";
import rules from "./sync.config";

export const people = ["ava", "ben"] as const;
export const statuses = ["backlog", "doing", "review", "done"] as const;
export type Status = (typeof statuses)[number];
export type Task = {
  id: number;
  title: string;
  status: Status;
  rank: number;
  by: string;
  at: number;
};
export type Activity = {
  id: number;
  actor: string;
  verb: "added" | "moved" | "removed" | "reset";
  title: string | null;
  detail: string | null;
  task_id: number | null;
  at: number;
};

// Demo identity: each tab says who it is. Anyone can claim either name, so
// use a real login (see examples/auth) before the board holds anything private.
async function authenticate(request: Request): Promise<User> {
  const id = request.headers.get("X-Demo-User") ?? "";
  return {
    id: (people as readonly string[]).includes(id) ? id : "guest",
    expires: Date.now() + 3_600_000,
  };
}

const everyone = (_: unknown, users: string[]): [string, string] => [
  "SELECT value AS user,'team' audience FROM json_each(?)",
  JSON.stringify(users),
];
const member = (u: User): [string, string] => [
  "SELECT ? IN ('ava','ben')",
  u.id,
];
const exists = (id: number): [string, number] => [
  "SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?)",
  id,
];
const taskId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const status = z.enum(statuses);
const rank = z.number().finite();

const app = defineApp({
  rules,
  authenticate,
  queries: {
    tasks: liveQuery({
      args: z.object({}).strict(),
      topic: () => "board",
      template: "board",
      reads: ["tasks"],
      revision: "1",
      row: {} as Task,
      access: everyone,
      audiences: {
        team: () => [
          "SELECT id,title,status,rank,updated_by AS by,updated_at AS at FROM tasks ORDER BY rank,id LIMIT 60",
        ],
      },
    }),
    activity: liveQuery({
      args: z.object({}).strict(),
      topic: () => "board",
      template: "board",
      reads: ["activity"],
      revision: "1",
      row: {} as Activity,
      access: everyone,
      audiences: {
        team: () => [
          "SELECT id,actor,verb,title,detail,task_id,at FROM activity ORDER BY id DESC LIMIT 12",
        ],
      },
    }),
  },
  mutations: {
    // The browser picks the ID so its instant copy and the saved row are the same card.
    add: mutation({
      args: z.object({
        id: taskId,
        title: z.string().trim().min(1).max(80),
        status,
        rank,
      }),
      build: ({ id, title, status, rank }, u) => {
        const now = Date.now();
        return {
          guards: [member(u), ["SELECT (SELECT count(*) FROM tasks)<40"]],
          writes: [
            [
              "INSERT INTO tasks VALUES(?,?,?,?,?,?)",
              id,
              title,
              status,
              rank,
              u.id,
              now,
            ],
            [
              "INSERT INTO activity(actor,verb,title,detail,task_id,at) VALUES(?,'added',?,?,?,?)",
              u.id,
              title,
              status,
              id,
              now,
            ],
          ],
          result: { id },
        };
      },
    }),
    move: mutation({
      args: z.object({ id: taskId, status, rank }),
      build: ({ id, status, rank }, u) => {
        const now = Date.now();
        return {
          guards: [member(u), exists(id)],
          writes: [
            // Logged only when the card changes column, before the update changes it.
            [
              "INSERT INTO activity(actor,verb,title,detail,task_id,at) SELECT ?,'moved',title,?,id,? FROM tasks WHERE id=? AND status<>?",
              u.id,
              status,
              now,
              id,
              status,
            ],
            [
              "UPDATE tasks SET status=?,rank=?,updated_by=?,updated_at=? WHERE id=?",
              status,
              rank,
              u.id,
              now,
              id,
            ],
          ],
          result: { id },
        };
      },
    }),
    remove: mutation({
      args: z.object({ id: taskId }),
      build: ({ id }, u) => {
        const now = Date.now();
        return {
          guards: [member(u), exists(id)],
          writes: [
            [
              "INSERT INTO activity(actor,verb,title,task_id,at) SELECT ?,'removed',title,id,? FROM tasks WHERE id=?",
              u.id,
              now,
              id,
            ],
            ["DELETE FROM tasks WHERE id=?", id],
          ],
          result: { id },
        };
      },
    }),
    reset: mutation({
      args: z.object({}).strict(),
      build: (_, u) => {
        const now = Date.now();
        return {
          guards: [member(u)],
          writes: [
            ["DELETE FROM tasks"],
            [
              "INSERT INTO tasks SELECT id,title,status,rank,updated_by,? FROM seed_tasks",
              now,
            ],
            [
              "INSERT INTO activity(actor,verb,at) VALUES(?,'reset',?)",
              u.id,
              now,
            ],
            ["DELETE FROM activity WHERE id<=(SELECT MAX(id) FROM activity)-40"],
          ],
          result: {},
        };
      },
    }),
  },
});
export type BoardApi = Api<typeof app>;
export class SyncRoom extends makeRoom(app) {}
export default engine(app);
