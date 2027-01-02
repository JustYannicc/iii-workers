// Watching: every five minutes the engine's cron runs the watch job, which checks SBB's
// disruptions and MeteoSwiss's warnings as often as the settings ask, and raises an event for each
// notice or warning it has not seen. What it has seen is kept in iii's state, so a restart does not
// raise everything again; the first check only remembers, so turning watching on does not flood
// observers with what was already there. Turning a watch off forgets, so turning it on again
// starts the same way. While nothing observes an event, its check doesn't run either.
import { Effect, Option, Result, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import {
  EvlogLogger,
  isObserved,
  raise as raiseEvent,
  saidOnce,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";

import { onDisruption, onWarning } from "./contracts.ts";
import {
  latestDisruptions,
  newestNotice,
  unknownSince,
} from "./disruptions.ts";
import { forgetTrouble, noteLook, noteRead, whyOf } from "./looks.ts";
import type { Kind, NoLook } from "./looks.ts";
import { settings } from "./settings.ts";
import { covers, currentWarnings, inFull, keyOf } from "./warnings.ts";
import { forecastPoints } from "./weather.ts";

const Seen = Schema.fromJsonString(Schema.Array(Schema.String));
// More than every notice and warning a check can see: one that didn't fit would be raised at each check.
const REMEMBERED = 3000;

const lastChecked = { disruptions: 0, warnings: 0 };

const keyFor = (kind: Kind) => `seen/${kind}`;

const seenStore = Effect.gen(function* openSeen() {
  return KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, Seen);
});

/** What was raised before; none the first time, when nothing counts as new. */
const seenBefore = (kind: Kind) =>
  Effect.gen(function* readSeen() {
    const store = yield* seenStore;
    const stored = yield* store.get(keyFor(kind));
    return Option.isSome(stored)
      ? Option.some(new Set(stored.value))
      : Option.none();
  });

/** Remembers what is current and was raised (or was there at the first check). */
const remember = (kind: Kind, ids: readonly string[]) =>
  Effect.gen(function* writeSeen() {
    const store = yield* seenStore;
    yield* store.set(keyFor(kind), [...new Set(ids)].slice(0, REMEMBERED));
  });

/** Forgets what was raised, so a watch turned on again starts by only remembering. */
const forget = (kind: Kind) =>
  Effect.gen(function* forgetSeen() {
    const store = yield* seenStore;
    yield* store.remove(keyFor(kind));
    yield* forgetTrouble(kind);
  });

/** Raises an event; whether it was raised, logged when it was not. */
const raise = <A, R>(
  event: Effect.Effect<A, { readonly message: string }, R>,
  what: string
) =>
  // An item whose event was not raised is tried again at the next check: its failure is said
  // once per change, not at every check.
  event.pipe(saidOnce(`raising ${what}`), Effect.map(Option.isSome));

/**
 * One check: what is current, what of it is new, raised, and then remembered. An item is
 * remembered only once raised, so one whose event could not be raised is tried at the next check:
 * at least once, never lost.
 */
const check = <T, E, R>(
  kind: Kind,
  current: readonly T[],
  idOf: (item: T) => string,
  /** Raises these, and says which of them, by id, were raised. */
  raiseThem: (items: readonly T[]) => Effect.Effect<readonly string[], E, R>,
  /** Whether `current` is everything there is, so that what isn't in it is over and can be forgotten. */
  everything = true
) =>
  Effect.gen(function* checkOnce() {
    const before = yield* seenBefore(kind);
    if (Option.isNone(before)) {
      yield* remember(kind, current.map(idOf));
      return 0;
    }
    const fresh = current.filter((item) => !before.value.has(idOf(item)));
    const done = new Set(fresh.length === 0 ? [] : yield* raiseThem(fresh));
    yield* remember(kind, [
      ...current.map(idOf).filter((id) => before.value.has(id) || done.has(id)),
      ...(everything ? [] : before.value),
    ]);
    return done.size;
  });

/** Raises each item's event; the ids of those that were raised. */
const raiseEach = <T>(
  items: readonly T[],
  idOf: (item: T) => string,
  raiseOne: (item: T) => Effect.Effect<boolean, never, IIIWorker>
) =>
  // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach, not Array: its second argument is the function.
  Effect.forEach(items, (item) =>
    raiseOne(item).pipe(Effect.map((ok) => (ok ? [idOf(item)] : [])))
  ).pipe(Effect.map((ids) => ids.flat()));

/** One check of SBB's disruptions; the number of events raised. */
export const watchDisruptions = Effect.gen(function* watchDisruptions() {
  const { notices } = yield* latestDisruptions({ current: true, limit: 50 });
  return yield* check(
    "disruptions",
    notices,
    (each) => each.id,
    (fresh) =>
      raiseEach(
        fresh,
        (each) => each.id,
        (each) => raise(raiseEvent(onDisruption, each), onDisruption.id)
      )
  );
});

/**
 * How often the watch reads the whole feed rather than the short list: it alone has every warning of
 * level 1, and it shows when the list falls behind.
 */
const WHOLE_EVERY_MS = 6 * 60 * 60_000;
let wholeReadAt = 0;

/** One check of MeteoSwiss's warnings; the number of events raised. */
export const watchWarnings = Effect.gen(function* watchWarnings() {
  const { language } = yield* settings.get;
  const now = Date.now();
  const whole = now - wholeReadAt >= WHOLE_EVERY_MS;
  const { regions } = yield* currentWarnings(whole);
  // Read before anything counts as raised: if the postcodes cannot be read, nothing is remembered.
  const postcodes = (yield* forecastPoints).filter(
    (point) => point.kind === "2" && point.postcode !== null
  );
  const raised = yield* check(
    "warnings",
    regions,
    keyOf,
    (fresh) =>
      Effect.gen(function* raiseWarnings() {
        const byKey = new Map(
          fresh.map((region) => [keyOf(region), region] as const)
        );
        const full = yield* inFull(fresh, language);
        return yield* raiseEach(full, keyOf, (warning) =>
          raise(
            raiseEvent(onWarning, {
              ...warning,
              postcodes: postcodes
                .filter((point) =>
                  covers(byKey.get(keyOf(warning)), point.location)
                )
                .map((point) => point.postcode ?? ""),
            }),
            onWarning.id
          )
        );
      }),
    whole
  );
  if (whole) {
    wholeReadAt = now;
  }
  return raised;
});

/** Why SBB's list can't say what is new, though it was read: it stands still. */
const standstill = Effect.gen(function* findStandstill() {
  const now = Date.now();
  yield* noteRead("disruptions", now);
  const stands = unknownSince(yield* newestNotice, now) !== null;
  return stands
    ? { settled: true, why: "SBB's open list has had nothing new for days" }
    : null;
});

const due = (kind: Kind, minutes: number, now: number, manual: boolean) =>
  minutes > 0 &&
  (manual || now - lastChecked[kind] >= minutes * 60_000 - 30_000);

/** Which kinds were forgotten since watching them was turned off, so forgetting runs once. */
const forgotten = { disruptions: false, warnings: false };

const EVENTS = { disruptions: onDisruption, warnings: onWarning };

/**
 * How long nothing may observe an event before what was raised is forgotten: longer than an
 * observer is away for a restart, and short enough that a new one is not told of what is long known.
 */
const UNHEARD_MS = 60 * 60_000;
/** Since when nothing observes each event. */
const unheardSince: Record<Kind, number | undefined> = {
  disruptions: undefined,
  warnings: undefined,
};

/** Whether the event is heard: not right now (`away`), or not for so long that nobody waits for it. */
const hearing = (kind: Kind, now: number) =>
  Effect.gen(function* heardAtAll() {
    if (yield* isObserved(EVENTS[kind])) {
      unheardSince[kind] = undefined;
      return "heard" as const;
    }
    unheardSince[kind] ??= now;
    return now - unheardSince[kind] < UNHEARD_MS ? "away" : "unheard";
  });

/**
 * One kind: forgotten once after watching it is turned off, or after nothing has observed it for
 * long (tried again at each tick until it works); checked when due, and again at the next tick if
 * it failed. A run by hand checks whether or not something observes.
 */
const watchKind = <
  E extends { readonly _tag?: string; readonly message: string },
  R,
>(
  kind: Kind,
  minutes: number,
  manual: boolean,
  run: Effect.Effect<number, E, R>,
  /** What keeps a look that worked from finding out anything. */
  blind: Effect.Effect<NoLook | null, E, R>
) =>
  Effect.gen(function* watchKindOnce() {
    const now = Date.now();
    const heard = manual ? "heard" : yield* hearing(kind, now);
    if (minutes === 0 || heard === "unheard") {
      if (!forgotten[kind]) {
        const forgot = yield* forget(kind).pipe(
          saidOnce(`forgetting the ${kind} seen`)
        );
        if (Option.isSome(forgot)) {
          forgotten[kind] = true;
        }
      }
      return null;
    }
    if (heard === "away") {
      return null;
    }
    forgotten[kind] = false;
    if (!due(kind, minutes, now, manual)) {
      return null;
    }
    let why = whyOf({});
    const looked = yield* Effect.all([run, blind]).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          why = whyOf(failure);
        })
      ),
      saidOnce(`checking ${kind}`)
    );
    if (Option.isNone(looked)) {
      yield* noteLook(kind, now, { why });
      return -1;
    }
    const [raised, trouble] = looked.value;
    yield* noteLook(kind, now, trouble);
    lastChecked[kind] = now;
    return raised;
  });

/**
 * What one run of the watch does: each check that is due (every one when run by hand). Each
 * count is the events raised, -1 when the check failed, null when it did not run.
 */
export const watchOnce = (manual: boolean) =>
  Effect.gen(function* watchAllOnce() {
    const current = yield* settings.get;
    const disruptions = yield* watchKind(
      "disruptions",
      current.watch_disruptions_minutes,
      manual,
      watchDisruptions,
      standstill
    );
    const warnings = yield* watchKind(
      "warnings",
      current.watch_warnings_minutes,
      manual,
      watchWarnings,
      Effect.succeed(null)
    );
    return { disruptions, manual, warnings };
  });

export const watch = schedule(
  {
    cron: Result.getOrThrow(cronForInterval("5 minutes")),
    description:
      "Checks SBB's disruptions and MeteoSwiss's warnings as often as the settings ask, while something observes swiss-open-data::on-disruption or on-warning, and raises them for what is new. Only the engine's cron runs it.",
    id: "swiss-open-data::watch",
  },
  ({ manual }) =>
    Effect.gen(function* watchRun() {
      const log = yield* EvlogLogger;
      log.set({ watch: yield* watchOnce(manual) });
    })
);
