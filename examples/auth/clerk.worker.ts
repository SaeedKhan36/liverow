import { jwtLogin } from "../../packages/server";

// Use the issuer and JWKS URL from the Clerk JWT template configuration.
export function clerkLogin(issuer: string, audience: string, jwks: string) {
  return jwtLogin({ issuer, audience, keys: jwks });
}
