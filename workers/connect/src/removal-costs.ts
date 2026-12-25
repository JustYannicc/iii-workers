// What removing an account would end at a worker that acts later for it, such as mail it was to
// send (`connect/removal-costs`). Connect owns the contract. The service's description names each
// kind of thing and brings the words for it (`removal_costs`); its worker serves
// `removalCosts(<its name>)`, starting its handler with `yield* fromConnect`, and answers numbers.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

import { NotConnect } from "./worker-steps.ts";

export { fromConnect, NotConnect } from "./worker-steps.ts";

/** `<worker>::accounts::removal-costs`: how much of each kind would end without the account. */
export const removalCosts = (worker: string) =>
  defineFunction({
    callerBound: true,
    description:
      "How many things of each kind this worker would still do for an account, which end when the person removes it: for connect alone, asked when its page opens the Remove dialog. Numbers only, and it changes nothing. Quick: connect waits 2 seconds, then says it could not find out.",
    error: Schema.Union([NotConnect, CallFailed]),
    id: `${worker}::accounts::removal-costs`,
    input: Schema.Struct({
      account_id: Schema.String.annotate({
        description:
          "The account's own id in connect, which a rename keeps: what the worker's records name it by.",
      }),
      connected_at: Schema.String.annotate({
        description:
          "When it was first connected, which a rename keeps too: a record that has this time is this account's even where connect had to make its id again.",
      }),
    }),
    internal: true,
    observable: false,
    output: Schema.Struct({
      counts: Schema.Record(
        Schema.String,
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
      ).annotate({
        description:
          "How many there are, by each kind of removal_costs in the service's description. One left out counts as no answer.",
      }),
    }),
    readOnly: true,
  });
