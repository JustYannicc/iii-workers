// Check now on an account's row: the bridge is asked for its logins, and the answer is how the one
// this account keeps is (healthOf). It works when connected or only warned of an end, and does not
// only when it needs a new sign-in. Neither is true of one its network holds back: connect is told
// that by itself (health.ts), so the row says it at once, and the answer is none. Nor is there one
// for a login on its way or with a fault the bridge cannot name, or when no bridge answers in time.
import { fromConnect, StepUnavailable } from "connect/worker-steps";
import { Duration, Effect } from "effect";
import { implement } from "iii-effect";

import { check } from "./contracts.ts";
import { answeredConnect, tellOf } from "./health.ts";
import { Machine } from "./machine.ts";
import { healthOf, seenAt } from "./portals.ts";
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
    const [seen, kept] = yield* Effect.all(
      [
        seenAt(bridge).pipe(Effect.timeout(Duration.seconds(foundSeconds))),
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
      seen.logins.find((login) => login.id === own?.kept.login)
    );
    yield* note({ health, network: bridge.network });
    if (health === "works" || health === "sign_in_again") {
      if (own !== undefined) {
        yield* answeredConnect(seen, service, account);
      }
      return { works: health === "works" };
    }
    if (health === "held" && own !== undefined) {
      yield* tellOf(seen, own, 0);
    }
    return yield* unsaid();
  })
);
