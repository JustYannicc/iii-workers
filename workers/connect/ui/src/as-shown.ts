// Removing an account, or making it the default, is meant for exactly the account the person saw.
// Where the last read failed, or the connection is away or came back and nothing was read since, the
// page shows the list as it was, so a press waits for a read first: with no answer nothing is sent,
// and an account that is gone or changed is shown instead. A call made while the connection is away
// would be held and sent once it is back, on a list from before.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { AtomRegistry, toStream } from "effect/reactivity/AtomRegistry";
import * as Stream from "effect/Stream";

import { SaidHere } from "./failure-words.ts";
import { connectedSince } from "./last-visit.ts";

/**
 * The longest a press waits. After a reconnect the page shows its last answer for as long as a few
 * reads go without one, which with slow reads is longer than anyone waits for a button.
 */
const LONGEST = "30 seconds";

/**
 * Goes on at once after a good read, also while the list is only read again: a press that waited
 * would be lost if the person left the page meanwhile. `nothing` ends each sentence: "nothing was
 * removed".
 */
export const asShown = Effect.fnUntraced(function* asShown<A>(
  list: Atom.Atom<AsyncResult.AsyncResult<A, SaidHere>>,
  /** Which account it is and how it stands; undefined where the list lacks it. */
  standing: (lists: A) => string | undefined,
  nothing: string
) {
  const registry = yield* AtomRegistry;
  const last = registry.get(list);
  const since = registry.get(connectedSince);
  if (AsyncResult.isInitial(last)) {
    // Nothing was shown, so there is nothing the person can have seen differently.
    return;
  }
  if (
    AsyncResult.isSuccess(last) &&
    since !== undefined &&
    last.timestamp >= since
  ) {
    return;
  }
  const failed = AsyncResult.isFailure(last) ? last.cause : undefined;
  const before = Option.getOrUndefined(AsyncResult.value(last));
  const seen = before === undefined ? undefined : standing(before);
  registry.refresh(list);
  // The read starts a moment later, so what was there before it still is, and is no answer.
  const read = yield* toStream(registry, list).pipe(
    Stream.filter(
      (each) =>
        !each.waiting &&
        (AsyncResult.isFailure(each)
          ? each.cause !== failed
          : AsyncResult.isSuccess(each) && each.value !== before)
    ),
    Stream.runHead,
    Effect.timeoutOption(LONGEST),
    Effect.map(Option.flatten)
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
  if (now !== seen) {
    return yield* new SaidHere({
      message: `This account has changed since the page last read it, so ${nothing}. Look at it again first.`,
    });
  }
});
