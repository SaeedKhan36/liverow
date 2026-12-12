import { jwtLogin } from "../../packages/server";

// Use the issuer and jwks_uri from your tenant's OpenID configuration.
export function auth0Login(issuer: string, audience: string, jwks: string) {
  return jwtLogin({ issuer, audience, keys: jwks });
}
