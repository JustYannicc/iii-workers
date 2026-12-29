// Which key an account had when its person was asked for an input that is for one person. The next key
// can be another customer's, whose user of the same id is somebody else, and one put under the same
// secret name tells connect nothing. So the ask keeps the key's fingerprint, and it is compared when the
// person gives the value and right before a request takes it along.
import { Effect, Option } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { fingerprintOf } from "./delivery-secrets.ts";
import type { Ahead } from "./inputs-ahead.ts";
import { keyName, TokenStore } from "./token-store.ts";

/** For a key that is not in the store: the one that comes is another. */
const NO_KEY = "none";

/**
 * What was seen of an account's key when it was looked at: its mark, or null for a sign-in, which has no
 * key and which only its own person renews. Not having looked is no such thing: it says nothing of a key.
 */
export interface KeySeen {
  readonly mark: string | null;
}

/** Looks which key an account has now. */
export const lookAtKey = Effect.fnUntraced(function* lookAtKey({
  secret,
}: Pick<AccountRecord, "secret">) {
  const name = keyName(secret);
  if (name === undefined) {
    return { mark: null } satisfies KeySeen;
  }
  const key = yield* (yield* TokenStore).read(name);
  const mark = Option.isSome(key) ? yield* fingerprintOf(key.value) : NO_KEY;
  return { mark } satisfies KeySeen;
});

/** Whether it was asked for under another key; an ask of a connect from before says nothing of one. */
export const isOfAnotherKey = ({ for: whom, key }: Ahead, { mark }: KeySeen) =>
  whom !== undefined && key !== undefined && key !== mark;

/** The ask, as it is asked or its value given under this key. */
export const underKey = (ahead: Ahead, { mark }: KeySeen): Ahead =>
  mark === null ? ahead : { ...ahead, key: mark };
