import { createClient } from "../../packages/client";

// Pass getToken from Clerk's useAuth() in a signed-in component.
export function clerkClient(
  base: string,
  getToken: (options: { template: string }) => Promise<string | null>,
) {
  return createClient({
    base,
    headers: async () => {
      const token = await getToken({ template: "liverow" });
      if (!token) throw Error("Sign in before opening LiveRow");
      return { Authorization: "Bearer " + token };
    },
  });
}
