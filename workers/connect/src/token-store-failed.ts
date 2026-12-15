// The token store's failure. Built only by failures.ts, from connect's own words.
import { Schema } from "effect";

import { SaidReason, SaidSpec } from "./said-spec.ts";

/** What connect asked of the token store. */
const Operation = Schema.Literals([
  "delete a sign-in",
  "list who may read the secrets",
  "move an input",
  "read a sign-in",
  "read who may read a secret",
  "save a sign-in",
  "set who may read a secret",
]);
export type StoreOperation = typeof Operation.Type;

/** iii's secrets worker did not do what connect asked of it, and why, in connect's words. */
export class TokenStoreFailed extends Schema.TaggedError<TokenStoreFailed>()(
  "TokenStoreFailed",
  {
    operation: Operation,
    reason: SaidReason,
    said: Schema.optionalKey(SaidSpec),
  }
) {
  override get message() {
    return `the token store could not ${this.operation}: ${this.reason}`;
  }
}
