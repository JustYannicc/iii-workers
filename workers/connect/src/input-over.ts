// What was asked for or given ahead (inputs-ahead.ts) goes when its time has come: an ask nobody
// answered, and a value given for one person that no request took with it.
import { Duration, Effect, Option } from "effect";
import { withLogger } from "evlog/effect";

import {
  accountsOf,
  modifyAccount,
  now,
  sameAccount,
  services,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { isPast, partsOf, withoutAhead } from "./inputs-ahead.ts";
import type { Ahead } from "./inputs-ahead.ts";
import { deleteUnnamed, letGo, whileHeld } from "./inputs-kept.ts";
import { isOfAnotherKey } from "./inputs-key.ts";
import type { KeySeen } from "./inputs-key.ts";
import { tellInput, withoutGiven } from "./inputs.ts";

/** Takes off an account what is over, and lets go of it, for one that holds the account already. */
const dropHeld = Effect.fnUntraced(function* dropHeld(
  record: AccountRecord,
  isOver: (ahead: Ahead) => boolean
) {
  const written = yield* modifyAccount(record, (current) => {
    const over = (current.inputs_ahead ?? []).filter(isOver);
    return sameAccount(current, record) && over.length > 0
      ? Option.some(
          withoutAhead(
            current,
            over.map(({ input }) => input)
          )
        )
      : Option.none();
  });
  if (Option.isNone(written)) {
    return;
  }
  const { before } = written.value;
  for (const { for: whom, given, input } of (before.inputs_ahead ?? []).filter(
    isOver
  )) {
    const { name, service } = partsOf(input);
    if (given === true && whom !== undefined) {
      yield* letGo({ input, isForOne: true, record: before });
    }
    yield* tellInput(before, service, name, "not_given");
  }
});

/** `dropPast` for one that holds the account already. */
export const dropPastHeld = Effect.fnUntraced(function* dropPastHeld(
  record: AccountRecord
) {
  const at = yield* now;
  yield* dropHeld(record, ({ until }) => isPast(until, at));
});

/** The same for what is for one person and was asked for under another key than this one. */
export const dropOfAnotherKey = (record: AccountRecord, seen: KeySeen) =>
  dropHeld(record, (ahead) => isOfAnotherKey(ahead, seen));

/**
 * Lets go of what an account was asked for or given ahead and whose time has come. Neither while a
 * value is given nor while the account is removed.
 */
export const dropPast = (record: AccountRecord) =>
  dropPastHeld(record).pipe(whileHeld(record.service));

/** Lets go of it when its time comes, while this connect runs. */
export const dropLater = Effect.fnUntraced(function* dropLater(
  record: AccountRecord,
  until: string
) {
  const left = Date.parse(until) - Date.parse(yield* now);
  yield* dropPast(record).pipe(
    Effect.catchCause((cause) =>
      // The regular look finds it still there.
      Effect.logWarning("an input whose time has come was not let go of", cause)
    ),
    withLogger("connect.input-over"),
    Effect.delay(Duration.millis(Math.max(left, 0) + 1)),
    Effect.forkDetach
  );
});

/**
 * Lets go of what an account was given before the service said that the input is for one person: no
 * request can carry it any more.
 */
const dropOlder = Effect.fnUntraced(function* dropOlder(record: AccountRecord) {
  for (const input of record.inputs ?? []) {
    const { name, service } = partsOf(input);
    const described = Option.getOrUndefined(yield* services.get(service));
    const isForOne =
      described?.api.inputs?.find((each) => each.name === name)?.for_whom ===
      true;
    if (!isForOne) {
      continue;
    }
    const written = yield* modifyAccount(record, (current) =>
      sameAccount(current, record) && current.inputs?.includes(input) === true
        ? Option.some(withoutGiven(current, input))
        : Option.none()
    );
    if (Option.isSome(written)) {
      yield* letGo({ input, isForOne: false, record });
      yield* tellInput(record, service, name, "not_given");
    }
  }
});

/**
 * The regular look, at every scheduled check: what is over and still there, because this connect did
 * not run then or something did not answer, what no request can carry, and what no account names.
 * Never fails.
 */
export const lookThroughInputs = Effect.gen(function* lookThroughInputs() {
  const at = yield* now;
  for (const record of yield* accountsOf()) {
    if ((record.inputs_ahead ?? []).some(({ until }) => isPast(until, at))) {
      yield* dropPast(record);
    }
    if ((record.inputs ?? []).length > 0) {
      yield* dropOlder(record).pipe(whileHeld(record.service));
    }
  }
  yield* deleteUnnamed;
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("the inputs given ahead were not looked through", cause)
  )
);

/** At start: what is not over yet goes at its time again, and the first look follows. */
export const resumeAhead = Effect.gen(function* resumeAhead() {
  for (const record of yield* accountsOf()) {
    for (const { until } of record.inputs_ahead ?? []) {
      yield* dropLater(record, until);
    }
  }
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning(
      "inputs given ahead have no timer after this start",
      cause
    )
  ),
  Effect.andThen(lookThroughInputs)
);
