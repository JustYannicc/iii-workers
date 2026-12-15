// The client secrets connect keeps itself, pasted on the Connections page
// (connect::clients::keep-secret): each under a name of its own, `<SUITE>_CLIENT_SECRET_<8 HEX>`,
// bound to its app before it holds anything. An app record naming one is what makes it the app's;
// one no app names is removed with its binding, here, after every save and when connect starts:
// the one a new app displaced, the loser of two saves at once, and one a stopped connect stored
// and never named.
import { Effect, Option } from "effect";

import { clientSecretName } from "./client-secrets.ts";
import { bindings } from "./key-bindings-store.ts";
import { operatorClients } from "./oauth.ts";
import { TokenStore } from "./token-store.ts";

/** The names keep-secret gives, and the only client secrets connect ever removes. */
const KEPT = /_CLIENT_SECRET_[0-9A-F]{8}$/u;

/** A fresh name for a suite's client secret pasted on the page. */
export const keptName = (suite: string) =>
  `${clientSecretName(suite)}_${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

/**
 * The kept client secrets a save in this process is still storing and has not named in an app
 * yet: a sweep leaves them alone. Connect runs once per engine, so this is every save in flight.
 */
const inFlight = new Set<string>();

/** Runs a save of a kept client secret under `name`, which no sweep removes meanwhile. */
export const whileSaving =
  (name: string) =>
  <A, E, R>(save: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => inFlight.add(name)),
      () => save,
      () => Effect.sync(() => inFlight.delete(name))
    );

/** Removes a kept client secret and then its binding: one left behind stays bound to its app. */
const removeKept = (name: string) =>
  Effect.gen(function* removing() {
    yield* (yield* TokenStore).remove(name);
    yield* bindings.remove(name);
  });

/**
 * Removes every client secret connect kept that no app names, with its binding, except those a
 * save is storing now. Never fails: what it cannot remove is logged and left for the next sweep.
 */
export const sweepKept = Effect.gen(function* sweepKept() {
  const named = new Set(
    (yield* operatorClients.list).flatMap((app) =>
      app.client_secret === undefined ? [] : [app.client_secret]
    )
  );
  for (const name of yield* bindings.keys) {
    const unnamed =
      KEPT.test(name) && !inFlight.has(name) && !named.has(`secret://${name}`);
    const binding = unnamed ? yield* bindings.get(name) : Option.none();
    if (Option.exists(binding, ({ purpose }) => purpose === "client")) {
      yield* removeKept(name);
    }
  }
}).pipe(
  Effect.catchCause(() =>
    Effect.logWarning("a sweep of unnamed client secrets did not finish")
  )
);

/**
 * After a save that failed before its app was written, what it stored goes, unless the app names
 * it after all (the write landed and only its answer was lost). Unsure, it is left to a sweep.
 */
export const forgetUnnamed = (suite: string, name: string) =>
  Effect.gen(function* forgetting() {
    const app = yield* operatorClients.get(suite);
    if (
      Option.exists(app, (found) => found.client_secret === `secret://${name}`)
    ) {
      return;
    }
    yield* removeKept(name);
  }).pipe(
    Effect.catchCause(() =>
      Effect.logWarning("a client secret a failed save kept is left to a sweep")
    )
  );
