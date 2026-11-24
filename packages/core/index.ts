export const protocol = 1;
export function topicKey(value: string | number) {
  return [...new TextEncoder().encode(String(value))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}
export function stable(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}
export type Snapshot = {
  expires?: number;
  version: number;
  epoch: string;
  queryHash: string;
  data: unknown[];
};
export * from "./store";
