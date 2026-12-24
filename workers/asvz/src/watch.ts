// The job behind the events. Every minute it raises asvz::on-enrolment-opening from what it
// already knows, without a request. It looks at each followed lesson again every
// checkEveryMinutes, and at each followed class's coming lessons as often. Its requests take their
// turn like every other request here. It writes to state only when something changed. When a raise
// failed, what was last told is kept beside today's lesson (`untold`), and the next run raises it
// again.
import { Clock, Effect, Option, Result } from "effect";
import { EvlogLogger, implement, raise as raiseEvent } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import type { FunctionSpec } from "iii-effect/contract";

import {
  CHECK_DESCRIPTION,
  checkFollowsNow,
  onEnrolmentOpening,
  onLessonCancelled,
  onLessonMoved,
  NoSuchLesson,
  onPlaceFreed,
} from "./contracts.ts";
import type { Follow, Lesson } from "./contracts.ts";
import { allFollows, store, stores } from "./follows.ts";
import type { Seen } from "./follows.ts";
import { at } from "./raw.ts";
import { settings } from "./settings.ts";
import { fetchLesson, sameClassIn } from "./timetable.ts";

/**
 * An event raised, and whether that worked; nobody observing is fine. A failed raise is said on
 * the job's wide event with the engine's code and logged, never the job's failure.
 */
const raise = <I>(contract: FunctionSpec<I, I, never>, event: I) =>
  raiseEvent(contract, event).pipe(
    Effect.as(true),
    Effect.catchTag("CallFailed", ({ code, message }) =>
      Effect.gen(function* notRaised() {
        (yield* EvlogLogger).set({ not_raised: { [contract.id]: code } });
        yield* Effect.logWarning(
          `${contract.id} was not raised (${code}): ${message}`
        );
        return false;
      })
    )
  );

const placeOf = (lesson: Lesson) => ({
  ends: lesson.ends,
  facilities: lesson.facilities.map((facility) => facility.name),
  rooms: [...lesson.rooms],
  starts: lesson.starts,
});

const moved = (before: Lesson, after: Lesson) =>
  JSON.stringify(placeOf(before)) !== JSON.stringify(placeOf(after));

/**
 * What changed between what was told and what is seen now, raised as events. `untold` is what to
 * compare with next time when a raise failed: today's lesson, but for what could not be told.
 */
export const compare = (
  before: Lesson,
  after: Lesson,
  now: number,
  wholeClass: boolean
) =>
  Effect.gen(function* comparing() {
    const raised: string[] = [];
    let untold: Lesson | undefined;
    if (after.cancelled && !before.cancelled) {
      const landed = yield* raise(onLessonCancelled, {
        lesson: after,
        reason: after.cancellation_reason,
        whole_class: wholeClass,
      });
      if (landed) {
        raised.push("cancelled");
      } else {
        untold = before;
      }
    }
    if (!after.cancelled && moved(before, after)) {
      const landed = yield* raise(onLessonMoved, {
        before: placeOf(before),
        lesson: after,
        whole_class: wholeClass,
      });
      if (landed) {
        raised.push("moved");
      } else {
        const { ends, facilities, rooms, starts } = before;
        untold = { ...after, ends, facilities, rooms, starts };
      }
    }
    const open =
      at(after.enrolment.opens) <= now && !(at(after.enrolment.closes) <= now);
    const free = after.places.free ?? 0;
    if (!after.cancelled && open && before.places.free === 0 && free > 0) {
      const landed = yield* raise(onPlaceFreed, {
        free,
        lesson: after,
        whole_class: wholeClass,
      });
      if (landed) {
        raised.push("place-freed");
      } else {
        untold = { ...(untold ?? after), places: before.places };
      }
    }
    return { raised, untold };
  });

/**
 * A followed class's coming lessons within lookAheadDays, with the lessons fetched to find them.
 * They are found from the latest lesson of the class already known, so a class followed long ago
 * does not hang on a lesson ASVZ no longer serves. When ASVZ cannot be asked, the lessons known
 * so far are used until the next try.
 */
const classLessons = (kept: Follow, now: number) =>
  Effect.gen(function* findingClass() {
    const { classes } = yield* stores;
    const { checkEveryMinutes, lookAheadDays } = yield* settings.get;
    const key = String(kept.lesson_id);
    const known = yield* classes.get(key);
    const coming = (lessons: ClassList) =>
      lessons.filter((lesson) => at(lesson.ends) >= now).map(({ id }) => id);
    if (
      Option.isSome(known) &&
      now - known.value.checked_at < checkEveryMinutes * 60_000
    ) {
      return {
        fresh: new Map<number, Lesson>(),
        ids: coming(known.value.lessons),
        stale: false,
      };
    }
    const found = yield* Effect.result(
      findClass(
        known.pipe(
          Option.map((value) => [
            value.last_id,
            ...value.lessons.map(({ id }) => id).toReversed(),
          ])
        ),
        kept.lesson_id,
        now,
        now + lookAheadDays * 86_400_000
      )
    );
    if (Result.isFailure(found)) {
      if (Option.isNone(known)) {
        return yield* found.failure;
      }
      yield* classes.set(key, { ...known.value, checked_at: now });
      yield* Effect.logWarning(
        `class of lesson ${kept.lesson_id} not looked up: ${found.failure.message}`
      );
      return {
        fresh: new Map<number, Lesson>(),
        ids: coming(known.value.lessons),
        stale: true,
      };
    }
    // What was known and has not ended stays: a lookup from the latest lesson finds only what
    // lies beyond it.
    const merged = new Map(
      Option.match(known, {
        onNone: () => [],
        onSome: (value) =>
          value.lessons
            .filter((lesson) => at(lesson.ends) >= now)
            .map((lesson) => [lesson.id, lesson] as const),
      })
    );
    for (const { ends, id } of found.success.lessons.values()) {
      merged.set(id, { ends, id });
    }
    const lessons = [...merged.values()].toSorted(
      (a, b) => at(a.ends) - at(b.ends)
    );
    yield* classes.set(key, {
      checked_at: now,
      last_id: found.success.latest,
      lessons,
    });
    return { fresh: found.success.lessons, ids: coming(lessons), stale: false };
  });

type ClassList = readonly { readonly ends: string; readonly id: number }[];

/**
 * The class's lessons from `latest` (or the followed lesson) on, up to `horizon`, and the latest
 * lesson of the class seen on the way, to start from next time.
 */
const findClass = (
  latest: Option.Option<readonly number[]>,
  followed: number,
  now: number,
  horizon: number
) =>
  Effect.gen(function* finding() {
    // The latest lesson of the class seen, else the next latest known, else the one followed.
    const candidates = [
      ...new Set([...Option.getOrElse(latest, () => []), followed]),
    ];
    let seed: Lesson | undefined;
    for (const id of candidates) {
      const found = yield* fetchLesson(id).pipe(
        Effect.catchTag("NoSuchLesson", () => Effect.succeed(undefined))
      );
      if (found !== undefined) {
        seed = found;
        break;
      }
    }
    if (seed === undefined) {
      return yield* new NoSuchLesson({ lesson_id: followed });
    }
    const lessons = new Map<number, Lesson>();
    let newest = seed.id;
    if (at(seed.ends) >= now) {
      lessons.set(seed.id, seed);
    }
    const weekMs = 7 * 86_400_000;
    const first = Math.max(1, Math.ceil((now - at(seed.starts)) / weekMs));
    for (
      let week = first;
      at(seed.starts) + week * weekMs <= horizon;
      week += 1
    ) {
      const next = yield* sameClassIn(seed, week);
      if (next.lesson !== null) {
        lessons.set(next.lesson.id, next.lesson);
        newest = next.lesson.id;
      }
    }
    return { latest: newest, lessons };
  });

/** A lesson first seen this long after its enrolment opened raises no opening. */
const OPENED_LATELY_MS = 60_000;

/** Whether the opening is near enough to raise, and not raised for this opening yet. */
const openingDue = (seen: Seen, now: number, leadMs: number) => {
  const { lesson } = seen;
  return (
    !seen.opening_raised &&
    !lesson.cancelled &&
    lesson.enrolment.how === "enrolment" &&
    now >= at(lesson.enrolment.opens) - leadMs &&
    // Only around the opening: a lesson followed long after it opened raises none.
    now < at(lesson.enrolment.opens) + OPENED_LATELY_MS &&
    !(at(lesson.enrolment.closes) <= now)
  );
};

/** Whether less is owed than was kept: what is owed and not raised now either stays as it is. */
const owedChanged = (
  kept: Seen,
  untold: Lesson | undefined,
  raised: readonly string[]
) => kept.untold !== undefined && (untold === undefined || raised.length > 0);

/**
 * One look at one followed lesson: events from what changed, and the opening when it is near.
 * `fresh` is the lesson when this run already fetched it. A lesson ASVZ no longer has is
 * forgotten; one that cannot be read now is tried again after checkEveryMinutes.
 */
const look = (
  lessonId: number,
  wholeClass: boolean,
  now: number,
  fresh: Lesson | undefined
) =>
  Effect.gen(function* looking() {
    const { follows, seen } = yield* stores;
    const { checkEveryMinutes, leadSeconds } = yield* settings.get;
    const leadMs = leadSeconds * 1000;
    const key = String(lessonId);
    const kept = yield* seen.get(key);
    const forget = Effect.gen(function* forgetting() {
      yield* seen.remove(key);
      if (!wholeClass) {
        yield* follows.remove(key);
      }
    });
    let current: Seen;
    let raised: readonly string[] = [];
    let changed = false;
    let unreadable: Option.Option<
      Exclude<Effect.Error<ReturnType<typeof fetchLesson>>, NoSuchLesson>
    > = Option.none();
    const due =
      Option.isNone(kept) ||
      now - kept.value.checked_at >= checkEveryMinutes * 60_000;
    if (fresh !== undefined || due) {
      const got = yield* Effect.result(
        fresh === undefined ? fetchLesson(lessonId) : Effect.succeed(fresh)
      );
      if (Result.isFailure(got)) {
        if (got.failure._tag === "NoSuchLesson") {
          yield* forget;
          return ["gone"];
        }
        if (Option.isNone(kept)) {
          return yield* got.failure;
        }
        // Not readable now: tried again after checkEveryMinutes, and what is known still
        // raises an opening that is due.
        unreadable = Option.some(got.failure);
        current = { ...kept.value, checked_at: now };
      } else {
        const lesson = got.success;
        current = {
          checked_at: now,
          lesson,
          // A moved opening is a new opening: it is raised again.
          opening_raised:
            Option.isSome(kept) &&
            kept.value.opening_raised &&
            kept.value.lesson.enrolment.opens === lesson.enrolment.opens,
        };
      }
      changed = true;
    } else {
      current = kept.value;
    }
    if (Option.isSome(kept)) {
      const { lesson, untold: _, ...rest } = current;
      const before = kept.value.untold ?? kept.value.lesson;
      const told = yield* compare(before, lesson, now, wholeClass);
      ({ raised } = told);
      const { untold } = told;
      current = { ...rest, lesson, ...(untold && { untold }) };
      changed ||= owedChanged(kept.value, untold, raised);
    }
    if (openingDue(current, now, leadMs)) {
      const landed = yield* raise(onEnrolmentOpening, {
        lesson: current.lesson,
        opens: current.lesson.enrolment.opens ?? "",
        whole_class: wholeClass,
      });
      if (landed) {
        current = { ...current, opening_raised: true };
        raised = [...raised, "opening"];
        changed = true;
      }
    }
    // A lesson that has ended is forgotten; a single followed lesson stops being followed.
    if (at(current.lesson.ends) < now) {
      yield* forget;
    } else if (changed) {
      yield* seen.set(key, current);
    }
    if (Option.isSome(unreadable)) {
      return yield* unreadable.value;
    }
    return raised;
  });

interface Target {
  readonly wholeClass: boolean;
  readonly fresh: Lesson | undefined;
}

/** Every followed lesson, looked at once. A lesson that fails is logged and the rest go on. */
export const checkFollows = Effect.gen(function* checking() {
  const log = yield* EvlogLogger;
  const now = yield* Clock.currentTimeMillis;
  const follows = yield* allFollows;
  const targets = new Map<number, Target>();
  let unknownClasses = 0;
  let staleClasses = 0;
  for (const kept of follows) {
    if (kept.whole_class) {
      const found = yield* Effect.result(classLessons(kept, now));
      if (Result.isSuccess(found)) {
        staleClasses += found.success.stale ? 1 : 0;
        for (const id of found.success.ids) {
          targets.set(id, {
            fresh: found.success.fresh.get(id),
            wholeClass: true,
          });
        }
      } else {
        unknownClasses += 1;
        yield* Effect.logWarning(
          `class of lesson ${kept.lesson_id} not looked up: ${found.failure.message}`
        );
      }
    } else if (!targets.has(kept.lesson_id)) {
      targets.set(kept.lesson_id, { fresh: undefined, wholeClass: false });
    }
  }
  // What nothing follows any more (a class unfollowed, a lesson it no longer has) is forgotten;
  // not while a class could not be looked up, whose lessons would be forgotten with it.
  const { classes, follows: followed, seen } = yield* stores;
  if (unknownClasses === 0) {
    // A lesson followed while this run was under way keeps what its follow just recorded.
    const followedNow = new Set(yield* followed.keys);
    for (const key of yield* seen.keys) {
      if (!targets.has(Number(key)) && !followedNow.has(key)) {
        yield* seen.remove(key);
      }
    }
  }
  const raised: string[] = [];
  let failed = 0;
  for (const [lessonId, target] of targets) {
    const result = yield* Effect.result(
      look(lessonId, target.wholeClass, now, target.fresh)
    );
    if (Result.isSuccess(result)) {
      raised.push(...result.success);
      // A lesson of a class ASVZ no longer has leaves the class's list too.
      if (target.wholeClass && result.success.includes("gone")) {
        for (const kept of follows.filter((one) => one.whole_class)) {
          yield* classes.modify(String(kept.lesson_id), (value) => ({
            ...value,
            lessons: value.lessons.filter((lesson) => lesson.id !== lessonId),
          }));
        }
      }
    } else {
      failed += 1;
      yield* Effect.logWarning(
        `lesson ${lessonId} not looked at: ${result.failure.message}`
      );
    }
  }
  log.set({
    follows: {
      failed,
      followed: follows.length,
      lessons: targets.size,
      raised,
      stale_classes: staleClasses,
      unknown_classes: unknownClasses,
    },
  });
}).pipe(Effect.provide(store));

/** The job, every minute; `pnpm call asvz::follows::check '{}'` runs it now. */
export const checkJob = schedule(
  {
    // At second 30 of each minute: enrolment opens on the minute, and the job keeps clear of it.
    cron: "30 * * * * *",
    description: CHECK_DESCRIPTION,
    id: checkFollowsNow.id,
    // A look by hand is offered (its description says so) and harmless: it runs early what the
    // schedule would run anyway.
    manual: "allow",
    onBehalf: "nobody_else",
  },
  () => checkFollows
);

// The events' own handlers: observers get the event; the worker returns it.
export const onEnrolmentOpeningLive = implement(
  onEnrolmentOpening,
  Effect.succeed
);
export const onPlaceFreedLive = implement(onPlaceFreed, Effect.succeed);
export const onLessonCancelledLive = implement(
  onLessonCancelled,
  Effect.succeed
);
export const onLessonMovedLive = implement(onLessonMoved, Effect.succeed);
