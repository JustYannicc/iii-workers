// Removing an account, or making it the default, is meant for exactly the account the person saw.
// Where the list could not be read again since, the page shows it as it was, so a press reads it
// first: with no answer nothing is sent, and an account that is gone or changed is shown instead.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { AtomRegistry, toStream } from "effect/reactivity/AtomRegistry";
import * as Stream from "effect/Stream";

import { SaidHere } from "./failure-words.ts";

/** Goes on at once after a good read. `nothing` ends each sentence: "nothing was removed". */
export const asShown = Effect.fnUntraced(function* asShown<A>(
  list: Atom.Atom<AsyncResult.AsyncResult<A, SaidHere>>,
  /** Which account it is and how it stands; undefined where the list lacks it. */
  standing: (lists: A) => string | undefined,
  nothing: string
) {
  const registry = yield* AtomRegistry;
  const last = registry.get(list);
  if (!AsyncResult.isFailure(last)) {
    return;
  }
  const seen = Option.map(AsyncResult.value(last), standing);
  registry.refresh(list);
  // The read starts a moment later, so the failure from before it is still there and is no answer.
  const read = yield* toStream(registry, list).pipe(
    Stream.filter(
      (each) =>
        !each.waiting &&
        !(AsyncResult.isFailure(each) && each.cause === last.cause)
    ),
    Stream.runHead
  );
  if (Option.isNone(read) || !AsyncResult.isSuccess(read.value)) {
    return yield* new SaidHere({
      message: `The accounts couldn't be read again, so ${nothing}. Try again.`,
    });
  }
  const now = standing(read.value.value);
  if (now === undefined) {
    return yield* new SaidHere({
      message: `This account isn't there any more, so ${nothing}.`,
    });
  }
  if (now !== Option.getOrUndefined(seen)) {
    return yield* new SaidHere({
      message: `This account has changed since the page last read it, so ${nothing}. Look at it again first.`,
    });
  }
});
