// How often a status asks 1Password. Every look is a request, so there are twenty at once and then
// one more every five minutes, for everybody together. Only a lookup that serves nothing but a
// status takes one: a call for a secret, a key or a sign-in never does, and never waits for one.

import type { ItemStore } from "./store.ts";

export const LOOKS_AT_ONCE = 20;
export const LOOK_EVERY_MS = 5 * 60_000;
/** So many vault settings get a first look of their own, for each token. */
export const NEW_VAULTS = 20;

interface Looks {
  /** Since when the next look is on its way. */
  since: number;
  left: number;
  token: string;
  readonly vaults: Set<string>;
}
const looksOf = new WeakMap<ItemStore, Looks>();

const looksNow = (store: ItemStore, now: number) => {
  const looks = looksOf.get(store) ?? {
    left: LOOKS_AT_ONCE,
    since: now,
    token: store.tokenTag(),
    vaults: new Set<string>(),
  };
  looksOf.set(store, looks);
  // The clock may have been set back.
  const since = Math.min(looks.since, now);
  const earned = Math.floor((now - since) / LOOK_EVERY_MS);
  looks.left = Math.min(LOOKS_AT_ONCE, looks.left + earned);
  looks.since =
    looks.left === LOOKS_AT_ONCE ? now : since + earned * LOOK_EVERY_MS;
  return looks;
};

/**
 * Whether a status may ask 1Password for the vault now. The first look with a new token or for
 * another vault always may, since nothing heard before speaks for it.
 */
export const takeLook = (store: ItemStore, vault: string) => {
  const looks = looksNow(store, Date.now());
  const token = store.tokenTag();
  if (looks.token !== token) {
    looks.token = token;
    looks.vaults.clear();
  }
  const first = !looks.vaults.has(vault) && looks.vaults.size < NEW_VAULTS;
  if (first) {
    looks.vaults.add(vault);
  }
  if (looks.left < 1) {
    return first;
  }
  looks.left -= 1;
  return true;
};

/** When a status may ask again, once no look is left. */
export const nextLookAt = (store: ItemStore) =>
  looksNow(store, Date.now()).since + LOOK_EVERY_MS;
