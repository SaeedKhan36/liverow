import { useCallback, useMemo, useSyncExternalStore } from "react";
import { stable, type Shape } from "@liverow/core";
import { livePages, type Client, type PageOptions } from "@liverow/client";
export function createLiveQueryHook<A extends Shape = Shape>(
  client: Client<A>,
) {
  return function useLiveQuery<N extends keyof A["queries"] & string>(
    name: N,
    args: A["queries"][N]["args"],
  ) {
    const key = stable(args);
    const subscribe = useCallback(
      (change: () => void) => client.watch(name, JSON.parse(key), change),
      [name, key],
    );
    return useSyncExternalStore(
      subscribe,
      () => client.get(name, args),
      () => client.get(name, args),
    );
  };
}

// Pages of one query, all live. Pass the same size, first and next meaning on every render.
export function createLivePagesHook<A extends Shape = Shape>(
  client: Client<A>,
) {
  return function useLivePages<N extends keyof A["queries"] & string>(
    name: N,
    options: PageOptions<A, N>,
  ) {
    const key = stable([options.size, options.first]);
    const pages = useMemo(() => livePages(client, name, options), [name, key]);
    const view = useSyncExternalStore(pages.watch, pages.get, pages.get);
    return { ...view, loadMore: pages.more };
  };
}
