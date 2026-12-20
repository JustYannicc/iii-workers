// A room without a receiver gives no evidence that its old history belongs to a new login.
// Remember the first departing login across forget and restart. The digest keeps a phone number out of
// the record, but someone who can guess the number can still check it.
import { createHash } from "node:crypto";

import { Effect } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

const scope = "messages-bridges-unbound";
const digest = (network: string, login: string) =>
  createHash("sha256")
    .update(JSON.stringify([network, login]))
    .digest("hex");

/** Until a login departs, the kept records themselves identify the owner. */
export const matchesOwner = (network: string, login: string) =>
  call(stateGet, { key: network, scope }).pipe(
    Effect.map((value) => value === null || value === digest(network, login))
  );

/** Only a keep or forget may make the binding, under the network's lock. Never overwrite it. */
export const bindOwner = (network: string, login: string) =>
  Effect.gen(function* binding() {
    const owner = yield* call(stateGet, { key: network, scope });
    const value = digest(network, login);
    if (owner === null) {
      yield* call(stateSwap, { key: network, scope, value });
    }
  });
