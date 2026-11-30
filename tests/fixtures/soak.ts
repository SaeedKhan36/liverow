import {
  engine,
  makeRoom,
  liveQuery,
  mutation,
  type App,
  type Env,
  type FailureEvent,
} from "../../packages/server";
import { topicKey } from "../../packages/core";
import { postgresStore } from "../../packages/postgres";
import rules from "./soak.rules";
declare const USE_PG: boolean;
declare const CAP: number;
type SoakEnv = Env & { HYPERDRIVE: Hyperdrive; PARTS?: string };
const p = (n: number) => (USE_PG ? "$" + n : "?");
const alerts: FailureEvent[] = [];
const app: App<SoakEnv> = {
  onFailure: async (failure) => {
    alerts.push(failure);
    throw Error("A broken alert");
  },
  rules,
  // Set by the attack tests. The random-failure test leaves it unset.
  socketsPerUser: CAP || undefined,
  // One busy topic and two ordinary ones.
  parts: (topic, env) => (topic === "team:41" ? Number(env.PARTS ?? 3) : 1),
  store: USE_PG ? (env) => postgresStore(env.HYPERDRIVE) : undefined,
  authenticate: async (r) => ({
    id: r.headers.get("Authorization")?.slice(7) || "guest",
    expires: Date.now() + 86400000,
  }),
  queries: {
    team: liveQuery({
      args: {
        parse: (v) => {
          const team = (v as { team?: unknown }).team;
          if (typeof team !== "string") throw Error("Expected a team");
          return { team };
        },
      },
      revision: "1",
      topic: ({ team }) => "team:" + topicKey(team),
      template: "team:{team}",
      reads: ["members", "tasks"],
      access: ({ team }, users) => [
        `SELECT principal AS "user",'member' AS audience FROM members WHERE team=${p(1)} AND principal IN (${USE_PG ? "SELECT jsonb_array_elements_text($2::jsonb)" : "SELECT value FROM json_each(?)"})`,
        team,
        JSON.stringify(users),
      ],
      audiences: {
        member: ({ team }) => [
          `SELECT id,seq FROM tasks WHERE team=${p(1)} ORDER BY id`,
          team,
        ],
      },
    }),
  },
  mutations: {
    // Allowed only for members, so a viewer's save can be refused while it is already on screen.
    put: mutation({
      args: {
        parse: (v) => v as { id: number; team: string; seq: number },
      },
      build: ({ id, team, seq }, user) => ({
        guards: [
          [
            `SELECT EXISTS(SELECT 1 FROM members WHERE team=${p(1)} AND principal=${p(2)})`,
            team,
            user.id,
          ],
        ],
        writes: [
          [
            `INSERT INTO tasks VALUES(${p(1)},${p(2)},${p(3)}) ON CONFLICT(id) DO UPDATE SET team=excluded.team,seq=excluded.seq`,
            id,
            team,
            seq,
          ],
        ],
        result: { id },
      }),
    }),
    sql: mutation({
      args: { parse: (v) => v as { statement: string } },
      build: ({ statement }) => ({
        guards: [],
        writes: [[statement]],
        result: {},
      }),
    }),
  },
};
export class SyncRoom extends makeRoom(app) {}
const api = engine(app);
export default {
  ...api,
  fetch: (r: Request, env: SoakEnv, ctx: ExecutionContext) =>
    new URL(r.url).pathname === "/alerts"
      ? Response.json(alerts)
      : api.fetch(r, env, ctx),
};
