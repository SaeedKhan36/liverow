import {
  engine,
  makeRoom,
  liveQuery,
  type App,
  type Env,
  type Sql,
} from "../../packages/server";
import { neonStore } from "../../packages/neon";
declare const USE_PG: boolean;
type TeamEnv = Env & { HYPERDRIVE: Hyperdrive };
const access = (_: unknown, users: string[]): Sql => [
        USE_PG
          ? `SELECT principal AS "user",'member' AS audience FROM members WHERE team='C' AND principal IN (SELECT jsonb_array_elements_text($1::jsonb))`
          : `SELECT principal AS user,'member' AS audience FROM members WHERE team='C' AND principal IN (SELECT value FROM json_each(?))`,
        JSON.stringify(users),
      ];
const app: App<TeamEnv> = {
  store: USE_PG ? (env) => neonStore(env.HYPERDRIVE) : undefined,
  rules: {
    members: { topics: ["team:{team}"] },
    tasks: { topics: ["team:{team}"] },
  },
  authenticate: async () => ({ id: "reader", expires: Date.now() + 60000 }),
  queries: {
    broken: liveQuery({
      args: { parse: () => ({}) },
      revision: "1",
      topic: () => "team:43",
      template: "team:{team}",
      reads: ["members"],
      access,
      audiences: {
        member: () => ["SELECT id FROM fragile ORDER BY id"],
      },
    }),
    team: liveQuery({
      args: { parse: () => ({}) },
      revision: "1",
      topic: () => "team:43",
      template: "team:{team}",
      reads: ["members", "tasks"],
      access,
      audiences: {
        member: () => ["SELECT title FROM tasks WHERE team='C' ORDER BY id"],
      },
    }),
  },
  mutations: {},
};
export class SyncRoom extends makeRoom(app) {}
export default engine(app);
