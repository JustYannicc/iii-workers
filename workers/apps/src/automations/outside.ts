// What this worker does for itself while it answers a call. The SDK keeps the call in Node's async context,
// and whatever is sent from there carries along which chat's turn it comes from.
import { AsyncLocalStorage } from "node:async_hooks";

import { Effect } from "effect";
import { CurrentInvocation } from "iii-effect";
import type { IIIWorker } from "iii-effect";

/** Node's async context as this file is loaded: no call is under way yet. */
export const outside = AsyncLocalStorage.snapshot();

/** Asks in this worker's own name, and not for the chat whose call is being answered. */
export const inOwnName = <A, E>(
  ask: Effect.Effect<A, E, IIIWorker>
): Effect.Effect<A, E, IIIWorker> =>
  Effect.gen(function* askOutside() {
    const services = yield* Effect.context<IIIWorker>();
    const alone = ask.pipe(Effect.provideService(CurrentInvocation, undefined));
    return yield* yield* Effect.promise(
      async () =>
        await outside(
          async () => await Effect.runPromiseExitWith(services)(alone)
        )
    );
  });
