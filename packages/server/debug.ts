import { partName, storeFor, type App, type Env } from "./index";

const escape = (value: unknown) => String(value).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Mount explicitly on an operator-only route. Authorization is required on every request.
export function debugPage<E extends Env>(
  app: App<E>,
  authorize: (request: Request, env: E) => Promise<boolean>,
) {
  return async (request: Request, env: E): Promise<Response> => {
    const headers = {
      "Cache-Control": "no-store",
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    };
    if (!(await authorize(request, env)))
      return new Response("Forbidden", { status: 403, headers });
    if (request.method !== "GET")
      return new Response("Method not allowed", { status: 405, headers: { ...headers, Allow: "GET" } });
    const url = new URL(request.url);
    const topic = url.searchParams.get("topic") ?? "";
    const after = url.searchParams.get("after");
    if (topic.length > 2048 || topic.includes("\0") || (after?.length ?? 0) > 2048)
      return new Response("Invalid topic", { status: 400, headers });
    const db = storeFor(app, env);
    const pending = await db.pending(after);
    let detail = "";
    if (topic) {
      const clock = await db.clock(topic);
      const inspect = async (part: number) => {
        const room = env.ROOMS.get(env.ROOMS.idFromName(partName(topic, part)));
        const response = await room.fetch("https://room/inspect", { signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw Error("Room inspection failed");
        return response.json<{ viewers: number; parts: number[] }>();
      };
      const main = await inspect(0);
      const others = await Promise.all(main.parts.map(inspect));
      const viewers = main.viewers + others.reduce((n, room) => n + room.viewers, 0);
      detail = `<h2>${escape(topic)}</h2><dl><dt>Connected viewers</dt><dd>${viewers}</dd><dt>Version</dt><dd>${clock?.version ?? 0}</dd><dt>Acknowledged</dt><dd>${clock?.acked ?? 0}</dd><dt>Pending</dt><dd>${clock && clock.version > clock.acked ? "Yes" : "No"}</dd></dl><p>Viewer counts include open connections across all remembered rooms, including expired sessions awaiting cleanup. Inspecting a topic wakes its rooms.</p>`;
    }
    const link = (value: string) => `?topic=${encodeURIComponent(value)}`;
    const rows = pending.map((change) => `<tr><td><a href="${escape(link(change.topic))}">${escape(change.topic)}</a></td><td>${change.version}</td></tr>`).join("");
    const next = pending.length === 32 ? `<a href="?after=${encodeURIComponent(pending.at(-1)!.topic)}">Next page</a>` : "";
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>LiveRow diagnostics</title><style>body{font:16px system-ui;max-width:850px;margin:3rem auto;padding:0 1rem}table{width:100%;text-align:left;border-collapse:collapse}td,th{padding:.6rem;border-bottom:1px solid #ccc}input{padding:.5rem;width:65%}button{padding:.5rem}dt{font-weight:bold}dd{margin:0 0 .8rem}a{overflow-wrap:anywhere}</style><h1>LiveRow diagnostics</h1><p>Refresh this page to see current topic versions and connection counts.</p><form><label>Topic <input name="topic" value="${escape(topic)}" maxlength="2048"></label> <button>Inspect</button></form>${detail}<h2>Pending topics</h2><p>Topics waiting for acknowledgement, up to 32 per page.</p><table><thead><tr><th>Topic</th><th>Version</th></tr></thead><tbody>${rows}</tbody></table>${next}</html>`, { headers });
  };
}
