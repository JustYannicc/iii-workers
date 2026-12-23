// Check now on an account's row: the bridge is asked for its logins, and the answer is how the one
// this account keeps is, as a status read tells connect (healthOf). It works when connected or only
// warned of an end, and does not only when it needs a new sign-in. Nothing is said of one between the two (on its way, a fault
// the bridge cannot name, held back by its network), nor when the bridge does not answer in time.
import { fromConnect, StepUnavailable } from "connect/worker-steps";
import { Duration, Effect } from "effect";
import { implement } from "iii-effect";

import { loginsOf } from "./bridges.ts";
import { check } from "./contracts.ts";
import { Machine } from "./machine.ts";
import { healthOf } from "./portals.ts";
import { settings } from "./settings.ts";
import { note } from "./shared.ts";
import { keptAccounts } from "./sign-in-state.ts";
import { bridgeForRow } from "./sign-in.ts";

const notAnswered = () =>
  new StepUnavailable({ reason: "This network did not answer just now." });

const unsaid = () =>
  new StepUnavailable({
    reason: "It can't be said just now whether this account works.",
  });

export const checkLive = implement(check, ({ account, service }) =>
  Effect.gen(function* checking() {
    yield* fromConnect;
    const { bridges } = yield* Machine;
    const bridge = bridgeForRow(bridges, service);
    if (bridge === undefined) {
      return yield* notAnswered();
    }
    const { foundSeconds } = yield* settings.get;
    const [logins, kept] = yield* Effect.all(
      [
        loginsOf(bridge).pipe(Effect.timeout(Duration.seconds(foundSeconds))),
        keptAccounts,
      ],
      { concurrency: "unbounded" }
    ).pipe(Effect.mapError(notAnswered));
    const own = kept.find(
      (each) => each.account === account && each.service === service
    );
    // An account this worker does not keep has no login that could work.
    const health = healthOf(
      bridge.network,
      logins.find((login) => login.id === own?.kept.login)
    );
    yield* note({ health, network: bridge.network });
    if (health === "unsaid") {
      return yield* unsaid();
    }
    return { works: health === "works" };
  })
);
