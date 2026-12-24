// Writing the balancer's weights to the proxy, and putting everything back. The switch is a record
// in the gateway's own state, set from the Models page only (`gateway::balance::apply`), never a
// setting. The record holds what the proxy had before and every weight the gateway may have
// written, and it is saved before the proxy is touched: a value that is not in it is somebody
// else's and stays as it is, also after a crash between two writes.
import { Effect, Schema } from "effect";
import type { Mutable } from "effect/Types";

import { labelOf, readAccounts } from "./accounts.ts";
import type { RawEntry } from "./accounts.ts";
import { BalanceFailed } from "./balance-contract.ts";
import type { AccountShare, SharesOfVendor } from "./balance-contract.ts";
import type { BalanceValues } from "./balance-settings.ts";
import type { AppliedRecord, AppliedStore } from "./balance-store.ts";
import { UnexpectedAnswer } from "./failures.ts";
import type { InstanceUnreachable, ManagementRefused } from "./failures.ts";
import { present } from "./fields.ts";
import type { Connection } from "./management.ts";

type Written = AppliedRecord["weights"][string];
type ManagementFailure =
  | InstanceUnreachable
  | ManagementRefused
  | UnexpectedAnswer;

/** The one strategy of the proxy that reads weights; under the others they do nothing. */
const WEIGHTED = "weighted-round-robin";
const AFFINITY = "config/routing/session-affinity";
/** What an account without a weight counts as in the proxy. */
const DEFAULT_WEIGHT = 1;

const Anything = Schema.Unknown;
const Strategy = Schema.Struct({ strategy: Schema.String });

/** A failed call as its kind and status: the proxy's own words can hold an account's file name. */
const failing =
  (connection: Connection, step: string) =>
  <A, R>(effect: Effect.Effect<A, ManagementFailure, R>) =>
    effect.pipe(
      Effect.mapError((failure) => {
        const details = {
          instance: connection.instance.name,
          reason: failure._tag,
          step,
        };
        return new BalanceFailed(
          "status" in failure ? { ...details, status: failure.status } : details
        );
      })
    );

const readStrategy = (connection: Connection) =>
  connection.read("routing/strategy", Strategy).pipe(
    Effect.map(({ body }) => body.strategy),
    failing(connection, "read the routing strategy")
  );

const writeStrategy = (connection: Connection, value: string) =>
  connection
    .write("PUT", "routing/strategy", Anything, { body: { value } })
    .pipe(failing(connection, "write the routing strategy"));

/** Whether conversations stay on their account; null when the proxy's file does not say. */
const readAffinity = (connection: Connection) =>
  connection.read(AFFINITY, Schema.Boolean, {}, "v8").pipe(
    Effect.map(({ body }): boolean | null => body),
    Effect.catchIf(
      (failure) =>
        failure instanceof UnexpectedAnswer && failure.status === 404,
      () => Effect.succeed(null)
    ),
    failing(connection, "read whether conversations stay")
  );

const writeAffinity = (connection: Connection, value: boolean | null) =>
  (value === null
    ? connection.write("DELETE", AFFINITY, Anything, { api: "v8" })
    : connection.write("PATCH", AFFINITY, Anything, { api: "v8", body: value })
  ).pipe(failing(connection, "write whether conversations stay"));

/** One account's weight; null takes it out. The proxy knows an account by its file name. */
const writeWeight = (
  connection: Connection,
  entry: RawEntry,
  weight: number | null
) =>
  connection
    .write("PATCH", "auth-files/fields", Anything, {
      body: { name: entry.name ?? "", weight },
    })
    .pipe(failing(connection, "write a weight"));

const weightOf = (entry: RawEntry) =>
  entry.weight === undefined ? null : Math.round(entry.weight);

/** Whether a weight the proxy has is the gateway's own, a write that never arrived included. */
const isOurs = ({ from, written }: Written, current: number | null) =>
  current === written || (from !== undefined && current === from);

const listAccounts = (connection: Connection) =>
  readAccounts(connection).pipe(failing(connection, "read accounts"));

/**
 * The weight to write for a share. 0 means never in the proxy, so it is only for an account a
 * person excluded: an old or missing reading must not lock one out.
 */
export const weightFor = ({ reason, weight }: AccountShare) =>
  reason === "skipped" ? 0 : Math.max(1, weight);

export interface WeightWrite {
  readonly entry: RawEntry;
  readonly from: number | null;
  readonly to: number;
}

/** Which weights to write now, and whose the gateway leaves alone. Pure. */
export const planWeights = (input: {
  readonly accounts: readonly AccountShare[];
  readonly entries: readonly RawEntry[];
  readonly written: AppliedRecord["weights"];
  readonly minChange: number;
}) => {
  const writes: WeightWrite[] = [];
  const changedElsewhere: RawEntry[] = [];
  for (const share of input.accounts) {
    const entry = input.entries.find(
      ({ auth_index }) => auth_index === share.index
    );
    if (entry === undefined || (entry.name ?? "") === "") {
      continue;
    }
    const from = weightOf(entry);
    const held = input.written[share.index];
    if (held !== undefined && !isOurs(held, from)) {
      changedElsewhere.push(entry);
      continue;
    }
    const to = weightFor(share);
    const now = from ?? DEFAULT_WEIGHT;
    // Never and once in a while are different things, however close the numbers are.
    const crossesNever = (to === 0) !== (now === 0);
    if (crossesNever || Math.abs(to - now) >= input.minChange) {
      writes.push({ entry, from, to });
    }
  }
  return { changedElsewhere, writes };
};

const STRATEGY_CHANGED =
  "The proxy no longer spreads conversations by weight, because its strategy was changed outside the gateway. Switch the shares on again to continue.";
const weightChanged = (label: string) =>
  `The weight of ${label} was changed outside the gateway, so it stays as it is.`;

/** What a run did with the switch on: the weights now in the proxy, and when a held one is due. */
export interface Followed {
  readonly weights: Readonly<Record<string, number>>;
  readonly dueAt?: number;
}

const keepNotes = (
  store: AppliedStore,
  applied: AppliedRecord,
  notes: readonly string[]
) =>
  JSON.stringify(notes) === JSON.stringify(applied.notes)
    ? Effect.void
    : store.save({ ...applied, notes });

/** The record with these writes in it: under way, or done. */
const withWrites = (
  record: AppliedRecord,
  kind: string,
  writes: readonly WeightWrite[],
  underWay: boolean
): Mutable<AppliedRecord> => ({
  ...record,
  weights: {
    ...record.weights,
    ...Object.fromEntries(
      writes.map(({ entry, from, to }) => {
        const held = record.weights[entry.auth_index];
        const before = held === undefined ? from : held.before;
        const done = { before, kind, written: to };
        return [entry.auth_index, underWay ? { ...done, from } : done];
      })
    ),
  },
});

/** With the switch on, bring the proxy's weights to the shares a run worked out. */
export const followShares = (input: {
  readonly connection: Connection;
  readonly store: AppliedStore;
  readonly applied: AppliedRecord;
  readonly vendors: readonly SharesOfVendor[];
  readonly settings: BalanceValues;
  readonly now: number;
}) =>
  Effect.gen(function* follow() {
    const { applied, connection, now, settings, store, vendors } = input;
    if ((yield* readStrategy(connection)) !== WEIGHTED) {
      yield* keepNotes(store, applied, [STRATEGY_CHANGED]);
      return { weights: {} } satisfies Followed;
    }
    // Read again right before writing: a replaced rule may have taken its time.
    const { entries } = yield* listAccounts(connection);
    const followed: Mutable<Followed> = { weights: {} };
    const weights = new Map<string, number>();
    const notes: string[] = [];
    let record = applied;
    for (const { accounts, kind } of vendors) {
      if (!applied.providers.includes(kind)) {
        continue;
      }
      const { changedElsewhere, writes } = planWeights({
        accounts,
        entries,
        minChange: settings.minChange,
        written: record.weights,
      });
      notes.push(
        ...changedElsewhere.map((entry) =>
          weightChanged(labelOf(connection.instance, entry))
        )
      );
      // Each write makes the proxy start its running totals for the provider again.
      const due =
        (applied.wroteAt[kind] ?? 0) + settings.minWriteGapSeconds * 1000;
      if (writes.length > 0 && due > now) {
        followed.dueAt = Math.min(followed.dueAt ?? due, due);
      } else if (writes.length > 0) {
        const started = withWrites(record, kind, writes, true);
        started.wroteAt = { ...started.wroteAt, [kind]: now };
        yield* store.save(started);
        for (const { entry, to } of writes) {
          yield* writeWeight(connection, entry, to);
          weights.set(entry.auth_index, to);
        }
        record = withWrites(started, kind, writes, false);
        yield* store.save(record);
      }
    }
    yield* keepNotes(store, record, notes);
    followed.weights = Object.fromEntries(weights);
    return followed;
  });

/** Put back the weights of `kinds` that are still the gateway's own, and say which are not. */
const restoreWeights = (
  connection: Connection,
  store: AppliedStore,
  applied: AppliedRecord,
  kinds: (kind: string) => boolean
) =>
  Effect.gen(function* restore() {
    const notes: string[] = [];
    const { entries } = yield* listAccounts(connection);
    const left = new Map(Object.entries(applied.weights));
    for (const [index, held] of Object.entries(applied.weights)) {
      if (!kinds(held.kind)) {
        continue;
      }
      const entry = entries.find(({ auth_index }) => auth_index === index);
      const current = entry === undefined ? held.before : weightOf(entry);
      if (entry !== undefined && current !== held.before) {
        if (isOurs(held, current)) {
          yield* writeWeight(connection, entry, held.before);
        } else {
          notes.push(weightChanged(labelOf(connection.instance, entry)));
        }
      }
      left.delete(index);
      yield* store.save({ ...applied, weights: Object.fromEntries(left) });
    }
    return notes;
  });

/**
 * Put back everything the gateway wrote: the strategy first, so weights stop counting at once.
 * Each step looks at what the proxy has now, so an interrupted one is simply run again.
 */
export const putBack = (
  connection: Connection,
  store: AppliedStore,
  applied: AppliedRecord
) =>
  Effect.gen(function* undo() {
    // Off from here on: a run that finds this record continues with putting back.
    const off = { ...applied, notes: [], providers: [] };
    yield* store.save(off);
    const notes: string[] = [];
    if (applied.strategy !== undefined) {
      const strategy = yield* readStrategy(connection);
      if (strategy === WEIGHTED) {
        yield* writeStrategy(connection, applied.strategy);
      } else if (strategy !== applied.strategy) {
        notes.push(
          "The proxy's strategy was changed outside the gateway, so it stays as it is."
        );
      }
    }
    notes.push(...(yield* restoreWeights(connection, store, off, () => true)));
    if (
      applied.affinity !== undefined &&
      (yield* readAffinity(connection)) === true
    ) {
      yield* writeAffinity(connection, applied.affinity);
    }
    yield* store.forget;
    return notes;
  });

/** Switch the writing on for `providers`: weights of one that leaves go back, the rest follow. */
export const switchOn = (
  connection: Connection,
  store: AppliedStore,
  prior: AppliedRecord | undefined,
  providers: readonly string[],
  at: string
) =>
  Effect.gen(function* enter() {
    const strategy = yield* readStrategy(connection);
    const affinity = yield* readAffinity(connection);
    const { entries } = yield* listAccounts(connection);
    // Switching on again takes over what somebody changed meanwhile, as the value to go back to.
    const weights = Object.fromEntries(
      Object.entries(prior?.weights ?? {}).filter(([index, held]) => {
        const entry = entries.find(({ auth_index }) => auth_index === index);
        return entry !== undefined && isOurs(held, weightOf(entry));
      })
    );
    const record: AppliedRecord = {
      at,
      notes: [],
      providers,
      weights,
      wroteAt: {},
      // What the gateway changed itself is no value to go back to: the one before it is.
      ...present({
        affinity: affinity === true ? prior?.affinity : affinity,
        strategy: strategy === WEIGHTED ? prior?.strategy : strategy,
      }),
    };
    yield* store.save(record);
    // Conversations stay first. Then the strategy, while every weight is still the old one.
    if (affinity !== true) {
      yield* writeAffinity(connection, true);
    }
    if (strategy !== WEIGHTED) {
      yield* writeStrategy(connection, WEIGHTED);
    }
    return yield* restoreWeights(
      connection,
      store,
      record,
      (kind) => !providers.includes(kind)
    );
  });
