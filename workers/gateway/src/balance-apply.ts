// Writing the balancer's weights to the proxy, and putting everything back. The switch is a record
// in the gateway's own state, set from the Models page only (`gateway::balance::apply`), never a
// setting. The record holds what the proxy had before and every weight the gateway may have
// written, and it is saved before the proxy is touched: a value that is not in it is somebody
// else's and stays as it is, also after a crash between two writes.
import { Effect } from "effect";
import type { Mutable } from "effect/Types";

import { labelOf } from "./accounts.ts";
import type { RawEntry } from "./accounts.ts";
import { BalanceFailed } from "./balance-contract.ts";
import type { AccountShare, SharesOfVendor } from "./balance-contract.ts";
import {
  listAccounts,
  readAffinity,
  readStrategy,
  WEIGHTED,
  writeAffinity,
  writeStrategy,
  writeWeight,
} from "./balance-proxy.ts";
import { MIN_CHANGE, MIN_WRITE_GAP_SECONDS } from "./balance-settings.ts";
import type { BalanceValues } from "./balance-settings.ts";
import type { AppliedRecord, AppliedStore } from "./balance-store.ts";
import { present } from "./fields.ts";
import type { Connection } from "./management.ts";
import type { Instance } from "./settings.ts";

type Held = AppliedRecord["weights"][string];
type HeldWeights = AppliedRecord["weights"];

/** The strategies the proxy takes back when they are written; its file may name another. */
const STRATEGIES = new Set(["fill-first", "round-robin", WEIGHTED]);
/** What an account without a weight counts as in the proxy. */
const DEFAULT_WEIGHT = 1;

const weightOf = (entry: RawEntry) =>
  entry.weight === undefined ? null : Math.round(entry.weight);

const entryOf = (entries: readonly RawEntry[], index: string) =>
  entries.find(({ auth_index }) => auth_index === index);

/** What became of a write under way, by the weight the proxy has; undefined when it never arrived. */
const settledOf = (held: Held, current: number | null): Held | undefined => {
  const { before, kind, next, written } = held;
  if (next === undefined) {
    return held;
  }
  if (current === next) {
    return { before, kind, written: next };
  }
  if (written === undefined) {
    // Still the weight from before: nothing was written. Another one is somebody else's.
    return current === before ? undefined : { before, kind, written: next };
  }
  return { before, kind, written };
};

/** The record's weights with no write left open. An account the proxy no longer lists stays held. */
const settled = (weights: HeldWeights, entries: readonly RawEntry[]) =>
  Object.fromEntries(
    Object.entries(weights).flatMap(([index, held]) => {
      const entry = entryOf(entries, index);
      const known =
        entry === undefined ? held : settledOf(held, weightOf(entry));
      return known === undefined ? [] : [[index, known] as const];
    })
  );

const STRATEGY_CHANGED =
  "The proxy no longer spreads conversations by weight, because its strategy was changed outside the gateway. Switch the shares on again to continue.";
const STRATEGY_LEFT =
  "The proxy's strategy was changed outside the gateway, so it stays as it is.";
const AFFINITY_CHANGED =
  "Whether conversations stay on their account was changed outside the gateway, so it stays as it is.";
const weightChanged = (label: string) =>
  `The weight of ${label} was changed outside the gateway, so it stays as it is.`;
const weightLost = (label: string) =>
  `${label} is no longer in the proxy's list, so its weight could not be put back.`;

/** An account's name for a person when the proxy no longer lists it. */
const nameOf = (instance: Instance, index: string, kind: string) =>
  labelOf(instance, { auth_index: index, provider: kind });

export interface WeightWrite {
  readonly entry: RawEntry;
  readonly from: number | null;
  readonly to: number;
}

/**
 * Which weights to write now, and whose the gateway leaves alone. Pure. 0 means never in the
 * proxy, so it is for the accounts a person set to skip and for no other, whatever a rule or a
 * reading says; and those keep it while they cool down.
 */
export const planWeights = (input: {
  readonly accounts: readonly AccountShare[];
  readonly entries: readonly RawEntry[];
  readonly held: HeldWeights;
  readonly settings: Pick<BalanceValues, "minChange" | "pins">;
}) => {
  const { minChange = MIN_CHANGE, pins } = input.settings;
  const writes: WeightWrite[] = [];
  const changedElsewhere: RawEntry[] = [];
  for (const { index, weight } of input.accounts) {
    const entry = entryOf(input.entries, index);
    if (entry === undefined || (entry.name ?? "") === "") {
      continue;
    }
    const from = weightOf(entry);
    const held = input.held[index];
    if (held !== undefined && held.written !== from) {
      changedElsewhere.push(entry);
      continue;
    }
    const to = pins[index] === "skip" ? 0 : Math.max(1, weight);
    const now = from ?? DEFAULT_WEIGHT;
    // Never and once in a while are different things, however close the numbers are.
    const crossesNever = (to === 0) !== (now === 0);
    if (crossesNever || Math.abs(to - now) >= minChange) {
      writes.push({ entry, from, to });
    }
  }
  return { changedElsewhere, writes };
};

/** The weights with these writes under way. */
const reserved = (
  weights: HeldWeights,
  kind: string,
  writes: readonly WeightWrite[]
): HeldWeights => ({
  ...weights,
  ...Object.fromEntries(
    writes.map(({ entry, from, to }) => {
      const held = weights[entry.auth_index];
      return [
        entry.auth_index,
        held === undefined
          ? { before: from, kind, next: to }
          : { ...held, next: to },
      ];
    })
  ),
});

/** What a run did with the switch on: the weights now in the proxy, and when a held one is due. */
export interface Followed {
  readonly weights: Readonly<Record<string, number>>;
  readonly dueAt?: number;
}

const keep = (store: AppliedStore, saved: AppliedRecord, next: AppliedRecord) =>
  JSON.stringify(saved) === JSON.stringify(next)
    ? Effect.void
    : store.save(next);

/** Put back the weights of `kinds` that are still the gateway's own, and note the others. */
const restoreWeights = (
  connection: Connection,
  store: AppliedStore,
  applied: AppliedRecord,
  entries: readonly RawEntry[],
  kinds: (kind: string) => boolean
) =>
  Effect.gen(function* restore() {
    const left = new Map(Object.entries(settled(applied.weights, entries)));
    const notes = [...applied.notes];
    let record: AppliedRecord = {
      ...applied,
      weights: Object.fromEntries(left),
    };
    yield* keep(store, applied, record);
    for (const [index, held] of [...left].filter(([, { kind }]) =>
      kinds(kind)
    )) {
      const entry = entryOf(entries, index);
      const label = nameOf(connection.instance, index, held.kind);
      const current = entry === undefined ? null : weightOf(entry);
      if (entry === undefined) {
        notes.push(weightLost(label));
      } else if (current === held.written) {
        yield* writeWeight(connection, entry, held.before);
      } else if (current !== held.before) {
        notes.push(weightChanged(label));
      }
      left.delete(index);
      record = {
        ...applied,
        notes: [...notes],
        weights: Object.fromEntries(left),
      };
      yield* store.save(record);
    }
    return record;
  });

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
    const notes =
      (yield* readAffinity(connection)) === true ? [] : [AFFINITY_CHANGED];
    // Read again right before writing: a replaced rule may have taken its time.
    const { entries } = yield* listAccounts(connection);
    // A provider that was taken off the switch, when putting it back was cut short.
    let record = yield* restoreWeights(
      connection,
      store,
      { ...applied, notes },
      entries,
      (kind) => !applied.providers.includes(kind)
    );
    const said = [...record.notes];
    const weights = new Map<string, number>();
    for (const { accounts, kind } of vendors) {
      if (!applied.providers.includes(kind)) {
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
          weights: reserved(record.weights, kind, writes),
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
        record = { ...started, weights: settled(started.weights, written) };
        yield* store.save(record);
      }
    }
    yield* keep(store, { ...applied, notes }, { ...record, notes: said });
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
        : { ...applied, notes: [], state: "leaving" };
    yield* keep(store, applied, record);
    if (record.strategy !== undefined) {
      const { strategy: before, ...rest } = record;
      const strategy = yield* readStrategy(connection);
      if (strategy === WEIGHTED) {
        yield* writeStrategy(connection, before);
      }
      record =
        strategy === WEIGHTED || strategy === before
          ? rest
          : { ...rest, notes: [...rest.notes, STRATEGY_LEFT] };
      yield* store.save(record);
    }
    const { entries } = yield* listAccounts(connection);
    record = yield* restoreWeights(
      connection,
      store,
      record,
      entries,
      () => true
    );
    if (record.affinity !== undefined) {
      const { affinity: before, ...rest } = record;
      const affinity = yield* readAffinity(connection);
      if (affinity === true) {
        yield* writeAffinity(connection, before);
      }
      record =
        affinity === true || affinity === before
          ? rest
          : { ...rest, notes: [...rest.notes, AFFINITY_CHANGED] };
    }
    yield* record.notes.length === 0
      ? store.forget
      : store.save({ ...record, providers: [], state: "off" });
    return record.notes;
  });

const refuse = (connection: Connection, reason: string) =>
  new BalanceFailed({
    instance: connection.instance.name,
    reason,
    step: "switch the shares on",
  });

/**
 * Switch the writing on for `providers`. Until the proxy has taken both settings the record says
 * leaving, so a switch-on that failed or was cut is put back by the next run, never half on.
 */
export const switchOn = (
  connection: Connection,
  store: AppliedStore,
  prior: AppliedRecord | undefined,
  providers: readonly string[],
  at: string
) =>
  Effect.gen(function* enter() {
    const strategy = yield* readStrategy(connection);
    if (!STRATEGIES.has(strategy)) {
      return yield* refuse(connection, "unknown_strategy");
    }
    const affinity = yield* readAffinity(connection);
    const { entries } = yield* listAccounts(connection);
    // The strategy counts for the whole proxy: a 0 that did nothing so far would now lock one out.
    const wakes = entries.find(
      (entry) =>
        strategy !== WEIGHTED &&
        weightOf(entry) === 0 &&
        !providers.includes(entry.provider)
    );
    if (wakes !== undefined) {
      return yield* refuse(
        connection,
        `weight_0_on_${labelOf(connection.instance, wakes)}`
      );
    }
    // Switching on again takes over what somebody changed meanwhile, as the value to go back to.
    const weights = Object.fromEntries(
      Object.entries(settled(prior?.weights ?? {}, entries)).filter(
        ([index, { written }]) => {
          const entry = entryOf(entries, index);
          return entry !== undefined && weightOf(entry) === written;
        }
      )
    );
    const entering: AppliedRecord = {
      at,
      notes: [],
      providers,
      state: "leaving",
      weights,
      wroteAt: {},
      // What the gateway changed itself is no value to go back to: the one before it is.
      ...present({
        affinity: affinity === true ? prior?.affinity : affinity,
        strategy: strategy === WEIGHTED ? prior?.strategy : strategy,
      }),
    };
    yield* store.save(entering);
    // The strategy last, while every weight is still the old one.
    if (affinity !== true) {
      yield* writeAffinity(connection, true);
    }
    if (strategy !== WEIGHTED) {
      yield* writeStrategy(connection, WEIGHTED);
    }
    const on: AppliedRecord = { ...entering, state: "on" };
    yield* store.save(on);
    const { notes } = yield* restoreWeights(
      connection,
      store,
      on,
      entries,
      (kind) => !providers.includes(kind)
    );
    return notes;
  });
