// What a function was given, each time it runs: a page that must react to the call itself (a
// sign-in finished, an account removed), not only read again, observes it with `events`.
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { IIIWorker } from "iii-effect/client";
import type { FunctionSpec } from "iii-effect/contract";

import { observeCalls } from "./page.ts";

/**
 * Each call of `contract`'s function while the stream runs, as the input it was given, decoded by
 * the contract. A call whose input does not decode is left out. When the console refuses to
 * observe, the stream emits nothing and stays open, so a page shows what it read and nothing more.
 */
export const events = <I, O, E>(
  contract: FunctionSpec<I, O, E>
): Stream.Stream<I, never, IIIWorker> =>
  Stream.callback<I, never, IIIWorker>((queue) => {
    const decode = Schema.decodeUnknownExit(contract.json.input);
    return observeCalls([contract], (payload) => {
      const decoded = decode(payload);
      if (Exit.isSuccess(decoded)) {
        Queue.offerUnsafe(queue, decoded.value);
      }
    }).pipe(Effect.asVoid);
  });
