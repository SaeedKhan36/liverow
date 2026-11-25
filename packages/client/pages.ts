import type { Shape } from "@liverow/core";
import type { Client, View } from "./index";
export type Pages<R> = {
  rows: R[];
  // "live" once every loaded page is live. "denied" or "error" if any page is.
  status: View["status"];
  // True when the last loaded page is full, so another may exist.
  more: boolean;
};
export type PageOptions<A extends Shape, N extends keyof A["queries"]> = {
  // The query's own LIMIT. Give the query a fixed order and an "after" argument.
  size: number;
  first: A["queries"][N]["args"];
  next: (last: A["queries"][N]["row"]) => A["queries"][N]["args"];
};
// Loaded pages stay live. When a page's last row changes, the pages after it move with it.
export function livePages<
  A extends Shape,
  N extends keyof A["queries"] & string,
>(client: Client<A>, name: N, options: PageOptions<A, N>) {
  type Row = A["queries"][N]["row"];
  type Args = A["queries"][N]["args"];
  const { size, first, next } = options;
  if (!Number.isInteger(size) || size < 1) throw Error("size must be positive");
  const listeners = new Set<() => void>();
  let wanted = 1;
  let pages: { key: string; args: Args; stop: () => void }[] = [];
  let view: Pages<Row> = { rows: [], status: "loading", more: false };
  let arranging = false;
  // Open the pages that follow from the rows on screen, reusing any that did not move.
  function arrange() {
    if (arranging || !listeners.size) return;
    arranging = true;
    let args: Args | undefined = first;
    const rows: Row[] = [];
    let status: View["status"] = "live",
      more = false;
    for (let i = 0; i < wanted && args !== undefined; i++) {
      const key = JSON.stringify(args);
      if (pages[i]?.key !== key) {
        const old = pages[i];
        // Watch the new page before leaving the old one, so a shared connection stays open.
        pages[i] = {
          key,
          args,
          stop: client.watch(name, args, arrange),
        };
        old?.stop();
      }
      const page: View<Row> = client.get(name, args);
      if (
        page.status !== "live" &&
        (status === "live" ||
          page.status === "denied" ||
          page.status === "error")
      )
        status = page.status;
      const data = page.data ?? [];
      rows.push(...data);
      more = data.length >= size;
      const last = data.at(-1);
      args = more && last !== undefined ? next(last) : undefined;
      // A page still loading keeps the pages after it as they are.
      if (!page.data && page.status !== "denied" && page.status !== "error") {
        args = undefined;
        for (const later of pages.slice(i + 1))
          rows.push(...(client.get(name, later.args).data ?? []));
        arranging = false;
        view = { rows, status, more: view.more };
        for (const listener of listeners) listener();
        return;
      }
      if (args === undefined)
        for (const extra of pages.splice(i + 1)) extra.stop();
    }
    view = { rows, status, more };
    arranging = false;
    for (const listener of listeners) listener();
  }
  return {
    get: () => view,
    more() {
      if (!view.more) return;
      wanted = pages.length + 1;
      arrange();
    },
    watch(listener: () => void) {
      const mine = () => listener();
      listeners.add(mine);
      if (listeners.size === 1) arrange();
      return () => {
        if (!listeners.delete(mine) || listeners.size) return;
        for (const page of pages.splice(0)) page.stop();
      };
    },
  };
}
