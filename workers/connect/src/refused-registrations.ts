// Registration, removal and the sweep all run under the same lock. Keep the latest
// refusal in memory between writes, so the page counts even a burst of retries.
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { appCaller, CurrentInvocation } from "iii-effect";

import { ServiceId } from "./contracts.ts";
import type { ServiceRejected } from "./contracts.ts";
import { Declaring } from "./declared-entries.ts";
import { fromSaid } from "./failures.ts";
import { collection } from "./records.ts";
import { registering } from "./registering.ts";
import { SaidSpec } from "./said-spec.ts";
import { anonymousReason, sayingOf } from "./said.ts";
import { WORKER } from "./token-store.ts";

const INVALID = "invalid id";
const MOST = 200;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const Refusal = Schema.Struct({
  count: Schema.Int,
  first_at: Schema.Int,
  last_at: Schema.Int,
  phrase: SaidSpec,
  said: Schema.String,
  service: Schema.Union([ServiceId, Schema.Literal(INVALID)]),
  worker: Schema.String,
  written_at: Schema.Int,
});
type Entry = Omit<typeof Refusal.Type, "written_at">;
const records = collection("connect.refused-registrations", Refusal);
const keyOf = (worker: string, service: string) => `${worker}/${service}`;

interface Recent {
  readonly entry: Entry;
  readonly written: number;
  readonly pending: boolean;
}
type Rows = Map<string, Recent>;

class Refusals extends Context.Service<Refusals, { rows?: Rows }>()(
  "connect/Refusals"
) {}
export const refusalsLive = Layer.sync(Refusals, () => Refusals.of({}));

/** Oldest first, including after a restart. Never take the sentence from state. */
const current = Effect.gen(function* current() {
  const cache = yield* Refusals;
  if (cache.rows === undefined) {
    const rows: Rows = new Map();
    const stored = yield* records.list;
    for (const row of stored.toSorted((a, b) => a.last_at - b.last_at)) {
      rows.set(keyOf(row.worker, row.service), {
        entry: { ...row, ...anonymousReason(row.phrase) },
        pending: false,
        written: row.written_at,
      });
    }
    cache.rows = rows;
  }
  return cache.rows;
});

const forget = (rows: Rows, key: string) =>
  Effect.gen(function* forgetRecord() {
    if (rows.has(key)) {
      yield* records.remove(key);
      rows.delete(key);
    }
  });

const save = (key: string, entry: Entry, at: number) =>
  records
    .set(key, { ...entry, written_at: at })
    .pipe(Effect.as({ entry, pending: false, written: at }));

const tidy = Effect.fnUntraced(function* tidy(
  rows: Rows,
  at: number,
  flush: boolean
) {
  for (const [key, row] of rows) {
    if (at - row.entry.last_at >= DAY) {
      yield* forget(rows, key);
    } else if (flush && row.pending && at - row.written >= MINUTE) {
      rows.set(key, yield* save(key, row.entry, at));
    }
  }
});

// A failed diagnostic must not change the result of a registration or removal.
const unavailable = () =>
  Effect.logWarning("Could not update refused registrations");

export const noteRegistration = (id: string, failure?: ServiceRejected) =>
  Effect.gen(function* noteRegistrationRecord() {
    const worker = (yield* CurrentInvocation)?.caller?.worker;
    if (worker === undefined || worker === "" || (yield* Declaring)) {
      return;
    }
    const service = Schema.is(ServiceId)(id) ? id : INVALID;
    const key = keyOf(worker, service);
    const rows = yield* current;
    if (failure === undefined) {
      return yield* forget(rows, key);
    }
    const at = yield* Clock.currentTimeMillis;
    yield* tidy(rows, at, false);
    const before = rows.get(key);
    const entry = {
      count: (before?.entry.count ?? 0) + 1,
      first_at: before?.entry.first_at ?? at,
      last_at: at,
      ...anonymousReason(sayingOf(fromSaid(failure))),
      service,
      worker,
    };
    if (before === undefined && rows.size >= MOST) {
      const oldest = rows.keys().next().value;
      if (oldest !== undefined) {
        yield* forget(rows, oldest);
      }
    }
    const latest =
      before !== undefined && at - before.written < MINUTE
        ? { entry, pending: true, written: before.written }
        : yield* save(key, entry, at);
    // Only a new refusal moves the row to the end. Flushing a pending write never does.
    rows.delete(key);
    rows.set(key, latest);
  }).pipe(Effect.catchDefect(unavailable));

export const clearRefusals = (service: string) =>
  Effect.gen(function* clearRefusalsRecord() {
    const rows = yield* current;
    for (const [key, { entry }] of rows) {
      if (entry.service === service) {
        yield* forget(rows, key);
      }
    }
  }).pipe(Effect.catchDefect(unavailable));

const live = Effect.gen(function* live() {
  const rows = yield* current;
  yield* tidy(rows, yield* Clock.currentTimeMillis, true);
  return [...rows.values()];
}).pipe(registering);

export const sweepRefusals = live.pipe(
  Effect.asVoid,
  Effect.catchDefect(unavailable)
);

export const refusedForPage = Effect.gen(function* refusedForPage() {
  const worker = (yield* CurrentInvocation)?.caller?.worker;
  if (worker === undefined || !appCaller(WORKER)(worker)) {
    return {};
  }
  const rows = yield* live;
  if (rows.length === 0) {
    return {};
  }
  return {
    refused_registrations: rows.map(({ entry }) => {
      const row = {
        count: entry.count,
        last_at: new Date(entry.last_at).toISOString(),
        said: entry.said,
        worker: entry.worker,
      };
      return entry.service === INVALID
        ? row
        : { ...row, service: entry.service };
    }),
  };
});
