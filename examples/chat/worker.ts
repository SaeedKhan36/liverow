import {
  defineApp,
  engine,
  jwtLogin,
  liveQuery,
  makeRoom,
  mutation,
  type Api,
  type Env,
} from "@liverow/server";
import { topicKey } from "@liverow/core";
import { audience, issuer } from "./identity";
import rules from "./sync.config";

// LOGIN_KEYS is your login provider's public key set.
type ChatEnv = Env & { LOGIN_KEYS: string };
const pageSize = 20;
type Message = { id: number; author: string; text: string };
const text = (v: unknown, name: string, max: number) => {
  const value = (v as Record<string, unknown> | null)?.[name];
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw Error("Invalid " + name);
  return value;
};
const app = defineApp({
  rules,
  authenticate: (request: Request, env: ChatEnv) =>
    jwtLogin({ issuer, audience, keys: JSON.parse(env.LOGIN_KEYS) })(request),
  queries: {
    // Newest first. Each page starts below the last message of the one before it.
    messages: liveQuery({
      args: {
        parse: (v) => {
          const before = (v as { before?: unknown }).before ?? null;
          if (before !== null && !Number.isSafeInteger(before))
            throw Error("Invalid before");
          return {
            channel: text(v, "channel", 50),
            before: before as number | null,
          };
        },
      },
      row: {} as Message,
      revision: "1",
      template: "channel:{channel}",
      topic: ({ channel }) => "channel:" + topicKey(channel),
      reads: ["messages", "members"],
      access: ({ channel }, users) => [
        "SELECT user,'member' AS audience FROM members WHERE channel=? AND user IN (SELECT value FROM json_each(?))",
        channel,
        JSON.stringify(users),
      ],
      audiences: {
        member: ({ channel, before }) => [
          "SELECT id,author,text FROM messages WHERE channel=? AND id<COALESCE(?,9007199254740991) ORDER BY id DESC LIMIT " +
            pageSize,
          channel,
          before,
        ],
      },
    }),
  },
  mutations: {
    send: mutation({
      args: {
        parse: (v) => ({
          channel: text(v, "channel", 50),
          text: text(v, "text", 500),
        }),
      },
      build: ({ channel, text }, user) => ({
        guards: [
          [
            "SELECT EXISTS(SELECT 1 FROM members WHERE channel=? AND user=?)",
            channel,
            user.id,
          ],
        ],
        writes: [
          [
            "INSERT INTO messages(channel,author,text) VALUES(?,?,?)",
            channel,
            user.id,
            text,
          ],
        ],
        result: {},
      }),
    }),
  },
});
export type ChatApi = Api<typeof app>;
export class SyncRoom extends makeRoom(app) {}
export default engine(app);
