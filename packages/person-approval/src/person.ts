// "To the person themselves": a message a function sends to the person whose account it acts for
// (a reminder to their own inbox, a note in their own chat) needs no approval, because it reaches
// nobody else. That holds only when the recipient is the owner of the very account the call acts
// for, never someone an argument names. `thePerson` reads that account from the call itself and
// its owner from Connect's record of it.
//
// Connect's record is as trustworthy as iii's state worker: any worker on the engine can rewrite
// it (see Connect's README, Trust). Against an agent it holds; against a worker on the engine,
// nothing here does.
import { getAccount } from "connect/contracts";
import { Effect, Predicate, Schema } from "effect";
import { call, CurrentInvocation } from "iii-effect";

/** Who an account belongs to: its id at the service (an address or a user id) and its name. */
export interface Person {
  readonly account: string;
  readonly service: string;
  /** How the service identifies the person: send to this, for a message to themselves. */
  readonly id: string;
  /** How the person recognises the account, such as an email address. */
  readonly name: string;
}

/** The account has no owner on record: nothing can be sent "to the person" from it. */
export class NoPerson extends Schema.TaggedError<NoPerson>()("NoPerson", {
  message: Schema.String,
}) {}

/** The `account` the call acts for, as it arrived: absent means the service's default account. */
const accountOfCall = CurrentInvocation.pipe(
  Effect.map((invocation) => {
    const payload: unknown = invocation?.payload;
    return Predicate.hasProperty(payload, "account") &&
      typeof payload.account === "string"
      ? payload.account
      : undefined;
  })
);

/**
 * The person the account this very call acts for belongs to (its `account` argument, else the
 * service's default account), from Connect. A function marked `onBehalf: "sends_to_person"` sends
 * to the returned `id` and takes no recipient argument; anything that sends elsewhere is
 * `onBehalf: "sends"` and calls `requirePersonApproval`. Fails with `NoPerson` when Connect's
 * record names nobody.
 */
export const thePerson = (ref: { readonly service: string }) =>
  Effect.gen(function* person() {
    const account = yield* accountOfCall;
    const found = yield* call(getAccount, {
      service: ref.service,
      ...(account === undefined ? {} : { account }),
    }).pipe(
      Effect.catchTag("AccountNotFound", (failure) =>
        Effect.fail(
          "sign_in_url" in failure
            ? failure
            : new NoPerson({ message: failure.message })
        )
      )
    );
    if (found.identity === undefined || found.identity.id.trim() === "") {
      return yield* new NoPerson({
        message: `${ref.service} account ${found.account} has no owner on record, so nothing is sent to "the person" from it.`,
      });
    }
    return {
      account: found.account,
      id: found.identity.id.trim(),
      name: found.identity.name,
      service: ref.service,
    } satisfies Person;
  });
