import type { boundAccessClient } from "access/client";
import { Effect } from "effect";
import type { Route } from "pool-routing";

import type { proxyClient } from "../proxy/client.ts";
import type { TeamConfig } from "./config.ts";

type Slots = TeamConfig["slots"];

/** Accounting covers every metered slot, including retired keys whose
 * charges still affect the shared provider budget. */
export const matchesInventory = (
  slots: Slots,
  rows: readonly Route[],
  accounting: boolean
) => {
  const expected = new Map(
    slots.flatMap((slot) =>
      accounting && !slot.service ? [] : [[slot.account, slot] as const]
    )
  );
  const seen = new Set<string>();
  for (const row of rows) {
    const slot = expected.get(row.account);
    if (
      !slot ||
      slot.provider !== row.provider ||
      slot.service !== (row.billing === "metered") ||
      slot.inactive !== (row.inactive === true) ||
      (slot.inactive && (row.connected || row.healthy)) ||
      (slot.service &&
        (row.model !== "gemini-3.6-flash" ||
          row.aliases.length !== 0 ||
          seen.has(row.account)))
    ) {
      return false;
    }
    seen.add(row.account);
  }
  return seen.size === expected.size;
};

export const vaultProbe = <E, R, V>(
  slots: Slots,
  proxy: Pick<ReturnType<typeof proxyClient>, "accounting">,
  router: {
    readonly verifyInventory: (
      routes: readonly Route[]
    ) => Effect.Effect<void, E, R>;
  },
  verify: Effect.Effect<void, unknown, V>
) =>
  Effect.gen(function* checkRestoration() {
    yield* verify;
    const rows = yield* Effect.tryPromise({
      try: async (signal) => await proxy.accounting(signal),
      catch: () => "unavailable",
    });
    if (!matchesInventory(slots, rows, true)) {
      return false;
    }
    yield* router.verifyInventory(rows);
    return true;
  }).pipe(
    Effect.timeout(5000),
    Effect.orElseSucceed(() => false)
  );

// A stopped owner asks Access nothing, so the check runs after every wait,
// immediately before the call.
export const serviceProbe = <R>(
  restored: Effect.Effect<boolean, never, R>,
  access: Pick<ReturnType<typeof boundAccessClient>, "ready">,
  stopped: () => boolean = () => false
) =>
  restored.pipe(
    Effect.flatMap((ok) =>
      ok
        ? Effect.tryPromise(async (signal) =>
            // Checked inside the call itself: nothing can yield between the
            // check and the request.
            stopped() ? false : await access.ready(signal)
          ).pipe(Effect.orElseSucceed(() => false))
        : Effect.succeed(false)
    )
  );
