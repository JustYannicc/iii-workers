import { Schema } from "effect";

/** A change that has not ended yet holds the account. It may still leave the
 * record as it is, so this says nothing against it. */
export class AccountBusy extends Schema.TaggedError<AccountBusy>()(
  "AccountBusy",
  {}
) {}
