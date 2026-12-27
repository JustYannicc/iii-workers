// The hub checked the account before asking us. Keep, forget and logout share this lock
// with the final check and the write. A scan can finish outside the lock, so an unbound
// room also refuses writes while a sign-in runs (mautrix-go v0.33.0 bridgev2/portal.go:672-702).
import { Effect } from "effect";
import { Refused } from "messages/backend";

import { whoamiOf } from "./bridges.ts";
import { BACKEND } from "./http.ts";
import { bridgeOf } from "./machine.ts";
import { networkOf } from "./networks/index.ts";
import { isOrder } from "./orders.ts";
import {
  accountOf,
  accountParts,
  networkName,
  portalInfo,
  signInAt,
} from "./portals.ts";
import { eligibleOwner, note, snapshot } from "./shared.ts";
import { dispatch, signingIn } from "./sign-in-registry.ts";
import { keptLogins } from "./sign-in-state.ts";
import { ENDS } from "./sign-in-words.ts";

interface Target {
  readonly chat: string;
  readonly account: string;
}

const changed = (label: string) =>
  new Refused({
    backend: BACKEND,
    reason: `The sending account for this ${label} chat could not be confirmed. Open the chat again.`,
  });

/**
 * Runs a write as the account the hub checked, once all of that still holds. `words` is every text the
 * message could begin with: one the bridge would take as an order to itself is refused here, before
 * anything is uploaded or sent.
 */
export const writeAs = <A, E, R>(
  input: Target,
  write: Effect.Effect<A, E, R>,
  words: readonly string[] = []
) =>
  Effect.gen(function* writing() {
    const parts = accountParts(input.account);
    if (parts === undefined) {
      return yield* changed("message");
    }
    const { network, login } = parts;
    const bridge = yield* bridgeOf(network, "write");
    const refused = changed(networkName(network));
    yield* note({ network });
    return yield* dispatch(
      bridge,
      Effect.gen(function* checked() {
        const rooms = yield* snapshot([input.chat]);
        const info = portalInfo(rooms[input.chat]?.state?.events ?? []);
        if (
          info?.network !== network ||
          (info.receiver !== undefined && info.receiver !== login)
        ) {
          return yield* refused;
        }
        const kept = yield* keptLogins.pipe(Effect.mapError(() => refused));
        if (!kept.has(`${network}/${login}`)) {
          return yield* refused;
        }
        if (info.receiver === undefined) {
          const eligible = yield* eligibleOwner(network, login, kept).pipe(
            Effect.mapError(() => refused)
          );
          if (signingIn(bridge) || !eligible) {
            return yield* refused;
          }
        }
        const { logins: listed, prefix } = yield* whoamiOf(bridge);
        if (words.some((each) => isOrder(each, prefix))) {
          const { label } = networkOf(network);
          return yield* new Refused({
            backend: BACKEND,
            reason: `nothing was sent: a text or file name that begins like this one is an order to the ${label} bridge, which would run it and send nothing. Begin it with another word`,
          });
        }
        const current = listed.find((each) => each.id === login);
        if (signInAt(network, current) === "held") {
          // The homeserver would take the message and the bridge never send it on, which the send's
          // own answer does not say.
          return yield* new Refused({
            backend: BACKEND,
            reason: ENDS.heldBack(networkOf(network).label),
          });
        }
        if (
          current === undefined ||
          accountOf(network, current).status === "needs_person" ||
          (info.receiver === undefined && listed.length !== 1)
        ) {
          return yield* refused;
        }
        return yield* write;
      })
    );
  });
