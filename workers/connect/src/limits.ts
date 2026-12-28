import { Clock, Context, Effect, Layer, Queue } from "effect";
import { EvlogLogger, implement, isObserved, raise } from "iii-effect";
import { IIIWorker } from "iii-effect/client";

import { accountsOf, onOf, services } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { listLimits, limitsChanged } from "./contracts.ts";
import type { LimitReading, Service } from "./contracts.ts";
import { dailyForServices } from "./daily-limits.ts";
import { observations } from "./limit-observations.ts";
import { readingsIn } from "./limit-readings.ts";
import type { Answered } from "./limit-readings.ts";
import { renewsAt, shareLeft } from "./limit-share.ts";
import { settings } from "./settings.ts";
import { secretRef } from "./token-store.ts";

type Reading = typeof LimitReading.Type;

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
        yield* Clock.currentTimeMillis
      );
      yield* notify;
    });
});

/**
 * What is left, as finely as a page is told of it: a balance to the last credit, a count of
 * requests that renews by itself in whole percents, since a busy account counts down with each one.
 */
const shownLeft = (reading: Reading, now: number) => {
  const share = shareLeft(reading, now);
  return share === undefined || reading.period_end !== undefined
    ? reading.remaining
    : Math.ceil(share * 100);
};

const MINUTE = 60_000;
/** Many services say a reset as the seconds left, so that it comes out a little otherwise each time. */
const WOBBLE = 5000;

/** Whether the page says the same time of both, which it does to the minute. */
const renewsAlike = (one: Reading, other: Reading) => {
  const at = renewsAt(one);
  const then = renewsAt(other);
  return at === undefined || then === undefined
    ? at === then
    : Math.abs(at - then) < WOBBLE ||
        Math.floor(at / MINUTE) === Math.floor(then / MINUTE);
};

/** Whether the page would show the reading as it shows the one before it. */
const looksTheSame = (
  reading: Reading,
  before: readonly Reading[],
  now: number
): boolean => {
  const last = before.find(({ name }) => name === reading.name);
  return (
    last !== undefined &&
    last.counts === reading.counts &&
    last.included === reading.included &&
    last.limit === reading.limit &&
    last.used === reading.used &&
    shownLeft(last, now) === shownLeft(reading, now) &&
    renewsAlike(last, reading)
  );
};

/** What a request made as an account tells of its limits, as its answer arrives. */
export interface LimitObserver {
  /** A direct answer of the service, whatever its status: what it says is left. */
  readonly answered?: (answer: Answered) => Effect.Effect<void>;
  readonly refused: RateLimitObserver;
}

/** `own`: the request goes to the service's own address, whose figures are the account's. */
export const limitObserver = Effect.fnUntraced(function* limitObserver(
  record: AccountRecord,
  service: Service,
  own: boolean
) {
  const refused = yield* rateLimitObserver(record, service.id);
  if (!own) {
    return { refused } satisfies LimitObserver;
  }
  const seen = yield* cache;
  const notify = yield* refresh;
  return {
    answered: (answer: Answered) =>
      Effect.gen(function* keepReadings() {
        const now = yield* Clock.currentTimeMillis;
        const said = readingsIn(service, answer, now);
        if (said.length === 0) {
          return;
        }
        const before = seen.read(record, service.id, now)?.readings ?? [];
        seen.recordReadings(record, service.id, said, now);
        const after = seen.read(record, service.id, now)?.readings ?? [];
        if (
          after.length !== before.length ||
          !after.every((reading) => looksTheSame(reading, before, now))
        ) {
          yield* notify;
        }
      }),
    refused,
  } satisfies LimitObserver;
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

/** What an answer's status takes back: a refusal that is over, a balance nobody will honour. */
export const observeAnswer = Effect.fnUntraced(function* observeAnswer(
  record: AccountRecord,
  service: string,
  response: Answer
) {
  // The transport has already recorded a 429 before reading the body.
  if (response.status === 429) {
    return;
  }
  const seen = yield* cache;
  const now = yield* Clock.currentTimeMillis;
  const before = seen.read(record, service, now);
  if (before === undefined) {
    return;
  }
  seen.recordAnswer(record, service, response, now);
  const after = seen.read(record, service, now);
  if (
    after?.refusal !== before.refusal ||
    after?.readings.length !== before.readings.length
  ) {
    const notify = yield* refresh;
    yield* notify;
  }
});

/** Every account's latest observation at each service it has on. */
export const observedLimits = Effect.gen(function* observedLimits() {
  const seen = yield* cache;
  const records = yield* accountsOf();
  const now = yield* Clock.currentTimeMillis;
  return records.flatMap((record) =>
    Object.keys(onOf(record)).flatMap((service) => {
      const observation = seen.read(record, service, now);
      return observation === undefined
        ? []
        : [{ observation, record, service }];
    })
  );
});

type Silent = (typeof listLimits.output.Type)["services"][number];

/** What is said of a service whose answers never say what is left; nothing of any other. */
const silentAs = ({ api: { limits }, id }: Service): readonly Silent[] => {
  if (limits === "none") {
    return [{ published: null, service: id }];
  }
  return limits?.published === undefined
    ? []
    : [{ published: limits.published, service: id }];
};

export const listLimitsLive = implement(listLimits, () =>
  Effect.gen(function* readLimits() {
    const { limit_warning_percent: low } = yield* settings.get;
    const known = yield* services.list;
    const accounts = (yield* observedLimits).map(
      ({ observation, record, service }) => ({
        suite: record.service,
        account: record.account,
        service,
        ...observation.refusal,
        readings: observation.readings,
      })
    );
    const daily = yield* dailyForServices(known);
    (yield* EvlogLogger).set({
      connect: {
        limits: accounts.length,
        daily: "unavailable" in daily ? daily.unavailable : daily.counts.length,
      },
    });
    return {
      accounts,
      daily: "unavailable" in daily ? null : daily,
      low_percent: low,
      services: known.flatMap(silentAs),
    };
  })
);

export const limitsChangedLive = implement(limitsChanged, () =>
  Effect.succeed({})
);
