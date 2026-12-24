// Writing the balancer's weights to the proxy, and putting everything back. The switch is a record
// in the gateway's own state, set from the Models page only (`gateway::balance::apply`), never a
// setting. The record holds what the proxy had before and every weight the gateway may have
// written, and it is saved before the proxy is touched: a value that is not in it is somebody
// else's and stays as it is, also after a crash between two writes.
import { Effect } from "effect";
import type { Mutable } from "effect/Types";

import { labelOf } from "./accounts.ts";
import type { RawEntry } from "./accounts.ts";
import type { SharesOfVendor } from "./balance-contract.ts";
import {
  DEFAULT_WEIGHT,
  entryOf,
  isOurs,
  planWeights,
  reserved,
  settled,
  weightOf,
} from "./balance-held.ts";
import {
  listAccounts,
  readAffinity,
  readStrategy,
  WEIGHTED,
  writeAffinity,
  writeStrategy,
  writeWeight,
} from "./balance-proxy.ts";
import { MIN_WRITE_GAP_SECONDS, modeOf } from "./balance-settings.ts";
import type { BalanceValues } from "./balance-settings.ts";
import type { AppliedRecord, AppliedStore } from "./balance-store.ts";
import type { Connection } from "./management.ts";
import type { Instance } from "./settings.ts";

const STRATEGY_CHANGED =
  "The proxy no longer spreads conversations by weight, because its strategy was changed outside the gateway. Nothing is written until it is weighted again.";
const STRATEGY_LEFT =
  "The proxy's strategy was changed outside the gateway, so it stays as it is.";
const AFFINITY_CHANGED =
  "Whether conversations stay on their account was changed outside the gateway, so it stays as it is.";
const weightChanged = (label: string) =>
  `The weight of ${label} was changed outside the gateway, so it stays as it is.`;
const weightWaits = (label: string) =>
  `${label} is not in the proxy's list right now, so its weight is put back once it is there again.`;
const weightLost = (label: string) =>
  `${label} is no longer in the proxy's list, so its weight could not be put back.`;

/** An account's name for a person when the proxy no longer lists it. */
const nameOf = (instance: Instance, index: string, kind: string) =>
  labelOf(instance, { auth_index: index, provider: kind });

/** What a run did with the switch on: the weights now in the proxy, and when a held one is due. */
export interface Followed {
  readonly weights: Readonly<Record<string, number>>;
  readonly dueAt?: number;
}

const keep = (store: AppliedStore, saved: AppliedRecord, next: AppliedRecord) =>
  JSON.stringify(saved) === JSON.stringify(next)
    ? Effect.void
    : store.save(next);

const withWeights = (
  record: AppliedRecord,
  weights: ReadonlyMap<string, AppliedRecord["weights"][string]>
): AppliedRecord => ({ ...record, weights: Object.fromEntries(weights) });

/**
 * Put back the weights of `kinds` that are still the gateway's own, and keep a word on the others.
 * `awake`: the proxy still goes by weights and did not before, so a 0 that did nothing then would
 * lock its account out now. It is held at 1 until everything is put back. An account that is not
 * listed stays held while the switch is on, and is given up only at the end (`final`).
 */
const restoreWeights = (
  connection: Connection,
  store: AppliedStore,
  applied: AppliedRecord,
  entries: readonly RawEntry[],
  {
    awake,
    final,
    kinds,
  }: { awake: boolean; final: boolean; kinds: (kind: string) => boolean }
) =>
  Effect.gen(function* restore() {
    const weights = new Map(Object.entries(applied.weights));
    const left = [...applied.left];
    let record = applied;
    for (const [index, held] of Object.entries(applied.weights)) {
      if (!kinds(held.kind)) {
        continue;
      }
      const entry = entryOf(entries, index);
      const label = nameOf(connection.instance, index, held.kind);
      const current = entry === undefined ? null : weightOf(entry);
      const parked = awake && held.before === 0;
      const target = parked ? DEFAULT_WEIGHT : held.before;
      if (entry === undefined) {
        if (!final) {
          continue;
        }
        left.push(weightLost(label));
      } else if (isOurs(held, current)) {
        // Also over the old weight while a write is open: that one may still arrive.
        if (current !== target || held.next !== undefined) {
          if (parked) {
            // Not the weight from before, so it is the gateway's only once the record says so.
            weights.set(index, { ...held, next: DEFAULT_WEIGHT });
            record = withWeights(record, weights);
            yield* store.save(record);
          }
          yield* writeWeight(connection, entry, target);
        }
      } else if (current !== held.before) {
        left.push(weightChanged(label));
      }
      if (parked && entry !== undefined && isOurs(held, current)) {
        weights.set(index, {
          before: held.before,
          kind: held.kind,
          written: DEFAULT_WEIGHT,
        });
      } else {
        weights.delete(index);
      }
      const next = {
        ...applied,
        left: [...left],
        weights: Object.fromEntries(weights),
      };
      yield* keep(store, record, next);
      record = next;
    }
    return record;
  });

/** Whether a provider's shares are written: named by the switch, and not off in the settings. */
const onIn =
  ({ providers }: AppliedRecord, settings: BalanceValues) =>
  (kind: string) =>
    providers.includes(kind) && modeOf(settings, kind) !== "off";

/** While the switch is on, bring the proxy's weights to the shares a run worked out. */
export const followShares = (input: {
  readonly connection: Connection;
  readonly store: AppliedStore;
  readonly applied: AppliedRecord | undefined;
  readonly vendors: readonly SharesOfVendor[];
  readonly settings: BalanceValues;
  readonly now: number;
}) =>
  Effect.gen(function* follow() {
    const { applied, connection, now, settings, store, vendors } = input;
    const followed: Mutable<Followed> = { weights: {} };
    if (applied?.state !== "on") {
      return followed;
    }
    if ((yield* readStrategy(connection)) !== WEIGHTED) {
      yield* keep(store, applied, { ...applied, notes: [STRATEGY_CHANGED] });
      return followed;
    }
    const affinityNotes =
      (yield* readAffinity(connection)) === true ? [] : [AFFINITY_CHANGED];
    // Read again right before writing: a replaced rule may have taken its time.
    const { entries } = yield* listAccounts(connection);
    const isOn = onIn(applied, settings);
    let record: AppliedRecord = {
      ...applied,
      weights: settled(applied.weights, entries, now),
    };
    const waiting = Object.entries(record.weights).filter(
      ([index, { kind }]) =>
        !isOn(kind) && entryOf(entries, index) === undefined
    );
    const said = [
      ...affinityNotes,
      ...waiting.map(([index, { kind }]) =>
        weightWaits(nameOf(connection.instance, index, kind))
      ),
    ];
    const weights = new Map<string, number>();
    for (const { accounts, kind } of vendors) {
      if (!isOn(kind)) {
        continue;
      }
      const { changedElsewhere, writes } = planWeights({
        accounts,
        entries,
        held: record.weights,
        settings,
      });
      said.push(
        ...changedElsewhere.map((entry) =>
          weightChanged(labelOf(connection.instance, entry))
        )
      );
      // Each write makes the proxy start its running totals for the provider again.
      const due =
        (applied.wroteAt[kind] ?? 0) +
        (settings.minWriteGapSeconds ?? MIN_WRITE_GAP_SECONDS) * 1000;
      if (writes.length > 0 && due > now) {
        followed.dueAt = Math.min(followed.dueAt ?? due, due);
      } else if (writes.length > 0) {
        const started: Mutable<AppliedRecord> = {
          ...record,
          weights: reserved(record.weights, kind, writes, now),
        };
        started.wroteAt = { ...started.wroteAt, [kind]: now };
        yield* store.save(started);
        for (const { entry, to } of writes) {
          yield* writeWeight(connection, entry, to);
          weights.set(entry.auth_index, to);
        }
        const written = entries.map((entry) => {
          const weight = weights.get(entry.auth_index);
          return weight === undefined ? entry : { ...entry, weight };
        });
        record = {
          ...started,
          weights: settled(started.weights, written, now),
        };
        yield* store.save(record);
      }
    }
    yield* store.save({ ...record, notes: said });
    followed.weights = Object.fromEntries(weights);
    return followed;
  });

/**
 * Put back everything the gateway wrote: the strategy first, so weights stop counting at once.
 * A step that is done leaves the record, so an interrupted one goes on where it stopped and never
 * repeats a step over what a person chose since. What was left alone stays noted.
 */
export const putBack = (
  connection: Connection,
  store: AppliedStore,
  applied: AppliedRecord
) =>
  Effect.gen(function* undo() {
    let record: AppliedRecord =
      applied.state === "leaving"
        ? applied
        : { ...applied, left: [], notes: [], state: "leaving" };
    yield* keep(store, applied, record);
    if (record.strategy !== undefined) {
      const { strategy: before, ...rest } = record;
      const strategy = yield* readStrategy(connection);
      // After a cut switch-on also over the same value: a write whose answer was given up on may
      // still wait in the proxy, and this one lands behind it.
      if (
        strategy === WEIGHTED ||
        (record.cut === true && strategy === before)
      ) {
        yield* writeStrategy(connection, before);
      }
      record =
        strategy === WEIGHTED || strategy === before
          ? rest
          : { ...rest, left: [...rest.left, STRATEGY_LEFT] };
      yield* store.save(record);
    }
    const { entries } = yield* listAccounts(connection);
    record = yield* restoreWeights(connection, store, record, entries, {
      awake: false,
      final: true,
      kinds: () => true,
    });
    if (record.affinity !== undefined) {
      const { affinity: before, ...rest } = record;
      const affinity = yield* readAffinity(connection);
      if (affinity === true) {
        yield* writeAffinity(connection, before);
      } else if (record.cut === true && affinity === before) {
        yield* writeAffinity(connection, false);
        // The proxy takes out only what is there.
        if (before === null) {
          yield* writeAffinity(connection, null);
        }
      }
      record =
        affinity === true || affinity === before
          ? rest
          : { ...rest, left: [...rest.left, AFFINITY_CHANGED] };
    }
    yield* record.left.length === 0
      ? store.forget
      : store.save({ ...record, providers: [], state: "off" });
    return record.left;
  });

/**
 * What a run owes the proxy before it asks the rule, which may fail for long: an undo that was cut,
 * and the weights of providers taken off the switch or turned off since. Answers the record as it is
 * then while the switch is on.
 */
export const settleSwitch = (
  connection: Connection,
  store: AppliedStore,
  applied: AppliedRecord | undefined,
  settings: BalanceValues,
  now: number
) =>
  Effect.gen(function* settle() {
    if (applied?.state === "leaving") {
      yield* putBack(connection, store, applied);
      return;
    }
    if (applied?.state !== "on") {
      return;
    }
    const isOn = onIn(applied, settings);
    if (Object.values(applied.weights).every(({ kind }) => isOn(kind))) {
      return applied;
    }
    const { entries } = yield* listAccounts(connection);
    return yield* restoreWeights(
      connection,
      store,
      { ...applied, weights: settled(applied.weights, entries, now) },
      entries,
      {
        awake: applied.strategy !== undefined,
        final: false,
        kinds: (kind) => !isOn(kind),
      }
    );
  });
