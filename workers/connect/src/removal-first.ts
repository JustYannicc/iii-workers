// What the workers of an account's services owe it and can only do while it is still there, such as
// putting snoozed conversations back in the inbox: asked for once the person has agreed to the
// removal, before anything of the account goes. It never stops the removal: what was not done is
// said afterwards, in the words of the services' descriptions (`undone`).
import { Context, Effect } from "effect";
import type { Duration } from "effect";
import { call, EvlogLogger } from "iii-effect";

import { services } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { askedAbout, canStillAsk, membersOf } from "./removal-asked.ts";
import { BEFORE_REMOVAL_SECONDS, beforeRemoval } from "./removal-costs.ts";

/** What connect waits for a worker: a reference so that a test need not wait it out. */
export const Patience = Context.Reference<Duration.Input>(
  "connect/removal-first/Patience",
  { defaultValue: () => `${BEFORE_REMOVAL_SECONDS} seconds` }
);

/** A service's kinds that are done first, with the sentences for what was not. */
const undoneOf = ({ id, removal_costs: kinds = [] }: Service) => ({
  id,
  kinds: kinds.flatMap(({ id: kind, undone }) =>
    undone === undefined ? [] : [{ ...undone, id: kind }]
  ),
});

/**
 * Asks each worker that has something to do first, and answers what was not done; undefined when
 * all of it was. A worker that cannot do it any more, as the account needs a new sign-in or the
 * service was turned off, is asked how much there is: the dialog may have been opened before that,
 * and have said otherwise. Not to be run under the lock of the account's suite: the workers do it
 * through connect, whose requests may wait for that lock.
 */
export const doneFirst = Effect.fnUntraced(function* doneFirst(
  record: AccountRecord
) {
  const members = membersOf(record, yield* services.list);
  const patience = yield* Patience;
  const [able, unable] = yield* Effect.all(
    [
      askedAbout(
        record,
        members.filter(({ id }) => canStillAsk(record, id)).map(undoneOf),
        (worker, about) =>
          call(
            beforeRemoval(worker),
            { ...about, account: record.account },
            { timeout: patience }
          ).pipe(
            Effect.map(({ counts }) => counts),
            Effect.orElseSucceed(() => ({}))
          )
      ),
      askedAbout(
        record,
        members.filter(({ id }) => !canStillAsk(record, id)).map(undoneOf)
      ),
    ],
    { concurrency: "unbounded" }
  );
  const asked = able.asked + unable.asked;
  const complete = able.complete && unable.complete;
  const says = [...able.says, ...unable.says];
  if (asked > 0) {
    (yield* EvlogLogger).set({
      connect: { before_removal: { asked, complete, undone: says.length } },
    });
  }
  return complete && says.length === 0 ? undefined : { complete, says };
});
