import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { jwtLogin } from "../packages/server/jwt";
const issuer = "https://login.example/",
  audience = "board";
const b64 = (v: string | ArrayBuffer) =>
  Buffer.from(v as string).toString("base64url");
const pairs: Record<string, { pair: CryptoKeyPair; jwk: any; alg: any }> = {};
const ec = { name: "ECDSA", namedCurve: "P-256" },
  rsa = {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  };
async function add(kid: string, kind: "RS256" | "ES256") {
  const pair = (await crypto.subtle.generateKey(
    kind === "RS256" ? rsa : ec,
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  pairs[kid] = {
    pair,
    jwk: { ...jwk, kid, use: "sig" },
    alg:
      kind === "RS256"
        ? "RSASSA-PKCS1-v1_5"
        : { name: "ECDSA", hash: "SHA-256" },
  };
}
const now = () => Math.floor(Date.now() / 1000);
const claims = (over: object = {}) => ({
  iss: issuer,
  aud: audience,
  sub: "user-1",
  exp: now() + 600,
  ...over,
});
async function token(body: unknown, header: any = {}, signer = "r1") {
  const head = { alg: "RS256", kid: "r1", ...header };
  const text = b64(JSON.stringify(head)) + "." + b64(JSON.stringify(body));
  const { pair, alg } = pairs[signer];
  const sig = await crypto.subtle.sign(alg, pair.privateKey, Buffer.from(text));
  return text + "." + b64(sig);
}
const ask = (
  login: ReturnType<typeof jwtLogin>,
  value?: string,
  name = "Authorization",
) =>
  login(
    new Request("https://app.example", {
      headers: value === undefined ? {} : { [name]: value },
    }),
  );
let login: ReturnType<typeof jwtLogin>;
beforeAll(async () => {
  await add("r1", "RS256");
  await add("e1", "ES256");
  await add("stranger", "RS256");
  login = jwtLogin({
    issuer,
    audience,
    keys: { keys: [pairs.r1.jwk, pairs.e1.jwk] },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
test("accepts real tokens and ends the session with the token", async () => {
  const exp = now() + 100;
  expect(await ask(login, "Bearer " + (await token(claims({ exp }))))).toEqual({
    id: "user-1",
    expires: exp * 1000,
  });
  const es = await token(claims(), { alg: "ES256", kid: "e1" }, "e1");
  expect((await ask(login, "Bearer " + es)).id).toBe("user-1");
  const many = await token(claims({ aud: ["other", audience] }));
  expect((await ask(login, "bearer " + many)).id).toBe("user-1");
});
test("a provider can restrict a key to operations other than verification", async () => {
  const restricted = jwtLogin({
    issuer,
    audience,
    keys: { keys: [{ ...pairs.r1.jwk, use: undefined, key_ops: ["encrypt"] }] },
  });
  const signed = "Bearer " + (await token(claims()));
  await expect(ask(restricted, signed)).rejects.toMatchObject({ status: 401 });
  await expect(ask(login, signed)).resolves.toMatchObject({ id: "user-1" });
});
test("refuses expired, early, foreign, unsigned and altered tokens", async () => {
  const good = await token(claims());
  const [head, body, sig] = good.split(".");
  const evil = b64(JSON.stringify(claims({ sub: "admin" })));
  const none = b64(JSON.stringify({ alg: "none", kid: "r1" }));
  // Signs with the public key as if it were a shared secret.
  const hmac = await crypto.subtle.importKey(
    "raw",
    Buffer.from(JSON.stringify(pairs.r1.jwk)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const hs = b64(JSON.stringify({ alg: "HS256", kid: "r1" })) + "." + evil;
  const confused =
    hs + "." + b64(await crypto.subtle.sign("HMAC", hmac, Buffer.from(hs)));
  const refused: Record<string, string> = {
    expired: await token(claims({ exp: now() - 10 })),
    noExpiry: await token(claims({ exp: undefined })),
    textExpiry: await token(claims({ exp: "9999999999" })),
    early: await token(claims({ nbf: now() + 60 })),
    badEarly: await token(claims({ nbf: "soon" })),
    otherIssuer: await token(claims({ iss: "https://login.example" })),
    otherApp: await token(claims({ aud: "other" })),
    noApp: await token(claims({ aud: undefined })),
    noUser: await token(claims({ sub: "" })),
    objectUser: await token(claims({ sub: { id: 1 } })),
    stranger: await token(claims(), {}, "stranger"),
    unknownKey: await token(claims(), { kid: "nope" }),
    noKeyId: await token(claims(), { kid: undefined }),
    wrongAlg: await token(claims(), { alg: "ES256" }),
    wrongKind: await token(claims(), { kid: "e1" }),
    critical: await token(claims(), { crit: ["x"] }),
    nullBody: await token(null),
    none: none + "." + evil + ".",
    noneSigned: none + "." + evil + "." + sig,
    confused,
    altered: head + "." + evil + "." + sig,
    noSignature: head + "." + body + ".",
    cut: good.slice(0, -5),
    extra: good + ".x",
    junk: "a.b.c",
    big: "a".repeat(9000) + ".b.c",
  };
  for (const [name, value] of Object.entries(refused))
    await expect(ask(login, "Bearer " + value), name).rejects.toMatchObject({
      status: 401,
    });
});
test("visitors without a token are refused, or become the guest", async () => {
  for (const value of [undefined, "Basic abc", "Bearer"])
    await expect(ask(login, value)).rejects.toMatchObject({ status: 401 });
  const open = jwtLogin({
    issuer,
    audience,
    keys: { keys: [pairs.r1.jwk] },
    guest: { id: "guest", minutes: 10 },
  });
  expect((await ask(open)).id).toBe("guest");
  // A bad token is never quietly treated as a guest.
  await expect(ask(open, "Bearer a.b.c")).rejects.toMatchObject({
    status: 401,
  });
  const cookie = jwtLogin({
    issuer,
    audience,
    keys: { keys: [pairs.r1.jwk] },
    cookie: "session",
  });
  const value = `x=1;session=${await token(claims())}`;
  expect((await ask(cookie, value, "Cookie")).id).toBe("user-1");
  await expect(
    ask(cookie, "my" + value.slice(5), "Cookie"),
  ).rejects.toMatchObject({ status: 401 });
});
test("follows key rotation without being made to fetch on every bad token", async () => {
  vi.useFakeTimers();
  let keys = [pairs.r1.jwk];
  const load = vi.fn(async () => Response.json({ keys }));
  vi.stubGlobal("fetch", load);
  const remote = jwtLogin({
    issuer,
    audience,
    keys: "https://login.example/k",
  });
  const r1 = "Bearer " + (await token(claims({ exp: now() + 99999 })));
  for (let i = 0; i < 5; i++) await ask(remote, r1);
  expect(load).toHaveBeenCalledTimes(1);
  const e1 =
    "Bearer " +
    (await token(
      claims({ exp: now() + 99999 }),
      { alg: "ES256", kid: "e1" },
      "e1",
    ));
  for (let i = 0; i < 20; i++) await expect(ask(remote, e1)).rejects.toThrow();
  expect(load).toHaveBeenCalledTimes(1);
  keys = [pairs.e1.jwk];
  vi.setSystemTime(Date.now() + 31000);
  expect((await ask(remote, e1)).id).toBe("user-1");
  // The old key was withdrawn.
  await expect(ask(remote, r1)).rejects.toMatchObject({ status: 401 });
  // An outage keeps the last known keys working.
  load.mockImplementation(async () => new Response("", { status: 503 }));
  vi.setSystemTime(Date.now() + 700000);
  const calls = load.mock.calls.length;
  for (let i = 0; i < 10; i++)
    expect((await ask(remote, e1)).id).toBe("user-1");
  expect(load.mock.calls.length).toBeLessThanOrEqual(calls + 1);
  vi.setSystemTime(Date.now() + 3600000);
  await expect(ask(remote, e1)).rejects.toThrow("unavailable");
  // Without any keys it is a server problem, not a refused login.
  const down = jwtLogin({ issuer, audience, keys: "https://login.example/d" });
  await expect(ask(down, r1)).rejects.toThrow("unavailable");
  expect(() =>
    jwtLogin({ issuer, audience, keys: "http://login.example/k" }),
  ).toThrow("https");
  expect(() =>
    jwtLogin({ issuer: "", audience, keys: { keys: [] } }),
  ).toThrow();
});

test("works inside the Workers runtime", async () => {
  const entry = `import { jwtLogin } from "./packages/server/jwt";
const login = jwtLogin({ issuer: "${issuer}", audience: "${audience}", keys: ${JSON.stringify({ keys: [pairs.r1.jwk, pairs.e1.jwk] })} });
export default { async fetch(r) { try { return Response.json(await login(r)); } catch (e) { return new Response(e.message, { status: e.status ?? 500 }); } } };`;
  const { outputFiles } = await build({
    stdin: { contents: entry, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    format: "esm",
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: outputFiles[0].text,
      compatibilityDate: "2026-01-01",
    }),
  );
  try {
    const call = async (value: string) =>
      (
        await mf.dispatchFetch("http://localhost", {
          headers: { Authorization: "Bearer " + value },
        })
      ).status;
    expect(await call(await token(claims()))).toBe(200);
    expect(
      await call(await token(claims(), { alg: "ES256", kid: "e1" }, "e1")),
    ).toBe(200);
    expect(await call(await token(claims(), {}, "stranger"))).toBe(401);
    expect(await call(await token(claims({ exp: 1 })))).toBe(401);
  } finally {
    await mf.dispose();
  }
});

test("concurrent logins share one signing-key fetch on startup and rotation", async () => {
  vi.useFakeTimers();
  const load = vi.fn()
    .mockResolvedValueOnce(Response.json({ keys: [pairs.r1.jwk] }))
    .mockResolvedValueOnce(Response.json({ keys: [pairs.e1.jwk] }));
  vi.stubGlobal("fetch", load);
  const remote = jwtLogin({ issuer, audience, keys: issuer + "keys" });
  for (const [kid, alg] of [["r1", "RS256"], ["e1", "ES256"]]) {
    const signed = "Bearer " + await token(claims(), { alg, kid }, kid);
    const users = await Promise.all(Array.from({ length: 10 }, () => ask(remote, signed)));
    expect(users.every((user) => user.id === "user-1")).toBe(true);
    await vi.advanceTimersByTimeAsync(31000);
  }
  expect(load).toHaveBeenCalledTimes(2);
});
