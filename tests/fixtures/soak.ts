import {
  engine,
  makeRoom,
  liveQuery,
  mutation,
  type App,
  type Env,
} from "../../packages/server";
import { topicKey } from "../../packages/core";
import { neonStore } from "../../packages/neon";
import rules from "./soak.rules";
declare const USE_PG: boolean;
type SoakEnv = Env & { HYPERDRIVE: Hyperdrive };
const p = (n: number) => (USE_PG ? "$" + n : "?");
const app: App<SoakEnv> = {
  rules,
  socketsPerUser: 8,
  store: USE_PG ? (env) => neonStore(env.HYPERDRIVE) : undefined,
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
export default engine(app);
