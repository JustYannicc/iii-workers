import type { RouteAway } from "iii-effect-adapters/pool-egress";

import type { UsageTrouble } from "./usage-trouble.ts";
import type { OutsideWord } from "./writer-signals.ts";

/** Passes on what the pool waits for. The checks run one after the other: the
 * usage records, the route, then the vault's records, then the rest. */
export const outsideReport = (
  tell: ((what: OutsideWord | undefined) => void) | undefined
) => {
  let slow = false;
  let store = false;
  let trouble: UsageTrouble | undefined;
  const say = (what: OutsideWord | undefined) => {
    if (what !== "checking") {
      store = what === "secret_store";
    }
    tell?.(what);
  };
  return {
    /** What is wrong with the usage records, or that they are in order. */
    usage: (what: UsageTrouble | undefined) => {
      if (what ?? trouble) {
        trouble = what;
        say(what);
      }
    },
    route(what: RouteAway | "checking" | "passed" | "slow" | undefined) {
      slow = what === "slow";
      // An open route says nothing about the store, which is asked next. One
      // that failed for a reason of the pool's own takes the store's name back.
      if (what === "passed") {
        if (!store) {
          say(undefined);
        }
      } else if (what !== "slow") {
        say(what);
      }
    },
    /** Whether the check of the vault's records failed for their store alone. */
    vault(away: boolean) {
      if (away || store) {
        say(away ? "secret_store" : undefined);
      }
    },
    /** After the whole status check, with what kept the pool from being ready.
     * The writer's status is cut after 1.5 seconds, so a route check that passes
     * late still leaves the pool not ready. That counts as away only once
     * everything else has passed too. Otherwise a slow page would hide a fault
     * of the pool's own. */
    finished(reason: string | undefined) {
      // Nothing after the usage records was looked at. A request that was
      // already in can have named something else meanwhile.
      if (reason === "ledger_unavailable" && trouble) {
        say(trouble);
        return;
      }
      if (slow && !store) {
        say(reason === undefined ? "address_check" : undefined);
      }
    },
  };
};
