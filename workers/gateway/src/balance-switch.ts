// Switching the writing of shares on, for the Models page: refuse what could not be undone or would
// lock an account out, note what the proxy has, then change its two settings. balance-apply.ts
// follows the shares from there and puts everything back.
import { Effect } from "effect";

import { labelOf } from "./accounts.ts";
import type { RawEntry } from "./accounts.ts";
import { BalanceFailed } from "./balance-contract.ts";
import { DEFAULT_WEIGHT, entryOf, isOurs, weightOf } from "./balance-held.ts";
import {
  listAccounts,
  readAffinity,
  readStrategy,
  WEIGHTED,
  writeAffinity,
  writeStrategy,
  writeWeight,
} from "./balance-proxy.ts";
import { modeOf } from "./balance-settings.ts";
import type { BalanceValues } from "./balance-settings.ts";
import type { AppliedRecord, AppliedStore } from "./balance-store.ts";
import { present } from "./fields.ts";
import type { Connection } from "./management.ts";

/** The strategies the proxy takes back when they are written; its file may name another. */
const STRATEGIES = new Set(["fill-first", "round-robin", WEIGHTED]);

const refuse = (connection: Connection, reason: string) =>
  new BalanceFailed({
    instance: connection.instance.name,
    reason,
    step: "switch the shares on",
  });

/**
 * Switch the writing on for `provider`, beside those of `providers` it is on for already. While the
 * proxy has not taken both settings the record says leaving, so a switch-on that failed or was cut
 * is put back by the next run, never half on.
 */
export const switchOn = (
  connection: Connection,
  store: AppliedStore,
  prior: AppliedRecord | undefined,
  {
    at,
    provider,
    providers,
    settings,
  }: {
    readonly at: string;
    readonly provider: string;
    /** All of them, the new one too. */
    readonly providers: readonly string[];
    readonly settings: BalanceValues;
  }
) =>
  Effect.gen(function* enter() {
    if (modeOf(settings, provider) === "off") {
      return yield* refuse(connection, `mode_off_for_${provider}`);
    }
    const strategy = yield* readStrategy(connection);
    if (!STRATEGIES.has(strategy)) {
      return yield* refuse(connection, "unknown_strategy");
    }
    const affinity = yield* readAffinity(connection);
    const { entries } = yield* listAccounts(connection);
    const held = prior?.weights ?? {};
    const ownsNow = (entry: RawEntry) => {
      const mine = held[entry.auth_index];
      return mine !== undefined && isOurs(mine, weightOf(entry));
    };
    // The strategy counts for the whole proxy: a 0 that did nothing so far would now lock one out.
    // One of the gateway's own is put back by the next run.
    const asleep = entries.filter(
      (entry) =>
        strategy !== WEIGHTED && weightOf(entry) === 0 && !ownsNow(entry)
    );
    const wakes = asleep.find((entry) => entry.provider !== provider);
    if (wakes !== undefined) {
      return yield* refuse(
        connection,
        `weight_0_on_${labelOf(connection.instance, wakes)}`
      );
    }
    // Switching a provider on again takes over what somebody changed on it meanwhile, as the value to
    // go back to. What is not listed now, and what is held of another provider, stays as it is: a
    // weight changed by hand there is still somebody else's.
    const weights = Object.fromEntries(
      Object.entries(held).filter(([index, { kind }]) => {
        const entry = entryOf(entries, index);
        return entry === undefined || kind !== provider || ownsNow(entry);
      })
    );
    const on: AppliedRecord = {
      at,
      left: [],
      notes: [],
      providers,
      state: "on",
      weights,
      // The other provider's next write still waits for its gap.
      wroteAt: Object.fromEntries(
        Object.entries(prior?.wroteAt ?? {}).filter(
          ([kind]) => kind !== provider
        )
      ),
      // What the gateway changed itself is no value to go back to: the one before it is.
      ...present({
        affinity: affinity === true ? prior?.affinity : affinity,
        strategy: strategy === WEIGHTED ? prior?.strategy : strategy,
      }),
    };
    // Raised while weights still do nothing, so that no failed run later leaves one at 0.
    const raisedAs = (written: Partial<AppliedRecord["weights"][string]>) => ({
      ...weights,
      ...Object.fromEntries(
        asleep.map(({ auth_index: index, provider: kind }) => [
          index,
          { before: 0, kind, ...written },
        ])
      ),
    });
    if (affinity !== true || strategy !== WEIGHTED) {
      yield* store.save({
        ...on,
        cut: true,
        state: "leaving",
        weights: raisedAs({ next: DEFAULT_WEIGHT, since: Date.parse(at) }),
      });
    }
    for (const entry of asleep) {
      yield* writeWeight(connection, entry, DEFAULT_WEIGHT);
    }
    // The strategy last, while every weight is still the old one.
    if (affinity !== true) {
      yield* writeAffinity(connection, true);
    }
    if (strategy !== WEIGHTED) {
      yield* writeStrategy(connection, WEIGHTED);
    }
    yield* store.save({
      ...on,
      weights: raisedAs({ written: DEFAULT_WEIGHT }),
    });
  });
