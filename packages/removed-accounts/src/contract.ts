// The function a worker serves to forget accounts the person removed, for its src/contracts.ts.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

/** `<worker>::on-account-removed`: exported from the worker's contracts, served by `forgetsRemoved`. */
export const accountRemoved = (worker: string) =>
  defineFunction({
    description:
      "Deletes what this worker keeps about accounts removed on Connections. It runs when connect says an account was removed, when the worker starts and every hour; agents do not call it. A rename or a new sign-in deletes nothing.",
    // state not answering: nothing more is deleted, and it is asked again.
    error: CallFailed,
    id: `${worker}::on-account-removed`,
    // Of connect's event, which account it names; without it, a look by the clock.
    input: Schema.Struct({
      input: Schema.optionalKey(
        Schema.Struct({
          account: Schema.String,
          service: Schema.String,
          status: Schema.String,
        })
      ),
    }),
    internal: true,
    onBehalf: "nobody_else",
    output: Schema.Struct({
      forgotten: Schema.Int.annotate({
        description: "Removed accounts of which nothing is left here.",
      }),
      waiting: Schema.Int.annotate({
        description:
          "Accounts asked about again soon: connect did not say whether they are still there, or something could not go yet, such as a mail being sent. A kind of record that could not be read counts as one.",
      }),
      missing: Schema.Int.annotate({
        description:
          "Accounts connect no longer names without having said it removed them: forgotten once they have been missing for a day.",
      }),
    }),
  });
