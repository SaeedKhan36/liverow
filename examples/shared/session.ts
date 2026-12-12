import type { Env, User } from "@liverow/server";
export type DemoEnv = Env & {
  DB: D1Database;
  DEMO_PASSWORD?: string;
  STUDENT_PASSWORD?: string;
  ASSETS: Fetcher;
};
const encoder = new TextEncoder();
// Cloudflare Workers extends the standard SubtleCrypto interface.
const subtle = crypto.subtle as SubtleCrypto & {
  timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean;
};
const signingKey = (secret: string, use: "sign" | "verify") =>
  crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [use],
  );
export async function sign(secret: string, text: string) {
  const key = await signingKey(secret, "sign");
  return [
    ...new Uint8Array(
      await crypto.subtle.sign("HMAC", key, encoder.encode(text)),
    ),
  ]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
export async function verifySignature(
  secret: string,
  text: string,
  signature: string | null | undefined,
) {
  if (!signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const bytes = Uint8Array.from(signature.match(/../g)!, (hex) => parseInt(hex, 16));
  return crypto.subtle.verify(
    "HMAC",
    await signingKey(secret, "verify"),
    bytes,
    encoder.encode(text),
  );
}

export async function authenticate(r: Request, env: DemoEnv): Promise<User> {
  const value = r.headers.get("Cookie")?.match(/(?:^|; )demo=([^;]+)/)?.[1];
  if (value) {
    const [id, expires, signature] = value.split(".");
    if (
      ["editor", "student"].includes(id) &&
      Number(expires) > Date.now() &&
      await verifySignature(env.SYNC_SECRET, id + ":" + expires, signature)
    )
      return { id, expires: Number(expires) };
  }
  return { id: "guest", expires: Date.now() + 3600000 };
}

async function readPassword(r: Request) {
  const reader = r.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let bytes = 0;
  let value = "";
  for (;;) {
    const part = await reader.read();
    if (part.done) return value + decoder.decode();
    bytes += part.value.byteLength;
    if (bytes > 4096) {
      await reader.cancel();
      return null;
    }
    value += decoder.decode(part.value, { stream: true });
  }
}

export async function login(r: Request, env: DemoEnv) {
  if (r.method !== "POST" || r.headers.get("Origin") !== new URL(r.url).origin)
    return new Response("Denied", { status: 403 });
  if (
    env.SYNC_RATE_LIMIT &&
    !(await env.SYNC_RATE_LIMIT.limit({ key: r.headers.get("CF-Connecting-IP") ?? "local" })).success
  )
    return new Response("Too many attempts", { status: 429 });
  const password = await readPassword(r);
  if (password === null) return new Response("Password is too large", { status: 413 });
  if (!password) return new Response("Denied", { status: 403 });
  const presented = await crypto.subtle.digest("SHA-256", encoder.encode(password));
  const matches = async (expected?: string) =>
    !!expected && subtle.timingSafeEqual(
      presented,
      await crypto.subtle.digest("SHA-256", encoder.encode(expected)),
    );
  const [editor, student] = await Promise.all([
    matches(env.DEMO_PASSWORD),
    matches(env.STUDENT_PASSWORD),
  ]);
  const id = editor ? "editor" : student ? "student" : null;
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
