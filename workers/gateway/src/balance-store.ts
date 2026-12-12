// The latest snapshot and the current rule issue per instance live in iii's state.
import { Effect, Option, Schema, Semaphore } from "effect";
import { KeyValueStore } from "effect/persistence";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import { BalanceFailed, VendorResult } from "./balance-contract.ts";
import type { VendorOutcome } from "./balance-contract.ts";

export const BALANCE_SCOPE = "gateway.balance";

export const balanceStoreLayer = keyValueStore({ scope: BALANCE_SCOPE });

const operations = new Map<string, Semaphore.Semaphore>();

/** Serialize runs so an older result cannot overwrite a newer one. */
export const balanceLock = (instance: string) => {
  const lock = operations.get(instance) ?? Semaphore.makeUnsafe(1);
  operations.set(instance, lock);
  return lock;
};

const failed = (instance: string, step: string) => () =>
  new BalanceFailed({ instance, reason: "state_failed", step });

const VendorSnapshot = Schema.Array(VendorResult);

/** The balancer's store for one instance. */
export const balanceStore = (instance: string) =>
  Effect.gen(function* openStore() {
    const kv = yield* KeyValueStore.KeyValueStore;
    const snapshot = KeyValueStore.toSchemaStore(kv, VendorSnapshot);
    const snapshotKey = `snapshot/${instance}`;
    const prefix = `latest/${instance}/`;
    const latest = KeyValueStore.toSchemaStore(
      KeyValueStore.prefix(kv, prefix),
      VendorResult
    );
    const get = <A, E>(
      step: string,
      effect: Effect.Effect<Option.Option<A>, E>
    ) =>
      effect.pipe(
        Effect.map(Option.getOrUndefined),
        Effect.mapError(failed(instance, step))
      );
    const put = <E>(step: string, effect: Effect.Effect<void, E>) =>
      effect.pipe(Effect.mapError(failed(instance, step)));
    return {
      issue: kv
        .get(`issue/${instance}`)
        .pipe(Effect.mapError(failed(instance, "read the balancing issue"))),
      saveIssue: (issue: string) =>
        put("keep the balancing issue", kv.set(`issue/${instance}`, issue)),
      clearIssue: put(
        "clear the balancing issue",
        kv.remove(`issue/${instance}`)
      ),
      /** Every vendor's latest result, by vendor. */
      latestAll: Effect.gen(function* readAll() {
        const saved = yield* get(
          "read the latest snapshot",
          snapshot.get(snapshotKey)
        );
        if (saved !== undefined) {
          return saved;
        }
        // Read the old per-vendor entries until the first successful snapshot.
        const keys = yield* kv.keys.pipe(
          Effect.mapError(failed(instance, "list results"))
        );
        const kinds = keys
          .filter((key) => key.startsWith(prefix))
          .map((key) => key.slice(prefix.length));
        const found = yield* Effect.forEach(kinds.toSorted(), (kind) =>
          get("read the latest result", latest.get(kind))
        );
        return found.filter(
          (result): result is VendorOutcome => result !== undefined
        );
      }),
      saveLatest: (results: readonly VendorOutcome[]) =>
        put(
          "keep the snapshot",
          snapshot.set(
            snapshotKey,
            results.toSorted((a, b) => a.kind.localeCompare(b.kind))
          )
        ),
    };
  });
