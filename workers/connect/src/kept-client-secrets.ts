// The client secrets connect keeps itself, pasted on the Connections page
// (connect::clients::keep-secret): each under a name of its own, `<SUITE>_CLIENT_SECRET_<8 HEX>`,
// bound to its app before it holds anything. Connect removes one only by its exact name, and only
// on proof: this call made it and no record naming it was ever sent, a decoded app record shows
// another save's secret won, or the app it was displaced from was read and decoded before the new
// one was written. Never by a pattern, and never because a listing lacks it: what a crash or a
// failed removal leaves is an unreferenced item in the secret store, for whoever tends the store.
import { Effect } from "effect";

import { clientSecretName } from "./client-secrets.ts";
import { bindings } from "./key-bindings-store.ts";
import { TokenStore } from "./token-store.ts";

/** The names keep-secret gives: the only client secrets connect ever removes. */
const KEPT = /^[A-Z0-9_]+_CLIENT_SECRET_[0-9A-F]{8}$/u;

/** A fresh name for a suite's client secret pasted on the page. */
export const keptName = (suite: string) =>
  `${clientSecretName(suite)}_${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

/** The kept client secret a reference names, when it names one connect gave. */
export const keptIn = (reference: string | undefined) => {
  const name =
    reference?.startsWith("secret://") === true
      ? reference.slice("secret://".length)
      : undefined;
  return name !== undefined && KEPT.test(name) ? name : undefined;
};

/**
 * Removes one kept client secret by its exact name, then its binding: one left behind stays bound
 * to its app. Never fails: what it cannot remove is logged and left in the store.
 */
export const removeKept = (name: string) =>
  Effect.gen(function* removing() {
    yield* (yield* TokenStore).remove(name);
    yield* bindings.remove(name);
  }).pipe(
    Effect.catchCause(() =>
      Effect.logWarning("a client secret connect kept could not be removed")
    )
  );
