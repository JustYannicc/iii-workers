// A single private value makes claiming a delivery and spending a slot one atomic operation.
// A public state swap can acknowledge before the write reaches disk. Require a flushed swap.
import { Clock, Config, Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { identity } from "./alert-event.ts";
import type { Change } from "./contracts.ts";

const DAY = 86_400_000;
const MAX_RECORDS = 4096;
const record = Schema.Struct({
  event: Schema.NullOr(Schema.String),
  link: Schema.NullOr(Schema.String),
  revision: Schema.String,
  expires: Schema.Finite,
  at: Schema.NullOr(Schema.Finite),
  // When the look that raised it saw the change (Change.seen_at), for telling a redelivered
  // update from a later genuine one.
  seen: Schema.optionalKey(Schema.Finite),
  source: Schema.optionalKey(Schema.String),
  status: Schema.Literals(["intent", "sent", "capped", "released"]),
});
type Receipt = typeof record.Type;
const history = Schema.Array(record);
type History = typeof history.Type;
const claim = defineFunction({
  id: "state::claim-namespace",
  description: "Reserve the alert history for this worker.",
  input: Schema.Struct({
    functions_prefix: Schema.String,
    scopes: Schema.Array(Schema.String),
  }),
  output: Schema.Unknown,
});
const access = Effect.gen(function* accessHistory() {
  const name =
    (yield* Config.String("III_WORKER_NAME").pipe(
      Config.withDefault("")
    )).trim() || manifest.name;
  const slot = { key: "history", scope: `${name}.alerts` };
  const address = { key: Schema.String, scope: Schema.String };
  const read = defineFunction({
    id: `${name}::state::get`,
    description: "Read the private alert history.",
    input: Schema.Struct(address),
    output: Schema.NullOr(history),
  });
  const swap = defineFunction({
    id: `${name}::state::compare-and-set`,
    description: "Save and flush the alert history if it has not changed.",
    input: Schema.Struct({
      ...address,
      durable: Schema.Boolean,
      expected: Schema.optional(history),
      value: history,
    }),
    output: Schema.Struct({
      durable: Schema.Literal(true),
      swapped: Schema.Boolean,
    }),
  });
  return {
    read: call(read, slot),
    claim: call(claim, { functions_prefix: name, scopes: [slot.scope] }),
    save: (expected: History | null, value: History) =>
      call(swap, {
        ...slot,
        durable: true,
        expected: expected ?? undefined,
        value,
      }),
  };
});

const prune = (rows: History, now: number) =>
  rows
    .filter((row) => row.expires > now)
    .map((row) =>
      row.at !== null && row.at <= now - DAY ? { ...row, at: null } : row
    );

interface Edit<A> {
  readonly rows: History;
  readonly result: A;
}

// Retry only an explicit comparison loss. A missing answer could mean our intent landed.
const edit = <A>(
  change: (rows: History, now: number) => Edit<A>,
  create = false
) =>
  Effect.gen(function* changeHistory() {
    const store = yield* access;
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const original = yield* store.read.pipe(
        Effect.catchIf(
          (error) => error.code === "function_not_found",
          () =>
            create
              ? store.claim.pipe(Effect.andThen(store.read))
              : Effect.succeed(null)
        )
      );
      const now = yield* Clock.currentTimeMillis;
      const previous = original ?? [];
      const active = prune(previous, now);
      const { rows, result } = change(active, now);
      if (
        rows === active &&
        active.length === previous.length &&
        active.every((row, i) => row === previous[i])
      ) {
        return result;
      }
      if ((yield* store.save(original, rows)).swapped) {
        return result;
      }
    }
    return yield* Effect.fail("alert history busy");
  });

export const sweepAlerts = edit((rows) => ({ rows, result: undefined }));

type Key = ReturnType<typeof identity>;
const sameEvent = (a: Key, b: Key) =>
  a.event !== null && b.event !== null
    ? a.event === b.event
    : a.link !== null && a.link === b.link;

const dropped = (row: Receipt) =>
  row.status === "capped" || row.status === "released";

// Every retained look counts, even if it never spent a slot. An addition can share an
// update's look. Among updates, cal- sorts before discplace-, then by id within each kind.
// An old receipt without a source keeps the previous rule on ties.
const stale = (row: Receipt, seen: number, source: string) => {
  if (row.seen === undefined) {
    return false;
  }
  if (row.seen !== seen || row.revision === "added") {
    return seen < row.seen;
  }
  return row.source === undefined || row.source <= source;
};

const toldAlready = (
  related: History,
  revision: string,
  seen: number,
  source: string
) => {
  const last = related.findLast(
    (row) => row.revision !== "added" && !dropped(row)
  );
  if (last?.revision === revision) {
    return last.status === "intent" ? "ambiguous" : "duplicate";
  }
  return related.some((row) => stale(row, seen, source)) ? "stale" : undefined;
};

/** The history with room for one more: when full, less its oldest dropped receipt, or none. */
const roomIn = (rows: History) => {
  if (rows.length < MAX_RECORDS) {
    return rows;
  }
  const evicted = rows.findIndex(dropped);
  return evicted === -1 ? undefined : rows.toSpliced(evicted, 1);
};

type Reservation =
  | "expired"
  | "duplicate"
  | "stale"
  | "ambiguous"
  | "unannounced"
  | "capped"
  | "full"
  | { readonly receipt: Receipt; readonly count: number };

export const reserve = (change: Change, limit: number) => {
  const key = identity(change);
  const expires = Date.parse(change.event.start_at) + 7 * DAY;
  const seen = Date.parse(change.seen_at);
  if (!Number.isFinite(seen) && key.revision !== "added") {
    return Effect.succeed("stale" as const);
  }
  return edit<Reservation>((rows, now) => {
    if (!Number.isFinite(expires) || expires <= now) {
      return { rows, result: "expired" };
    }
    const related = rows.filter((row) => sameEvent(row, key));
    if (key.revision === "added") {
      const prior = related.find(
        (row) => row.revision === "added" && row.status !== "released"
      );
      if (prior !== undefined) {
        return {
          rows,
          result: prior.status === "intent" ? "ambiguous" : "duplicate",
        };
      }
      if (related.some((row) => row.seen !== undefined && seen < row.seen)) {
        return { rows, result: "stale" };
      }
    } else {
      const repeated = toldAlready(
        related,
        key.revision,
        seen,
        change.source.id
      );
      if (repeated !== undefined) {
        return { rows, result: repeated };
      }
      if (
        !related.some(
          (row) => row.revision === "added" && row.status === "sent"
        )
      ) {
        return { rows, result: "unannounced" };
      }
    }
    const room = roomIn(rows);
    if (room === undefined) {
      return { rows, result: "full" };
    }
    const count = room.filter((row) => row.at !== null).length;
    const capped = count >= limit;
    const observed =
      key.revision === "added" ? key : { ...key, source: change.source.id };
    const kept: Receipt = {
      ...observed,
      at: capped ? null : now,
      // A capped receipt is kept a day, not until the event: a busy page cannot fill the store.
      expires: capped ? now + DAY : Math.max(expires, now + DAY),
      status: capped ? "capped" : "intent",
    };
    const receipt: Receipt = Number.isFinite(seen) ? { ...kept, seen } : kept;
    // A postponement keeps the original receipt alive for subsequent updates.
    const extended = room.map((row) =>
      sameEvent(row, key) && row.status !== "capped" && row.expires < expires
        ? { ...row, expires }
        : row
    );
    return {
      rows: [...extended, receipt],
      result: capped ? "capped" : { receipt, count: count + 1 },
    };
  }, true);
};

// Release only a reservation known never to have reached notify. An uncertain send stays put.
export const finish = (receipt: Receipt, sent: boolean) =>
  edit((rows) => {
    const target = rows.find(
      (row) =>
        row.status === "intent" &&
        row.at === receipt.at &&
        row.seen === receipt.seen &&
        row.revision === receipt.revision &&
        sameEvent(row, receipt)
    );
    return {
      result: target !== undefined,
      rows: rows.map((row) => {
        if (row !== target) {
          return row;
        }
        return sent
          ? { ...row, status: "sent" as const }
          : { ...row, status: "released" as const, at: null };
      }),
    };
  });
