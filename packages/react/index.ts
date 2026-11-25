import { useCallback, useSyncExternalStore } from "react";
import { stable, type Shape } from "@liverow/core";
import type { Client } from "@liverow/client";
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
