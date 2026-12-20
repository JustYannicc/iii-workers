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
  status: Schema.Literals(["intent", "sent", "capped"]),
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

type Reservation =
  | "expired"
  | "duplicate"
  | "ambiguous"
  | "unannounced"
  | "capped"
  | "full"
  | { readonly receipt: Receipt; readonly count: number };

export const reserve = (change: Change, limit: number) => {
  const key = identity(change);
  const expires = Date.parse(change.event.start_at) + 7 * DAY;
  return edit<Reservation>((rows, now) => {
    if (!Number.isFinite(expires) || expires <= now) {
      return { rows, result: "expired" };
    }
    const related = rows.filter((row) => sameEvent(row, key));
    const prior = related.find((row) => row.revision === key.revision);
    if (prior !== undefined) {
      return {
        rows,
        result: prior.status === "intent" ? "ambiguous" : "duplicate",
      };
    }
    if (
      key.revision !== "added" &&
      !related.some((row) => row.revision === "added" && row.status === "sent")
    ) {
      return { rows, result: "unannounced" };
    }
    if (rows.length >= MAX_RECORDS) {
      return { rows, result: "full" };
    }
    const count = rows.filter((row) => row.at !== null).length;
    const capped = count >= limit;
    const receipt: Receipt = {
      ...key,
      at: capped ? null : now,
      expires: Math.max(expires, now + DAY),
      status: capped ? "capped" : "intent",
    };
    // A postponement keeps the original receipt alive for subsequent updates.
    const extended = rows.map((row) =>
      sameEvent(row, key) && row.expires < expires ? { ...row, expires } : row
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
        row.revision === receipt.revision &&
        sameEvent(row, receipt)
    );
    return {
      result: target !== undefined,
      rows: rows.flatMap((row) => {
        if (row !== target) {
          return [row];
        }
        return sent ? [{ ...row, status: "sent" as const }] : [];
      }),
    };
  });
