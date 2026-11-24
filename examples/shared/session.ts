import type { Env, User } from "@liverow/server";
export type DemoEnv = Env & {
  DB: D1Database;
  DEMO_PASSWORD?: string;
  STUDENT_PASSWORD?: string;
  ASSETS: Fetcher;
};
export async function sign(secret: string, text: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return [
    ...new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)),
    ),
  ]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
export async function authenticate(r: Request, env: DemoEnv): Promise<User> {
  const value = r.headers.get("Cookie")?.match(/(?:^|; )demo=([^;]+)/)?.[1];
  if (value) {
    const [id, expires, signature] = value.split(".");
    if (
      ["editor", "student"].includes(id) &&
      Number(expires) > Date.now() &&
      signature === (await sign(env.SYNC_SECRET, id + ":" + expires))
    )
      return { id, expires: Number(expires) };
  }
  return { id: "guest", expires: Date.now() + 3600000 };
}
export async function login(r: Request, env: DemoEnv) {
  if (r.method !== "POST" || r.headers.get("Origin") !== new URL(r.url).origin)
    return new Response("Denied", { status: 403 });
  const password = await r.text();
  const id =
    password && password === env.DEMO_PASSWORD
      ? "editor"
      : password && password === env.STUDENT_PASSWORD
        ? "student"
        : null;
  if (!id) return new Response("Denied", { status: 403 });
  const expires = Date.now() + 3600000;
  return new Response(null, {
    status: 204,
    headers: {
      "Set-Cookie": `demo=${id}.${expires}.${await sign(env.SYNC_SECRET, id + ":" + expires)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600${new URL(r.url).protocol === "https:" ? "; Secure" : ""}`,
    },
  });
}
export const publicAccess = (_: unknown, users: string[]): [string, string] => [
  "SELECT value AS user,'public' audience FROM json_each(?)",
  JSON.stringify(users),
];
