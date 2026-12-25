// What removing an account would end at a worker that acts later for it, such as mail it was to
// send (`connect/removal-costs`). Connect owns the contract. The service's description names each
// kind of thing and brings the words for it (`removal_costs`); its worker serves
// `removalCosts(<its name>)`, starting its handler with `yield* fromConnect`, and answers numbers.
// For a kind with `undone` it serves `beforeRemoval(<its name>)` the same way, asked once the person
// has agreed.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

import { NotConnect } from "./worker-steps.ts";

export { fromConnect, NotConnect } from "./worker-steps.ts";

const accountId = Schema.String.annotate({
  description:
    "The account's own id in connect, which a rename keeps: what the worker's records name it by.",
});
const connectedAt = Schema.String.annotate({
  description:
    "When it was first connected, which a rename keeps too: a record that has this time is this account's even where connect had to make its id again.",
});
const countOf = (description: string) =>
  Schema.Struct({
    counts: Schema.Record(
      Schema.String,
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
    ).annotate({ description }),
  });

/** `<worker>::accounts::removal-costs`: how much of each kind would end without the account. */
export const removalCosts = (worker: string) =>
  defineFunction({
    callerBound: true,
    description:
      "How many things of each kind this worker would still do for an account, which end when the person removes it: for connect alone, asked when its page opens the Remove dialog. Numbers only, and it changes nothing. Quick: connect waits 2 seconds, then says it could not find out.",
    error: Schema.Union([NotConnect, CallFailed]),
    id: `${worker}::accounts::removal-costs`,
    input: Schema.Struct({ account_id: accountId, connected_at: connectedAt }),
    internal: true,
    observable: false,
    output: countOf(
      "How many there are, by each kind of removal_costs in the service's description. One left out counts as no answer."
    ),
    readOnly: true,
  });

/** How long connect waits for `before-removal`, with the person waiting for the removal. */
export const BEFORE_REMOVAL_SECONDS = 15;

/** `<worker>::accounts::before-removal`: what it owes the account, done while it is still there. */
export const beforeRemoval = (worker: string) =>
  defineFunction({
    callerBound: true,
    description: `Does what this worker owes an account while the account can still be asked, once the person has agreed to remove it: for connect alone, right before it removes the account. Answers how many of each kind it could not do. connect waits ${BEFORE_REMOVAL_SECONDS} seconds, then removes the account all the same.`,
    error: Schema.Union([NotConnect, CallFailed]),
    id: `${worker}::accounts::before-removal`,
    input: Schema.Struct({
      account: Schema.String.annotate({
        description:
          "What the account is called now, to ask for it by: a record may still have the name from before a rename.",
      }),
      account_id: accountId,
      connected_at: connectedAt,
    }),
    internal: true,
    observable: false,
    onBehalf: "nobody_else",
    output: countOf(
      "How many were not done, by each kind of removal_costs that has undone. One left out counts as no answer."
    ),
  });
