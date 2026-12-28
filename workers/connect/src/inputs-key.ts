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

/** The mark of the key an account has now; none for a sign-in, which only its own person renews. */
export const keyMarkOf = Effect.fnUntraced(function* keyMarkOf({
  secret,
}: Pick<AccountRecord, "secret">) {
  const name = keyName(secret);
  if (name === undefined) {
    return;
  }
  const key = yield* (yield* TokenStore).read(name);
  return Option.isSome(key) ? yield* fingerprintOf(key.value) : NO_KEY;
});

/** Whether it was asked for under another key; an ask of a connect from before says nothing of one. */
export const isOfAnotherKey = (
  { for: whom, key }: Ahead,
  mark: string | undefined
) => whom !== undefined && key !== undefined && key !== mark;
