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
// How to build a new list from an old one: a number pair copies that range of old items (start,
// count), anything else is a new item wrapped in an array of one.
export type Patch = ([number, number] | [{ item: unknown }])[];
// Compares items as JSON text. Returns nothing when sending the whole list is about as small.
export function diff(before: string[], after: string[]): string | undefined {
  const positions = new Map<string, number>();
  before.forEach((text, i) => positions.has(text) || positions.set(text, i));
  const parts: string[] = [];
  let start = -1,
    count = 0;
  const flush = () => {
    if (count) parts.push(`[${start},${count}]`);
    count = 0;
  };
  for (const text of after) {
    if (count && before[start + count] === text) {
      count++;
      continue;
    }
    flush();
    const at = positions.get(text);
    if (at === undefined) parts.push(`[{"item":${text}}]`);
    else {
      start = at;
      count = 1;
    }
  }
  flush();
  const patch = "[" + parts.join(",") + "]";
  const full = after.reduce((n, text) => n + text.length + 1, 1);
  return patch.length < full * 0.7 ? patch : undefined;
}
// Throws on anything that does not fit, so the caller can ask for the whole list.
export function applyPatch(before: unknown[], patch: Patch): unknown[] {
  return patch.flatMap((part) => {
    if (part.length === 1) return [part[0].item];
    const [start, count] = part;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(count) ||
      start < 0 ||
      count < 1 ||
      start + count > before.length
    )
      throw Error("Patch does not fit");
    return before.slice(start, start + count);
  });
}
// The names, arguments and results an app exposes. Server apps produce it with Api<typeof app>.
export type Shape = {
  queries: Record<string, { args: any; row: any }>;
  mutations: Record<string, { args: any; result: any }>;
};
export * from "./store";
