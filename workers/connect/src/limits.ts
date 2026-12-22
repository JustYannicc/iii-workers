import { Clock, Context, Effect, Layer, Queue } from "effect";
import {
  call,
  CurrentInvocation,
  EvlogLogger,
  implement,
  isObserved,
  limitsContract,
  raise,
} from "iii-effect";
import { IIIWorker } from "iii-effect/client";

import { accountsOf, onOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { listLimits, limitsChanged } from "./contracts.ts";
import { observations } from "./limit-observations.ts";
import { callerOwns } from "./owner-only.ts";
import { secretRef } from "./token-store.ts";

const caches = new WeakMap<object, ReturnType<typeof observations>>();
const cache = IIIWorker.use((worker) =>
  Effect.sync(() => {
    const found = caches.get(worker);
    if (found !== undefined) {
      return found;
    }
    const created = observations();
    caches.set(worker, created);
    return created;
  })
);

// The page re-reads the entire snapshot. One pending wakeup covers a burst,
// even if the engine has not replied to the last one yet.
const refresh = Context.Reference<Effect.Effect<void>>(
  "connect/RefreshLimits",
  {
    defaultValue: () => Effect.void,
  }
);

export const limitUpdates = Layer.effect(
  refresh,
  Effect.gen(function* updates() {
    const pending = yield* Queue.dropping<undefined>(1);
    yield* Effect.gen(function* announce() {
      yield* Queue.take(pending);
      if (yield* isObserved(limitsChanged)) {
        yield* raise(limitsChanged, {}, { timeout: "1 second" }).pipe(
          Effect.catch(() =>
            Effect.logWarning("Could not refresh the displayed limits")
          )
        );
      }
      yield* Effect.sleep("1 second");
    }).pipe(Effect.forever, Effect.forkScoped);
    return Queue.offer(pending, undefined).pipe(Effect.asVoid);
  })
);

export const beginObservation = (record: AccountRecord) =>
  cache.pipe(Effect.map((seen) => seen.begin(record)));

export const forgetKeyLimits = Effect.fnUntraced(function* forgetKeyLimits(
  name: string
) {
  if ((yield* cache).forget(secretRef(name))) {
    const notify = yield* refresh;
    yield* notify;
  }
});

interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
}

export type RateLimitObserver = (
  retryAfter: string | undefined
) => Effect.Effect<void>;

// Keep the refusal as soon as headers arrive. A withheld or unreadable body
// must not discard it, and a slow body must not move the retry deadline.
export const rateLimitObserver = Effect.fnUntraced(function* rateLimitObserver(
  record: AccountRecord,
  service: string
) {
  const seen = yield* cache;
  const notify = yield* refresh;
  return (retryAfter: string | undefined) =>
    Effect.gen(function* refused() {
      const headers: Record<string, string> = {};
      if (retryAfter !== undefined) {
        headers["retry-after"] = retryAfter;
      }
      seen.recordAnswer(
        record,
        service,
        { status: 429, headers },
        yield* Clock.currentTimeMillis,
        false
      );
      yield* notify;
    });
});

export const observeRefusal = Effect.fnUntraced(function* observeRefusal(
  record: AccountRecord,
  service: string,
  response: Answer
) {
  if (response.status === 429) {
    const refused = yield* rateLimitObserver(record, service);
    yield* refused(response.headers["retry-after"]);
  }
});

export const observeAnswer = Effect.fnUntraced(function* observeAnswer(
  record: AccountRecord,
  service: string,
  response: Answer,
  requested: boolean
) {
  // The transport has already recorded a 429 before reading the body.
  if (response.status === 429) {
    return;
  }
  // Only the registered worker can opt its own service in. The optional
  // cache lookup cannot turn a successful API call into a failure.
  const report =
    requested &&
    service !== "connect" &&
    (yield* CurrentInvocation)?.caller?.worker === service &&
    (yield* callerOwns(service).pipe(
      Effect.catchCause(() => Effect.succeed(false))
    ));
  const seen = yield* cache;
  const now = yield* Clock.currentTimeMillis;
  const before = seen.read(record, service, now);
  if (!report && before === undefined) {
    return;
  }
  const scope = seen.recordAnswer(record, service, response, now, report);
  const refusalCleared =
    before?.refusal !== undefined &&
    seen.read(record, service, now)?.refusal === undefined;
  const balanceCleared = response.status === 402 && before?.scope !== undefined;
  if (refusalCleared || balanceCleared) {
    const notify = yield* refresh;
    yield* notify;
  }
  return scope;
});

export const listLimitsLive = implement(listLimits, () =>
  Effect.gen(function* readLimits() {
    const seen = yield* cache;
    const now = yield* Clock.currentTimeMillis;
    const records = yield* accountsOf();
    const available = records.flatMap((record) =>
      Object.keys(onOf(record)).flatMap((service) => {
        const observation = seen.read(record, service, now);
        return observation === undefined
          ? []
          : [{ record, service, observation }];
      })
    );
    const groups = yield* Effect.forEach(
      available,
      ({ service, observation }) =>
        Effect.gen(function* readService() {
          const { scope } = observation;
          if (scope === undefined) {
            return [];
          }
          const answer = yield* call(
            limitsContract(service),
            { scope },
            { timeout: "1 second" }
          ).pipe(Effect.orElseSucceed(() => ({ readings: [] })));
          return answer.readings;
        }),
      { concurrency: 8 }
    );
    // A store change or another response can arrive during a worker read.
    const finished = yield* Clock.currentTimeMillis;
    const accounts = available.flatMap(
      ({ record, service, observation }, index) => {
        const current = seen.read(record, service, finished);
        if (current === undefined) {
          return [];
        }
        const readings =
          current.scope === observation.scope ? (groups[index] ?? []) : [];
        if (current.refusal === undefined && readings.length === 0) {
          return [];
        }
        return [
          {
            suite: record.service,
            account: record.account,
            service,
            ...current.refusal,
            readings,
          },
        ];
      }
    );
    (yield* EvlogLogger).set({ connect: { limits: accounts.length } });
    return { accounts };
  })
);

export const limitsChangedLive = implement(limitsChanged, () =>
  Effect.succeed({})
);
