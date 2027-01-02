// The tools of a service turned off for an account whose agents use them. Where the person chose that
// agents then go on with the API, that is a change they have to see like any other: it opens nothing
// until it is in the account's list of changes (token-use.ts). Turning them off puts it there at
// once, and every round of checks whatever got past that.
import { Clock, Effect } from "effect";
import { callerConnection, knownCaller } from "iii-effect";

import { accountsOf, now } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { listToolsOff } from "./agents-way.ts";
import { opensWhenOff } from "./token-use.ts";

/** Who asks for a change, as the list of changes says it. */
export const askedBy = Effect.gen(function* askedBy() {
  return (yield* knownCaller).name ?? (yield* callerConnection) ?? "connect";
});

/** The time of the change it put in the list; nothing where there was none, or it has to wait. */
export const noteToolsOff = Effect.fnUntraced(
  function* noteToolsOff(record: AccountRecord, by: string) {
    const at = yield* Clock.currentTimeMillis;
    return yield* listToolsOff(
      record,
      (way) => opensWhenOff(way, at),
      yield* now,
      by
    );
  },
  Effect.catchCause((cause) =>
    Effect.logWarning(
      "that the tools were turned off is not in the list yet; the next check tries again",
      cause
    ).pipe(Effect.as(undefined))
  )
);

/** Lists, each round of checks, what was turned off and is not in the list. */
export const noteEveryToolsOff = Effect.gen(function* noteEvery() {
  for (const record of yield* accountsOf()) {
    yield* noteToolsOff(record, "connect");
  }
});
