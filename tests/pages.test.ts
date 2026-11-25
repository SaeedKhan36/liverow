import { expect, test } from "vitest";
import { livePages } from "../packages/client";
type Row = { id: number };
// A client whose results this test controls.
function fake(size: number) {
  let rows: Row[] = [];
  const held = new Set<string>();
  const watchers = new Map<string, Set<() => void>>();
  let denied = false;
  const client: any = {
    watch(_: string, args: any, listener: () => void) {
      const key = JSON.stringify(args);
      if (!watchers.has(key)) watchers.set(key, new Set());
      const mine = () => listener();
      watchers.get(key)!.add(mine);
      return () => {
        if (!watchers.get(key)?.delete(mine)) throw Error("Stopped twice");
        if (!watchers.get(key)!.size) watchers.delete(key);
      };
    },
    get(_: string, { after }: { after: number }) {
      if (denied) return { status: "denied" };
      if (held.has(String(after))) return { status: "loading" };
      return {
        status: "live",
        data: rows.filter((r) => r.id > after).slice(0, size),
      };
    },
  };
  const push = () => {
    for (const set of [...watchers.values()]) for (const f of [...set]) f();
  };
  return {
    client,
    held,
    push,
    set: (ids: number[]) => ((rows = ids.map((id) => ({ id }))), push()),
    deny: () => ((denied = true), push()),
    open: () => [...watchers.keys()].sort(),
  };
}
const start = (size = 3) => {
  const t = fake(size);
  t.set([1, 2, 3, 4, 5, 6, 7]);
  const pages = livePages<any, any>(t.client, "list", {
    size,
    first: { after: 0 },
    next: (last: Row) => ({ after: last.id }),
  });
  let calls = 0;
  const stop = pages.watch(() => calls++);
  const ids = () => pages.get().rows.map((r: any) => r.id);
  return { ...t, pages, ids, stop, calls: () => calls };
};
test("loads page by page until the end, and stops watching at the end", () => {
  const t = start();
  expect(t.ids()).toEqual([1, 2, 3]);
  expect(t.pages.get()).toMatchObject({ status: "live", more: true });
  t.pages.more();
  t.pages.more();
  expect(t.ids()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(t.pages.get().more).toBe(false);
  t.pages.more();
  expect(t.open()).toHaveLength(3);
  t.stop();
  t.stop();
  expect(t.open()).toEqual([]);
});
test("inserts and deletes never skip or repeat a row across pages", () => {
  const t = start();
  t.pages.more();
  t.set([1, 2, 4, 5, 6, 7]);
  expect(t.ids()).toEqual([1, 2, 4, 5, 6, 7]);
  t.set([0.5, 1, 2, 4, 5, 6, 7]);
  expect(t.ids()).toEqual([0.5, 1, 2, 4, 5, 6]);
  let seed = 7;
  const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
  let all = [1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 500; i++) {
    if (random(2)) all = all.filter(() => random(6));
    else all = [...new Set([...all, 1 + random(40)])].sort((a, b) => a - b);
    t.set(all);
    if (!random(4)) t.pages.more();
    expect(t.ids()).toEqual(all.slice(0, t.ids().length));
    expect(t.pages.get().more || t.ids().length === all.length).toBe(true);
    expect(t.open().length).toBeLessThanOrEqual(Math.floor(all.length / 3) + 1);
  }
  t.stop();
  expect(t.open()).toEqual([]);
});
test("a page that is still loading keeps what is already on screen", () => {
  const t = start();
  t.pages.more();
  expect(t.ids()).toEqual([1, 2, 3, 4, 5, 6]);
  t.held.add("4");
  t.set([1, 2, 4, 5, 6, 7]);
  expect(t.pages.get().status).toBe("loading");
  expect(t.ids().slice(0, 3)).toEqual([1, 2, 4]);
  t.held.clear();
  t.push();
  expect(t.ids()).toEqual([1, 2, 4, 5, 6, 7]);
  expect(t.pages.get().status).toBe("live");
  t.stop();
});
test("losing access clears every page", () => {
  const t = start();
  t.pages.more();
  t.deny();
  expect(t.pages.get()).toEqual({ rows: [], status: "denied", more: false });
  expect(t.open()).toHaveLength(1);
  t.stop();
});
