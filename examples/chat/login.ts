// A stand-in for a login provider, for local use only. Real apps never hold the private key.
import { audience, issuer } from "./identity";
const algorithm = { name: "ECDSA", namedCurve: "P-256" };
const b64 = (v: string | ArrayBuffer) =>
  Buffer.from(v as string).toString("base64url");
export async function createProvider() {
  const pair = await crypto.subtle.generateKey(algorithm, true, [
    "sign",
    "verify",
  ]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const keys = JSON.stringify({
    keys: [{ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, kid: "local" }],
  });
  async function token(user: string, seconds = 3600) {
    const body =
      b64(JSON.stringify({ alg: "ES256", kid: "local" })) +
      "." +
      b64(
        JSON.stringify({
          iss: issuer,
          aud: audience,
          sub: user,
          exp: Math.floor(Date.now() / 1000) + seconds,
        }),
      );
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      pair.privateKey,
      Buffer.from(body),
    );
    return body + "." + b64(signature);
  }
  return { keys, token };
}
