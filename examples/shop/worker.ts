import {
  engine,
  makeRoom,
  liveQuery,
  mutation,
  defineApp,
  type Api,
} from "@liverow/server";
import { z } from "zod";
import rules from "./sync.config";
import {
  authenticate,
  login,
  publicAccess,
  type DemoEnv,
} from "../shared/session";
type ShopEnv = DemoEnv & { ORDER_PARTS?: string };
const app = defineApp({
  rules,
  // Splits a busy order across rooms. Set ORDER_PARTS when one needs over 1,200 viewers.
  parts: (topic, env: ShopEnv) =>
    topic.startsWith("order:") ? Number(env.ORDER_PARTS ?? 1) : 1,
  authenticate,
  queries: {
    inventory: liveQuery({
      args: z.object({}).strict(),
      topic: () => "inventory",
      template: "inventory",
      reads: ["products"],
      revision: "1",
      row: {} as { id: number; stock: number },
      access: publicAccess,
      audiences: {
        public: () => ["SELECT id,stock FROM products ORDER BY id LIMIT 200"],
      },
    }),
    order: liveQuery({
      args: z.object({ id: z.number().int().positive() }),
      topic: ({ id }) => "order:" + topicKey(id),
      template: "order:{id}",
      reads: ["orders"],
      revision: "1",
      row: {} as { id: number; status: string },
      access: (_, users) => [
        "SELECT value AS user,'staff' audience FROM json_each(?) WHERE value='editor'",
        JSON.stringify(users),
      ],
      audiences: {
        staff: ({ id }) => ["SELECT id,status FROM orders WHERE id=?", id],
      },
    }),
  },
  mutations: {
    stock: mutation({
      args: z.object({
        id: z.number().int().positive(),
        stock: z.number().int().nonnegative(),
      }),
      build: ({ id, stock }, u) => ({
        guards: [["SELECT ?=?", u.id, "editor"]],
        writes: [
          [
            "INSERT INTO products VALUES(?,?) ON CONFLICT(id) DO UPDATE SET stock=excluded.stock",
            id,
            stock,
          ],
        ],
        result: { id, stock },
      }),
    }),
    orderStatus: mutation({
      args: z.object({
        id: z.number().int().positive(),
        status: z.enum(["received", "shipped"]),
      }),
      build: ({ id, status }, u) => ({
        guards: [["SELECT ?=?", u.id, "editor"]],
        writes: [
          [
            "INSERT INTO orders VALUES(?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status",
            id,
            status,
          ],
        ],
        result: { id, status },
      }),
    }),
  },
});
export type ShopApi = Api<typeof app>;
import { topicKey } from "@liverow/core";
const api = engine(app);
export class SyncRoom extends makeRoom(app) {}
export default {
  ...api,
  fetch(r: Request, e: DemoEnv, c: ExecutionContext) {
    const p = new URL(r.url).pathname;
    return p === "/login"
      ? login(r, e)
      : p.startsWith("/sync/")
        ? api.fetch(r, e, c)
        : e.ASSETS.fetch(r);
  },
};
