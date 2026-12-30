// The person's answer to whose account a sign-in from their own browser is (sign-in-unconfirmed.ts):
// a yes keeps the login, as any finished sign-in is kept, and only messages sent from then on are
// raised as new; a no ends it at the network, which connect's page says before the press.
import { fromConnect } from "connect/worker-steps";
import { Effect, Option } from "effect";
import { implement } from "iii-effect";

import { confirm } from "./contracts.ts";
import type { Bridge } from "./environment.ts";
import { shownConnected } from "./health.ts";
import { Machine } from "./machine.ts";
import { networkOf } from "./networks/index.ts";
import { note } from "./shared.ts";
import { signingIn, underLock } from "./sign-in-registry.ts";
import { keepAccount, keptLogins, logoutAt } from "./sign-in-state.ts";
import { forgetUnconfirmed, unconfirmedAt } from "./sign-in-unconfirmed.ts";
import type { Unconfirmed } from "./sign-in-unconfirmed.ts";
import { ENDS, notKept } from "./sign-in-words.ts";
import { bridgeForRow } from "./sign-in.ts";

const keepIt = (bridge: Bridge, found: Unconfirmed) =>
  Effect.gen(function* keeping() {
    const { login, name, network } = found;
    const kept = yield* keepAccount(
      bridge,
      found,
      { login, network },
      // It was asked about for a name that kept none: one that keeps a login by now is another's.
      Option.none(),
      () => !signingIn(bridge)
    );
    if (!kept.kept) {
      yield* note({ not_kept: kept.why });
      if (kept.why === "ended") {
        yield* forgetUnconfirmed(found);
      }
      return { refused: { why: notKept(networkOf(network), kept) } };
    }
    yield* shownConnected(bridge, found.service, found.account);
    yield* forgetUnconfirmed(found);
    return { done: { id: login.slice(0, 200), name: name.slice(0, 200) } };
  });

const endIt = (bridge: Bridge, found: Unconfirmed) =>
  Effect.gen(function* ending() {
    // Kept since, by a yes whose note could not be taken away: a no is no way to remove an account.
    if (!(yield* keptLogins).has(`${found.network}/${found.login}`)) {
      yield* logoutAt(bridge, found.login);
    }
    yield* forgetUnconfirmed(found);
    return { over: true as const };
  });

export const confirmLive = implement(confirm, (input) =>
  Effect.gen(function* confirming() {
    yield* fromConnect;
    const { account, service, yes } = input;
    const { bridges } = yield* Machine;
    const bridge = bridgeForRow(bridges, service);
    if (bridge === undefined) {
      return { refused: { why: ENDS.noNetwork() } };
    }
    yield* note({ confirmed: yes, network: bridge.network });
    return yield* underLock(
      bridge,
      Effect.gen(function* answered() {
        const found = yield* unconfirmedAt({ account, service });
        // Answered in another tab since, or another one was brought: this answer is to neither.
        if (found?.sign_in !== input.sign_in) {
          return { over: true as const };
        }
        return yield* yes ? keepIt(bridge, found) : endIt(bridge, found);
      })
    );
  })
);
