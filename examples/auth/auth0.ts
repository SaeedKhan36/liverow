import { createClient } from "../../packages/client";

// Pass getAccessTokenSilently from the Auth0 React SDK after login.
export function auth0Client(
  base: string,
  audience: string,
  getAccessTokenSilently: (options: {
    authorizationParams: { audience: string };
  }) => Promise<string>,
) {
  return createClient({
    base,
    headers: async () => ({
      Authorization: "Bearer " + await getAccessTokenSilently({
        authorizationParams: { audience },
      }),
    }),
  });
}
