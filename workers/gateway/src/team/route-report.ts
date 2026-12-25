import type { RouteAway } from "iii-effect-adapters/pool-egress";

/** Passes on what the route check found away. The writer's status is cut after
 * 1.5 seconds, so a check that passes late still leaves the pool not ready. That
 * counts as away only once everything else has passed too. Otherwise a slow page
 * would hide a fault of the pool's own. */
export const routeReport = (
  tell: ((what: RouteAway | "checking" | undefined) => void) | undefined
) => {
  let slow = false;
  return {
    checked(what: RouteAway | "slow" | "checking" | undefined) {
      slow = what === "slow";
      if (what !== "slow") {
        tell?.(what);
      }
    },
    /** After the whole status check, with what kept the pool from being ready. */
    finished(reason: string | undefined) {
      if (slow) {
        tell?.(reason === undefined ? "address_check" : undefined);
      }
    },
  };
};
