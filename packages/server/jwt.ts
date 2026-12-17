import { Failure } from "@liverow/core";
type Jwk = JsonWebKey & { kid?: string; use?: string };
export type JwtOptions = {
  // Must match the token exactly, as your login provider shows it.
  issuer: string;
  audience: string;
  // The provider's public keys: a URL, or the key set itself.
  keys: string | { keys: Jwk[] };
  // Where the token is. Defaults to the Authorization header.
  cookie?: string;
};
type Claims = {
  sub?: unknown;
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  nbf?: unknown;
  [claim: string]: unknown;
};
// The key decides the algorithm. The token's own header never does.
const algorithms: Record<
  string,
  { alg: string; importing: any; verifying: any }
> = {
  RSA: {
    alg: "RS256",
    importing: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    verifying: "RSASSA-PKCS1-v1_5",
  },
  "P-256": {
    alg: "ES256",
    importing: { name: "ECDSA", namedCurve: "P-256" },
    verifying: { name: "ECDSA", hash: "SHA-256" },
  },
};
const bytes = (text: string) => {
  if (!/^[\w-]+$/.test(text)) throw Error();
  return Uint8Array.from(
    atob(text.replaceAll("-", "+").replaceAll("_", "/")),
    (c) => c.charCodeAt(0),
  );
};
const json = (text: string) =>
  JSON.parse(new TextDecoder().decode(bytes(text)));
const leeway = 5;
const refreshAfter = 10 * 60 * 1000;
const maxKeyAge = 60 * 60 * 1000;
// Returns a check that yields the token's claims, null without a token, or throws 401 for a bad one.
export function jwtClaims(options: JwtOptions) {
  for (const name of ["issuer", "audience", "keys"] as const)
    if (!options[name]) throw Error("jwt needs " + name);
  if (typeof options.keys === "string" && !options.keys.startsWith("https://"))
    throw Error("Load keys over https");
  let cached: Jwk[] = typeof options.keys === "string" ? [] : options.keys.keys;
  let loaded = 0,
    tried = 0;
  let refreshing: Promise<void> | undefined;
  async function refresh(url: string) {
    try {
      // A redirect is not followed, so it cannot point at someone else's keys.
      const res = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw Error("HTTP " + res.status);
      const next = ((await res.json()) as { keys?: Jwk[] }).keys;
      if (!Array.isArray(next)) throw Error("No keys in reply");
      cached = next;
      loaded = Date.now();
    } catch {
      console.error(JSON.stringify({ event: "sync.login_keys_refresh_failed" }));
    }
  }
  async function find(kid: unknown) {
    const match = () =>
      cached.filter(
        (k) =>
          k &&
          typeof k === "object" &&
          (k.use === undefined || k.use === "sig") &&
          (k.key_ops === undefined ||
            (Array.isArray(k.key_ops) &&
              k.key_ops.includes("verify") &&
              k.key_ops.every((op) => op === "sign" || op === "verify"))) &&
          (kid === undefined ? cached.length === 1 : k.kid === kid),
      )[0];
    if (typeof options.keys === "string") {
      const age = Date.now() - loaded;
      // A new key is picked up soon, but unknown IDs and outages cannot cause a request each time.
      if (
        !refreshing &&
        (age > refreshAfter || !match()) &&
        Date.now() - tried > (cached.length ? 30000 : 5000)
      ) {
        tried = Date.now();
        refreshing = refresh(options.keys).finally(() => {
          refreshing = undefined;
        });
      }
      // Cold starts and new signing keys can bring many valid requests at once.
      if (refreshing) await refreshing;
      if (!cached.length || Date.now() - loaded > maxKeyAge)
        throw Error("Login keys unavailable");
    }
    return match();
  }
  return async (request: Request): Promise<Claims | null> => {
    const token = options.cookie
      ? request.headers
          .get("Cookie")
          ?.split(/;\s*/)
          .find((c) => c.startsWith(options.cookie + "="))
          ?.slice(options.cookie.length + 1)
      : request.headers.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) return null;
    const bad = () => new Failure(401, "invalid_token");
    const parts = token.split(".");
    if (parts.length !== 3 || token.length > 8192) throw bad();
    let header, claims: Claims, signature;
    try {
      header = json(parts[0]);
      claims = json(parts[1]);
      signature = bytes(parts[2]);
    } catch {
      throw bad();
    }
    if (
      !header ||
      typeof header !== "object" ||
      Array.isArray(header) ||
      Object.hasOwn(header, "crit") ||
      (header.kid !== undefined && typeof header.kid !== "string") ||
      !claims ||
      typeof claims !== "object" ||
      Array.isArray(claims)
    )
      throw bad();
    const jwk = await find(header.kid);
    const kind = jwk?.kty === "RSA"
      ? algorithms.RSA
      : jwk?.kty === "EC" && jwk.crv === "P-256"
        ? algorithms["P-256"]
        : undefined;
    if (
      !jwk ||
      !kind ||
      header.alg !== kind.alg ||
      (jwk.alg !== undefined && jwk.alg !== kind.alg)
    )
      throw bad();
    const key = await crypto.subtle.importKey(
      "jwk",
      { ...jwk, key_ops: undefined, use: undefined } as JsonWebKey,
      kind.importing,
      false,
      ["verify"],
    );
    const signed = await crypto.subtle.verify(
      kind.verifying,
      key,
      signature,
      new TextEncoder().encode(parts[0] + "." + parts[1]),
    );
    const now = Date.now() / 1000;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (
      !signed ||
      claims.iss !== options.issuer ||
      audiences.some((item) => typeof item !== "string") ||
      !audiences.includes(options.audience) ||
      typeof claims.sub !== "string" ||
      !claims.sub ||
      typeof claims.exp !== "number" ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= now - leeway ||
      (claims.nbf !== undefined &&
        !(typeof claims.nbf === "number" &&
          Number.isFinite(claims.nbf) && claims.nbf <= now + leeway))
    )
      throw bad();
    return claims;
  };
}
// An authenticate function. Visitors without a token become the guest, if one is given.
export function jwtLogin(
  options: JwtOptions & { guest?: { id: string; minutes: number } },
) {
  const check = jwtClaims(options);
  return async (request: Request) => {
    const claims = await check(request);
    if (claims)
      return {
        id: claims.sub as string,
        expires: Math.floor((claims.exp as number) * 1000),
      };
    if (!options.guest) throw new Failure(401, "login_required");
    return {
      id: options.guest.id,
      expires: Date.now() + options.guest.minutes * 60000,
    };
  };
}
