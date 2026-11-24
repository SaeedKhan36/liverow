import { useCallback, useSyncExternalStore } from "react";
import { stable } from "@liverow/core";
import type { createClient } from "@liverow/client";
export function createLiveQueryHook(client: ReturnType<typeof createClient>) {
  return function useLiveQuery(name: string, args: unknown) {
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
