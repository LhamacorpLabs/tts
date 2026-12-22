// How much storage you have used, fetched once for everything that shows it: the sidebar's meter and the Studio.
import { useSyncExternalStore } from "react";
import { Storage, getStorage } from "./api";

let current: Storage | null = null;
let asked = 0, shown = 0;   // request numbers, so an answer that arrives late never replaces a newer one
const listeners = new Set<() => void>();
const publish = (value: Storage | null) => { current = value; listeners.forEach((fn) => fn()); };
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

export function reloadStorage(): Promise<void> {
  const mine = ++asked;
  // A meter that cannot load is simply not shown, or keeps what it had.
  return getStorage().then((value) => { if (mine > shown) { shown = mine; publish(value); } }).catch(() => {});
}
// Signing out: the next person must not see these numbers, not even from an answer still on its way.
export function resetStorage() { shown = asked; publish(null); }
export const useStorage = () => useSyncExternalStore(subscribe, () => current);
