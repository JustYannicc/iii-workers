// Registration, removal and the sweep all run under the same lock. Keep the latest
// refusal in memory between writes, so the page counts even a burst of retries.
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { appCaller, callerName, CurrentInvocation } from "iii-effect";

import { ServiceId } from "./contracts.ts";
import type { ServiceRejected } from "./contracts.ts";
import { Declaring } from "./declared-entries.ts";
import { fromSaid } from "./failures.ts";
import { collection } from "./records.ts";
import { admitRefusal } from "./refusal-capacity.ts";
import { registering } from "./registering.ts";
import { SaidSpec } from "./said-spec.ts";
import { anonymousReason, sayingOf } from "./said.ts";
import { WORKER } from "./token-store.ts";

const INVALID = "invalid id";
const ANONYMOUS = "a worker";
// iii's worker names start with a lowercase letter or digit. Bound the name we keep too.
const WORKER_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const Refusal = Schema.Struct({
  count: Schema.Int,
  first_at: Schema.Int,
  last_at: Schema.Int,
  phrase: SaidSpec,
  said: Schema.String,
  service: Schema.Union([ServiceId, Schema.Literal(INVALID)]),
  worker: Schema.Union([
    Schema.String.check(Schema.isPattern(WORKER_NAME)),
    Schema.Literal(ANONYMOUS),
  ]),
  written_at: Schema.Int,
});
type Entry = Omit<typeof Refusal.Type, "written_at">;
const records = collection("connect.refused-registrations", Refusal);
const keyOf = (worker: string, service: string) => `${worker}/${service}`;

interface Recent {
  readonly entry: Entry;
  readonly written: number;
  readonly pending: boolean;
  // A failed delete still occupies a place until state catches up.
  readonly cleared?: true;
}
type Rows = Map<string, Recent>;

interface History {
  readonly rows: Rows;
  // Keep admission times independent of the rows. A success cannot reset the rate limit.
  readonly starts: Map<string, number[]>;
}

interface Cache {
  history?: History;
  // Successful registrations whose rows could neither be listed nor deleted at startup.
  readonly clearedBeforeLoad: Set<string>;
}

class Refusals extends Context.Service<Refusals, Cache>()("connect/Refusals") {}
export const refusalsLive = Layer.sync(Refusals, () =>
  Refusals.of({ clearedBeforeLoad: new Set() })
);

/** Oldest first, including after a restart. Never take the sentence from state. */
const current = Effect.gen(function* current() {
  const cache = yield* Refusals;
  if (cache.history === undefined) {
    const starts = new Map<string, number[]>();
    const rows: Rows = new Map();
    const stored = yield* records.list;
    for (const row of stored.toSorted((a, b) => a.last_at - b.last_at)) {
      const times = starts.get(row.worker) ?? [];
      times.push(row.first_at);
      starts.set(row.worker, times);
      const key = keyOf(row.worker, row.service);
      const recent = {
        entry: { ...row, ...anonymousReason(row.phrase) },
        pending: false,
        written: row.written_at,
      };
      rows.set(
        key,
        cache.clearedBeforeLoad.has(key) ? { ...recent, cleared: true } : recent
      );
    }
    cache.history = { rows, starts };
    cache.clearedBeforeLoad.clear();
  }
  return cache.history;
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

const unavailable = () =>
  Effect.logWarning("Refused registration history unavailable");

const clear = Effect.fnUntraced(function* clear(key: string) {
  const history = yield* current.pipe(Effect.catchDefect(unavailable));
  if (history === undefined) {
    // A successful retry identifies the exact key even if the initial list failed.
    const { clearedBeforeLoad } = yield* Refusals;
    clearedBeforeLoad.add(key);
    yield* records.remove(key);
    clearedBeforeLoad.delete(key);
    return;
  }
  const { rows } = history;
  const row = rows.get(key);
  if (row !== undefined) {
    rows.set(key, { ...row, cleared: true });
    yield* forget(rows, key);
  }
});

const tidy = Effect.fnUntraced(function* tidy(
  { rows, starts }: History,
  at: number,
  flush: boolean
) {
  for (const [worker, times] of starts) {
    const recent = times.filter((time) => at - time < MINUTE);
    if (recent.length === 0) {
      starts.delete(worker);
    } else if (recent.length < times.length) {
      starts.set(worker, recent);
    }
  }
  for (const [key, row] of rows) {
    if (row.cleared || at - row.entry.last_at >= DAY) {
      if (!row.cleared || flush) {
        rows.set(key, { ...row, cleared: true });
        yield* forget(rows, key).pipe(Effect.catchDefect(unavailable));
      }
    } else if (flush && row.pending && at - row.written >= MINUTE) {
      rows.set(
        key,
        yield* save(key, row.entry, at).pipe(
          Effect.catchDefect(() => unavailable().pipe(Effect.as(row)))
        )
      );
    }
  }
});

const keep = Effect.fnUntraced(function* keep(
  rows: Rows,
  key: string,
  entry: Entry,
  at: number
) {
  const before = rows.get(key);
  const latest =
    before !== undefined && !before.cleared && at - before.written < MINUTE
      ? { entry, pending: true, written: before.written }
      : yield* save(key, entry, at);
  // Only a new refusal moves the row to the end. Flushing a pending write never does.
  rows.delete(key);
  rows.set(key, latest);
});

const add = Effect.fnUntraced(function* add(
  { rows, starts }: History,
  key: string,
  entry: Entry,
  at: number
) {
  const times = starts.get(entry.worker) ?? [];
  const admission = admitRefusal(rows, entry.worker, key, times.length);
  if (admission.action === "count") {
    // Count overflow without attributing a different id's reason to this service.
    const { newest } = admission;
    const previous = newest === undefined ? undefined : rows.get(newest)?.entry;
    if (newest !== undefined && previous !== undefined) {
      yield* keep(
        rows,
        newest,
        { ...previous, count: previous.count + 1, last_at: at },
        at
      );
    }
    return;
  }
  if (admission.remove !== undefined) {
    yield* forget(rows, admission.remove);
  }
  yield* keep(rows, key, entry, at);
  times.push(at);
  starts.set(entry.worker, times);
});

// A failed diagnostic must not change the result of a registration.
export const noteRegistration = (id: string, failure?: ServiceRejected) =>
  Effect.gen(function* noteRegistrationRecord() {
    const invocation = yield* CurrentInvocation;
    if (invocation === undefined || (yield* Declaring)) {
      return;
    }
    const name = (yield* callerName) ?? "";
    const worker = WORKER_NAME.test(name) ? name : ANONYMOUS;
    // The fallback is shared. A success under it cannot identify whose row to clear.
    if (worker === ANONYMOUS && failure === undefined) {
      return;
    }
    const service = Schema.is(ServiceId)(id) ? id : INVALID;
    const key = keyOf(worker, service);
    if (failure === undefined) {
      return yield* clear(key);
    }
    const history = yield* current;
    const { rows } = history;
    const at = yield* Clock.currentTimeMillis;
    yield* tidy(history, at, false);
    const recent = rows.get(key);
    const before = recent?.cleared ? undefined : recent;
    const entry = {
      count: (before?.entry.count ?? 0) + 1,
      first_at: before?.entry.first_at ?? at,
      last_at: at,
      ...anonymousReason(sayingOf(fromSaid(failure))),
      service,
      worker,
    };
    if (before?.entry.phrase.id !== entry.phrase.id) {
      // The Connections page says nothing of it: only whoever runs the server can mend it.
      yield* Effect.logWarning("A service's registration was refused", {
        said: entry.said,
        service,
        worker,
      });
    }
    if (before === undefined) {
      return yield* add(history, key, entry, at);
    }
    yield* keep(rows, key, entry, at);
  }).pipe(Effect.catchDefect(unavailable));

const live = Effect.gen(function* live() {
  const history = yield* current;
  yield* tidy(history, yield* Clock.currentTimeMillis, true);
  return [...history.rows.values()].filter((row) => !row.cleared);
});

export const sweepRefusals = live.pipe(
  registering,
  Effect.asVoid,
  Effect.catchDefect(unavailable)
);

/** Whether the page calls. Asked before the registration lock: the engine may take a while to say. */
export const isPage = callerName.pipe(
  Effect.map((worker) => worker !== undefined && appCaller(WORKER)(worker)),
  Effect.catchDefect(() => unavailable().pipe(Effect.as(false)))
);

// Read alongside the descriptions under the registration lock.
export const refusedForPage = Effect.fnUntraced(
  function* refusedForPage(asked: boolean) {
    if (!asked) {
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
          said_id: entry.phrase.id,
          worker: entry.worker,
        };
        return entry.service === INVALID
          ? row
          : { ...row, service: entry.service };
      }),
    };
  },
  Effect.catchDefect(() => unavailable().pipe(Effect.as({})))
);
