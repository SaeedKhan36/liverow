import {
  engine,
  makeRoom,
  liveQuery,
  mutation,
  type App,
} from "@liverow/server";
import { topicKey } from "@liverow/core";
import { z } from "zod";
import rules from "./sync.config";
import { authenticate, login, sign, type DemoEnv } from "../shared/session";
type CourseEnv = DemoEnv & { VIDEOS: R2Bucket };
const app: App<CourseEnv> = {
  rules,
  authenticate,
  queries: {
    lectures: liveQuery({
      args: z.object({ courseId: z.string().min(1).max(80) }),
      topic: (a) => "course:" + topicKey(a.courseId),
      template: "course:{course_id}",
      reads: ["lectures", "videos", "enrollments"],
      revision: "1",
      access: (a, users) => [
        `SELECT value user,CASE WHEN value='editor' THEN 'staff' ELSE 'public' END audience,
 CASE WHEN value='editor' OR ?='intro' THEN NULL ELSE e.expires END expires
 FROM json_each(?) LEFT JOIN enrollments e ON e.user_id=value AND e.course_id=?
 WHERE value='editor' OR ?='intro' OR (value!='guest' AND e.expires>unixepoch('subsec')*1000)`,
        a.courseId,
        JSON.stringify(users),
        a.courseId,
        a.courseId,
      ],
      audiences: {
        staff: (a) => [
          "SELECT l.id,l.title,v.state FROM lectures l JOIN videos v ON v.id=l.id WHERE l.course_id=? ORDER BY l.id LIMIT 200",
          a.courseId,
        ],
        public: (a) => [
          "SELECT l.id,l.title FROM lectures l JOIN videos v ON v.id=l.id WHERE l.course_id=? AND v.state='published' ORDER BY l.id LIMIT 200",
          a.courseId,
        ],
      },
    }),
  },
  mutations: {
    enroll: mutation({
      args: z.object({
        courseId: z.string(),
        expires: z.number().int().nonnegative(),
      }),
      build: ({ courseId, expires }, u) => ({
        guards: [["SELECT ?=?", u.id, "editor"]],
        writes: [
          [
            "INSERT INTO enrollments(id,course_id,user_id,expires) VALUES(?,?,'student',?) ON CONFLICT(id) DO UPDATE SET expires=excluded.expires",
            courseId,
            courseId,
            expires,
          ],
        ],
        result: { courseId },
      }),
    }),
    draft: mutation({
      args: z.object({
        courseId: z.string().min(1).max(80),
        title: z.string().min(1).max(200),
      }),
      build: ({ courseId, title }, u) => {
        const id = crypto.randomUUID();
        return {
          guards: [["SELECT ?=?", u.id, "editor"]],
          writes: [
            [
              "INSERT INTO courses(id,title) VALUES(?,?) ON CONFLICT DO NOTHING",
              courseId,
              courseId,
            ],
            ["INSERT INTO lectures VALUES(?,?,?)", id, courseId, title],
            [
              "INSERT INTO videos(id,course_id,state) VALUES(?,?,'draft')",
              id,
              courseId,
            ],
          ],
          result: { id },
        };
      },
    }),
    publish: mutation({
      args: z.object({ id: z.uuid() }),
      build: ({ id }, u) => ({
        guards: [
          [
            "SELECT ?='editor' AND EXISTS(SELECT 1 FROM videos WHERE id=? AND state='ready')",
            u.id,
            id,
          ],
        ],
        writes: [["UPDATE videos SET state='published' WHERE id=?", id]],
        result: { id },
      }),
    }),
  },
};
const api = engine(app);
export class SyncRoom extends makeRoom(app) {}
export default {
  ...api,
  async fetch(r: Request, e: CourseEnv, c: ExecutionContext) {
    const url = new URL(r.url),
      p = url.pathname;
    if (p === "/login") return login(r, e);
    if (p.startsWith("/sync/")) return api.fetch(r, e, c);
    const match = /^\/(upload|playback|media)\/([0-9a-f-]{36})$/.exec(p);
    if (!match) return e.ASSETS.fetch(r);
    const [, action, id] = match,
      db = e.DB.withSession("first-primary");
    const state = await db
      .prepare("SELECT state FROM videos WHERE id=?")
      .bind(id)
      .first<string>("state");
    if (action === "upload" && r.method === "PUT") {
      if (
        (await authenticate(r, e)).id !== "editor" ||
        r.headers.get("Origin") !== url.origin ||
        state !== "draft" ||
        !r.body
      )
        return new Response("Denied", { status: 403 });
      const stored = await e.VIDEOS.put(id, r.body, {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: "application/octet-stream" },
      });
      if (!stored && !(await e.VIDEOS.head(id)))
        return new Response("Upload incomplete", { status: 409 });
      const changed = await db
        .prepare("UPDATE videos SET state='ready' WHERE id=? AND state='draft'")
        .bind(id)
        .run();
      if (!changed.meta.changes) {
        if (
          !(await db
            .prepare(
              "SELECT id FROM videos WHERE id=? AND state IN ('ready','published')",
            )
            .bind(id)
            .first())
        )
          await e.VIDEOS.delete(id);
        return new Response("State changed", { status: 409 });
      }
      return new Response(null, { status: 204 });
    }
    if (state !== "published" || r.method !== "GET")
      return new Response("Unavailable", { status: 404 });
    if (action === "playback") {
      const u = await authenticate(r, e);
      const allowed = await db
        .prepare(
          "SELECT 1 FROM videos v WHERE v.id=? AND (v.course_id='intro' OR ?='editor' OR EXISTS(SELECT 1 FROM enrollments e WHERE e.course_id=v.course_id AND e.user_id=? AND e.expires>?))",
        )
        .bind(id, u.id, u.id, Date.now())
        .first();
      if (!allowed) return new Response("Denied", { status: 403 });
      const until = Date.now() + 60000;
      return Response.json(
        {
          url: `/media/${id}?until=${until}&sig=${await sign(e.SYNC_SECRET, id + ":" + until)}`,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (
      action !== "media" ||
      Number(url.searchParams.get("until")) <= Date.now() ||
      url.searchParams.get("sig") !==
        (await sign(e.SYNC_SECRET, id + ":" + url.searchParams.get("until")))
    )
      return new Response("Expired", { status: 403 });
    const asset = await e.VIDEOS.get(id);
    return new Response(asset?.body, {
      status: asset ? 200 : 404,
      headers: {
        "Content-Type": "video/mp4",
        "Cache-Control": "private,no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
  async scheduled(
    event: ScheduledController,
    e: CourseEnv,
    ctx: ExecutionContext,
  ) {
    await api.scheduled(event, e, ctx);
    const { results } = await e.DB.prepare(
      "SELECT id FROM videos WHERE state!='published' AND created_at<unixepoch()-86400 LIMIT 50",
    ).all<{ id: string }>();
    for (const { id } of results) {
      const claimed = await e.DB.prepare(
        "UPDATE videos SET state='deleting' WHERE state!='published' AND id=?",
      )
        .bind(id)
        .run();
      if (claimed.meta.changes) {
        await e.VIDEOS.delete(id);
        await e.DB.prepare(
          "DELETE FROM lectures WHERE id=? AND EXISTS(SELECT 1 FROM videos WHERE id=? AND state='deleting')",
        )
          .bind(id, id)
          .run();
      }
    }
  },
};
