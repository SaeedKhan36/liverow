import {
  engine,
  makeRoom,
  liveQuery,
  mutation,
  type App,
} from "../../packages/server";
import { topicKey } from "../../packages/core";
import rules from "./soak.rules";
const app: App = {
  rules,
  authenticate: async (r) => ({
    id: r.headers.get("Authorization")?.slice(7) || "guest",
    expires: Date.now() + 86400000,
  }),
  queries: {
    team: liveQuery({
      args: { parse: (v) => v as { team: string } },
      revision: "1",
      topic: ({ team }) => "team:" + topicKey(team),
      template: "team:{team}",
      reads: ["members", "tasks"],
      access: ({ team }, users) => [
        "SELECT principal AS user,'member' AS audience FROM members WHERE team=? AND principal IN (SELECT value FROM json_each(?))",
        team,
        JSON.stringify(users),
      ],
      audiences: {
        member: ({ team }) => [
          "SELECT id,seq FROM tasks WHERE team=? ORDER BY id",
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
