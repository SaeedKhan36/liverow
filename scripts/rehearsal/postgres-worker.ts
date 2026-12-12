import { timingSafeEqual } from "node:crypto";
import {
  defineApp,
  engine,
  liveQuery,
  makeRoom,
  mutation,
  type Env,
} from "../../packages/server";
import { topicKey } from "../../packages/core";
import { postgresStore } from "../../packages/postgres";
import { rules } from "./postgres-schema";

type RehearsalEnv = Env & { HYPERDRIVE: Hyperdrive; REHEARSAL_TOKEN: string };
const utf8 = new TextEncoder();
const entry = {
  parse(input: unknown) {
    const id = (input as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
      throw Error("Expected a rehearsal UUID");
    return { id };
  },
};

const app = defineApp({
  rules,
  store: (env: RehearsalEnv) => postgresStore(env.HYPERDRIVE),
  authenticate: async (request, env) => {
    const token = env.REHEARSAL_TOKEN;
    const supplied = utf8.encode(request.headers.get("Authorization") ?? "");
    if (token?.length >= 32) {
      for (const id of ["writer", "reader"]) {
        const expected = utf8.encode(`Bearer ${token}.${id}`);
        if (expected.length === supplied.length && timingSafeEqual(supplied, expected))
          return { id, expires: Date.now() + 15 * 60 * 1000 };
      }
    }
    return { id: "", expires: 0 };
  },
  queries: {
    entry: liveQuery({
      args: entry,
      template: "rehearsal:{id}",
      topic: ({ id }) => "rehearsal:" + topicKey(id),
      reads: ["liverow_rehearsal"],
      revision: "1",
      access: ({ id }, users) => [
        `SELECT principal AS "user", 'visible' AS audience
         FROM liverow_rehearsal CROSS JOIN jsonb_array_elements_text($2::jsonb) AS principal
         WHERE id=$1 AND (principal='writer' OR (principal='reader' AND reader))`,
        id,
        JSON.stringify(users),
      ],
      audiences: {
        visible: ({ id }) => ["SELECT value FROM liverow_rehearsal WHERE id=$1", id],
      },
    }),
  },
  mutations: {
    advance: mutation({
      args: {
        parse(input) {
          const { id } = entry.parse(input);
          const rollback = (input as { rollback?: unknown }).rollback;
          if (typeof rollback !== "boolean") throw Error("Expected rollback flag");
          return { id, rollback };
        },
      },
      build: ({ id, rollback }, user) => ({
        guards: [["SELECT $1::text='writer' AND EXISTS (SELECT 1 FROM liverow_rehearsal WHERE id=$2)", user.id, id]],
        writes: [
          ["UPDATE liverow_rehearsal SET value=value+1 WHERE id=$1", id],
          // The second update fails the table's CHECK, exercising rollback of the first.
          ...(rollback ? [["UPDATE liverow_rehearsal SET value=-1 WHERE id=$1", id] as [string, string]] : []),
        ],
        result: { id },
      }),
    }),
  },
});

export class SyncRoom extends makeRoom(app) {}
export default engine(app);
