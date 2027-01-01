// The chat hears about an opening at the next look. Advance notice belongs to follows.
import { Clock, Effect, Result } from "effect";
import { watching } from "iii-effect-adapters/watch";

import { lessonWatch } from "./contracts/lesson-watch.ts";
import type { LessonState } from "./contracts/lesson-watch.ts";
import { inWindow, moved, placeFreed, placeOf } from "./lesson-changes.ts";
import { at } from "./raw.ts";
import { settings } from "./settings.ts";
import type { Lesson } from "./shapes.ts";
import { fetchLesson } from "./timetable.ts";

const stateOf = (lesson: Lesson, now: number): LessonState["state"] => {
  if (lesson.cancelled) {
    return "cancelled";
  }
  return at(lesson.ends) <= now ? "over" : "coming";
};

const enrolmentOf = (lesson: Lesson, now: number): LessonState["enrolment"] => {
  const { how, opens, closes } = lesson.enrolment;
  if (how !== "enrolment") {
    return "none";
  }
  if (!Number.isFinite(at(opens))) {
    return "unknown";
  }
  if (at(closes) <= now) {
    return "closed";
  }
  return inWindow(lesson, now) ? "open" : "not_yet";
};

const snapshot = (
  lesson: Lesson,
  now: number,
  before?: LessonState
): LessonState => {
  const state = stateOf(lesson, now);
  const { free } = lesson.places;
  return {
    ...placeOf(lesson),
    enrolment: state === "coming" ? enrolmentOf(lesson, now) : "closed",
    free,
    last_known_full:
      free === null ? (before?.last_known_full ?? false) : free === 0,
    lesson_id: lesson.id,
    state,
  };
};

const news = (told: LessonState, now: LessonState) => {
  if (now.state !== "coming") {
    return [];
  }
  return [
    ...(now.enrolment === "open" && placeFreed(told.last_known_full, now.free)
      ? ["place_freed"]
      : []),
    ...(now.enrolment === "open" && told.enrolment === "not_yet"
      ? ["enrolment_opened"]
      : []),
    ...(moved(told, now) ? ["moved"] : []),
  ];
};

export const lessonWatching = watching({
  contract: lessonWatch,
  done: ({ state }) => (state === "coming" ? undefined : state),
  every: settings.get.pipe(
    Effect.map(
      ({ checkEveryMinutes }) => `${checkEveryMinutes} minutes` as const
    )
  ),
  look: ({ lesson_id }, before) =>
    Effect.gen(function* lookAtLesson() {
      const result = yield* Effect.result(fetchLesson(lesson_id));
      if (Result.isFailure(result)) {
        const { failure } = result;
        if (failure._tag === "NoSuchLesson" && before !== undefined) {
          return {
            snapshot: {
              ...before.snapshot,
              enrolment: "none",
              free: null,
              state: "gone",
            },
            version: "gone",
          } as const;
        }
        // A guest route refusal happens before ASVZ is asked.
        const down =
          failure._tag === "AsvzUnavailable" ||
          failure._tag === "SessionRefused";
        return yield* Effect.fail({
          _tag: down ? "ServiceUnavailable" : failure._tag,
          message: `Cannot read ASVZ lesson ${lesson_id} (${failure._tag})`,
          status: failure._tag === "AsvzRefused" ? failure.status : undefined,
        });
      }
      const now = yield* Clock.currentTimeMillis;
      // ASVZ gives no revision. An opening or the end can pass with the same answer.
      return {
        snapshot: snapshot(result.success, now, before?.snapshot),
        version: String(now),
      };
    }),
  news,
});
