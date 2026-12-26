import { Duration, Effect, Option } from "effect";
// What was asked for or given ahead (inputs-ahead.ts) goes when its time has come: an ask nobody
// answered, and a value given for one person that no request took with it.
import { withLogger } from "evlog/effect";

import { accountsOf, modifyAccount, now, sameAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { AHEAD } from "./input-names.ts";
import { isPast, withoutAhead } from "./inputs-ahead.ts";
import type { Ahead } from "./inputs-ahead.ts";
import { keptUnder, tellInput } from "./inputs.ts";
import { TokenStore } from "./token-store.ts";
import { changingAccount } from "./web-links.ts";

const partsOf = (key: string) => {
  const at = key.indexOf(":");
  return { name: key.slice(at + 1), service: key.slice(0, at) };
};

/** Lets go of what an account was asked for or given ahead and whose time has come. */
export const dropPast = (record: AccountRecord) =>
  Effect.gen(function* drop() {
    const at = yield* now;
    const isOver = ({ until }: Ahead) => isPast(until, at);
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
    const store = yield* TokenStore;
    const { before } = written.value;
    for (const { for: whom, given, input } of (
      before.inputs_ahead ?? []
    ).filter(isOver)) {
      const { name, service } = partsOf(input);
      if (given === true && whom !== undefined) {
        yield* store.remove(keptUnder(before.account, input, true)).pipe(
          Effect.catchTag("TokenStoreFailed", () =>
            // Off the account, no request finds it; the next start deletes it (sweepAhead).
            Effect.logWarning(
              `an input given for one person could not be deleted yet: ${service}, ${before.account}, ${name}`
            )
          )
        );
      }
      yield* tellInput(before, service, name, "not_given");
    }
    // Neither while a value is given nor while the account is removed.
  }).pipe(changingAccount(record.service));

/** Lets go of it when its time comes, while this connect runs; a start looks for what is over. */
export const dropLater = Effect.fnUntraced(function* dropLater(
  record: AccountRecord,
  until: string
) {
  const left = Date.parse(until) - Date.parse(yield* now);
  yield* dropPast(record).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("an input whose time has come was not let go of", cause)
    ),
    withLogger("connect.input-over"),
    Effect.delay(Duration.millis(Math.max(left, 0) + 1)),
    Effect.forkDetach
  );
});

/**
 * At start: what was asked for or given ahead goes when its time has come or comes, and a value no
 * account names is deleted. A connect from before these inputs leaves such a one when it writes the
 * record back or removes the account. One given just now is in the store before the account says so,
 * so what was there at first is compared with the accounts only after `wait`.
 */
export const sweepAhead = Effect.fnUntraced(function* sweepAhead(
  wait: Duration.Input
) {
  const store = yield* TokenStore;
  const kept = yield* store.readersUnder(AHEAD);
  yield* Effect.sleep(wait);
  const named = new Set<string>();
  for (const record of yield* accountsOf()) {
    for (const { given, input, until } of record.inputs_ahead ?? []) {
      if (given === true) {
        named.add(keptUnder(record.account, input, true));
      }
      yield* dropLater(record, until);
    }
  }
  for (const { name } of kept) {
    if (!named.has(name)) {
      yield* store.remove(name);
    }
  }
});
