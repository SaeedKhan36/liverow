import { expect, test } from "vitest";
import { applyPatch, diff } from "../packages/core";
const text = (rows: unknown[]) => rows.map((r) => JSON.stringify(r));
const both = (before: unknown[], after: unknown[]) => {
  const patch = diff(text(before), text(after));
  return patch && { patch, rows: applyPatch(before, JSON.parse(patch)) };
};
const rows = Array.from({ length: 100 }, (_, id) => ({
  id,
  title: "Task " + id,
}));
test("one changed row sends one row", () => {
  const after = rows.map((r) => (r.id === 50 ? { ...r, title: "New" } : r));
  const { patch, rows: built } = both(rows, after)!;
  expect(built).toEqual(after);
  expect(patch.length).toBeLessThan(80);
});
test("moves, inserts, deletes, duplicates and awkward values rebuild exactly", () => {
  const odd = [
    null,
    0,
    "",
    [1, 2],
    [[1]],
    { item: 1 },
    "[0,1]",
    "\u2028é",
    rows[0],
    rows[0],
  ];
  const cases: [unknown[], unknown[]][] = [
    [rows, []],
    [[], rows],
    [rows, [...rows].reverse()],
    [rows, [...rows.slice(60), ...rows.slice(0, 60)]],
    [rows, rows.slice(1)],
    [rows, [{ id: -1, title: "First" }, ...rows]],
    [rows, rows.filter((r) => r.id % 7)],
    [rows, [...rows, ...rows]],
    [
      [...odd, ...rows],
      [...rows, ...odd, ...odd],
    ],
  ];
  for (const [before, after] of cases) {
    const result = both(before, after);
    if (result) expect(result.rows).toEqual(after);
  }
  expect(both(rows, [...rows.slice(60), ...rows.slice(0, 60)])).toBeDefined();
});
test("random edits always rebuild the same list", () => {
  let seed = 5;
  const random = (n: number) =>
    (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  let list: unknown[] = rows,
    used = 0;
  for (let i = 0; i < 3000; i++) {
    const next = [...list];
    for (let k = random(4); k >= 0; k--) {
      const at = random(next.length + 1);
      const kind = random(4);
      if (kind === 0) next.splice(at, 0, { id: i, title: "n" + random(9) });
      else if (kind === 1) next.splice(at, 1);
      else if (kind === 2)
        next.splice(random(next.length + 1), 0, ...next.splice(at, 3));
      else if (next.length)
        next[at % next.length] = { id: random(50), title: "e" };
    }
    const result = both(list, next);
    if (result) {
      used++;
      expect(result.rows).toEqual(next);
    }
    list = next.length > 200 ? next.slice(50) : next;
  }
  expect(used).toBeGreaterThan(1000);
});
test("a patch that does not fit is refused", () => {
  for (const bad of [
    [[0, 4]],
    [[-1, 1]],
    [[0, 0]],
    [[0.5, 1]],
    [["0", 1]],
    [[3, 1]],
  ])
    expect(() => applyPatch([1, 2, 3], bad as any)).toThrow();
});
