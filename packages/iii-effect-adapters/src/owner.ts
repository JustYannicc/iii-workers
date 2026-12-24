/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Whose something a worker keeps is: the connected account it was read from. A record that says so
// can be deleted when the person removes that account (package removed-accounts).
import type { Effect } from "effect";
import { Schema } from "effect";
import type { CallFailed } from "iii-effect/contract";

/**
 * A connected account as a record names it. The name can be given to another account, so
 * `account_id` and `connected_at`, which connect keeps through renames and sign-ins again, say
 * which one it was.
 */
export const Owner = Schema.Struct({
  account: Schema.String,
  account_id: Schema.String,
  connected_at: Schema.String,
});
export type Owner = typeof Owner.Type;

/**
 * Whether an account found under a name now is the one a record was read from, and not another
 * signed in under that name since. Either is enough: a rename and a new sign-in keep both, and an
 * account whose id connect had to make again keeps its time.
 */
export const isSameAccount = (
  owner: Owner,
  found: {
    readonly account_id?: string | undefined;
    readonly connected_at: string;
  }
): boolean =>
  owner.account_id === found.account_id ||
  owner.connected_at === found.connected_at;

/** Something a worker keeps about accounts, and how it forgets one of them. */
export interface Kept<R = never> {
  /** Every account something is kept about, as the records say; repeats do no harm. */
  readonly owners: Effect.Effect<readonly Owner[], CallFailed, R>;
  /**
   * Deletes what is kept about this account. What cannot go yet (a mail being sent now) stays,
   * and `owners` still names the account: it is asked again soon.
   */
  readonly forget: (owner: Owner) => Effect.Effect<void, CallFailed, R>;
}
