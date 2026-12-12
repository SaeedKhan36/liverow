# Auth0 and Clerk login examples

These adapters connect an existing provider login to LiveRow's JWT verifier and
client. Copy the provider's `.worker.ts` module into your Worker and its other
TypeScript module into your frontend. Replace the repository-relative imports
with `@liverow/server` in the Worker and `@liverow/client` in the frontend.

## Auth0

Register an API with an explicit identifier such as `https://api.example.com`
and select RS256 signing. Configure your Auth0 React application with its client
ID, domain, callback URL and that API audience. Use an API access token; an ID
token has a different intended audience.

Read the trusted tenant's `/.well-known/openid-configuration`. Pass its exact
`issuer` and `jwks_uri`, and your API identifier, to `auth0Login`. Set the returned
function as the app's `authenticate`. In a signed-in React component, pass
`useAuth0().getAccessTokenSilently` and the same audience to `auth0Client`.
Create and retain one client for the signed-in session, rather than one per render.

Sources: [Auth0 API setup](https://github.com/auth0/docs/blob/master/articles/getting-started/set-up-api.md)
and [Auth0 React examples](https://github.com/auth0/auth0-react/blob/main/EXAMPLES.md).

## Clerk

Create a JWT template named `liverow` with an `aud` claim equal to your API
identifier, for example `https://api.example.com`. Keep the default subject,
issuer and expiry claims. Use an RS256 or ES256 signing configuration supported
by LiveRow. Copy the exact issuer and public JWKS URL from the template's trusted
configuration into `clerkLogin`, with the same audience.

Use the returned function for `authenticate`. In a signed-in component, pass
`useAuth().getToken` to `clerkClient`. It requests the `liverow` template each time
LiveRow needs credentials, so it does not retain an expired token.

Sources: [Clerk JWT templates](https://clerk.com/docs/guides/sessions/jwt-templates)
and [session token requests](https://clerk.com/docs/js-frontend/reference/objects/session).

## Both providers

Set `origins` to the exact frontend origin when the frontend and Worker differ.
The verified `sub` becomes the LiveRow user ID. Your database-backed access
queries must grant access to those IDs; login does not grant table access.
Dispose of the client on sign-out, discard its cached application state and
create a new client after another user signs in. Do not share a client between
users. LiveRow checks signature, issuer, audience and expiry and supports JWKS
rotation. Call every subscription's cleanup function on sign-out (React hooks
do this when unmounted); the client has no separate disposal method. Existing
JWT tests exercise those checks with generated RSA and EC
keys; these examples have not been tested against live provider accounts.
