// The latest snapshot and the current rule issue per instance live in iii's state.
import { createHash } from "node:crypto";

import { Effect, Option, Schema, Semaphore } from "effect";
import { KeyValueStore } from "effect/persistence";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import { BalanceFailed, VendorResult } from "./balance-contract.ts";
import type { VendorOutcome } from "./balance-contract.ts";
import type { Instance } from "./settings.ts";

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

/** The switch and what to go back to (balance-apply.ts). No providers: putting back is under way. */
export const Applied = Schema.Struct({
  at: Schema.String,
  /** What the proxy had before; absent when the gateway changed nothing there. */
  affinity: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  strategy: Schema.optionalKey(Schema.String),
  /** What a person should know: something changed outside the gateway and was left alone. */
  notes: Schema.Array(Schema.String),
  providers: Schema.Array(Schema.String),
  /**
   * By account index: the weight before the gateway's first write, and the last it wrote. `from`
   * is there while a write is under way: what the proxy still has when it never arrived.
   */
  weights: Schema.Record(
    Schema.String,
    Schema.Struct({
      before: Schema.NullOr(Schema.Int),
      from: Schema.optionalKey(Schema.NullOr(Schema.Int)),
      kind: Schema.String,
      written: Schema.Int,
    })
  ),
  /** By provider: when its weights were last written, in milliseconds. */
  wroteAt: Schema.Record(Schema.String, Schema.Int),
});
export type AppliedRecord = typeof Applied.Type;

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

/**
 * The switch's record for one proxy address. An instance pointed at another proxy starts without
 * one, so a value never reaches a proxy it was not read from, and the first keeps its way back.
 */
export const appliedStore = ({ name, url }: Pick<Instance, "name" | "url">) =>
  Effect.gen(function* openApplied() {
    const kv = yield* KeyValueStore.KeyValueStore;
    const records = KeyValueStore.toSchemaStore(kv, Applied);
    const address = createHash("sha256")
      .update(new URL(url).href)
      .digest("hex");
    const key = `applied/${name}/${address}`;
    return {
      forget: kv
        .remove(key)
        .pipe(Effect.mapError(failed(name, "forget what was applied"))),
      read: records
        .get(key)
        .pipe(
          Effect.map(Option.getOrUndefined),
          Effect.mapError(failed(name, "read what was applied"))
        ),
      save: (record: AppliedRecord) =>
        records
          .set(key, record)
          .pipe(Effect.mapError(failed(name, "keep what is applied"))),
    };
  });
export type AppliedStore = Effect.Success<ReturnType<typeof appliedStore>>;
