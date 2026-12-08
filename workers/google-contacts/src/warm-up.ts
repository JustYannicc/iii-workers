// Google answers a contacts search from a cache that each request refreshes for the next one, and
// asks clients to send one search with an empty query first ("warm-up"):
// https://developers.google.com/people/v1/contacts#search_the_users_contacts
// This remembers, for as long as the worker runs, which account and source had theirs, so each is
// sent once even when two searches start together.
import { Context, Deferred, Effect, Exit, Layer } from "effect";

import type { service } from "./service.ts";

type Failure = typeof service.Failure.Type;

/** Each account and source's warm-up: under way, or done. A failed one is forgotten. */
export class WarmedUp extends Context.Service<
  WarmedUp,
  Map<string, Deferred.Deferred<true, Failure>>
>()("google-contacts/WarmedUp") {
  /** An empty memory: every account and source warms up once more. */
  static readonly layer = Layer.sync(WarmedUp)(() => new Map());
}

/**
 * Sends `warmUp` for this account and source unless it was sent before or is under way, and then
 * waits for that one. Answers whether this call sent it. Accounts are told apart by the name the
 * caller gave, no name being the default account.
 */
export const warmOnce = <R>(
  account: string | undefined,
  source: string,
  warmUp: Effect.Effect<unknown, Failure, R>
) =>
  Effect.gen(function* warm() {
    const memory = yield* WarmedUp;
    const key = JSON.stringify([account ?? null, source]);
    const earlier = memory.get(key);
    if (earlier !== undefined) {
      yield* Deferred.await(earlier);
      return false;
    }
    // Claimed before anything else can run, so a search starting now waits for this warm-up.
    const done = Deferred.makeUnsafe<true, Failure>();
    memory.set(key, done);
    yield* warmUp.pipe(
      Effect.as(true as const),
      Effect.onExit((exit) =>
        Effect.suspend(() => {
          if (Exit.isFailure(exit)) {
            memory.delete(key);
          }
          return Deferred.done(done, exit);
        }).pipe(Effect.asVoid)
      )
    );
    return true;
  });
