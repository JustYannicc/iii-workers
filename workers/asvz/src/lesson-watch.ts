// The chat hears about an opening at the next look. Advance notice belongs to follows.
import { Clock, Effect } from "effect";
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

const snapshot = (lesson: Lesson, now: number): LessonState => {
  const state = stateOf(lesson, now);
  return {
    ...placeOf(lesson),
    enrolment_open:
      state === "coming" &&
      lesson.enrolment.how === "enrolment" &&
      inWindow(lesson, now),
    free: lesson.places.free,
    lesson_id: lesson.id,
    state,
  };
};

const news = (told: LessonState, now: LessonState) => {
  if (now.state !== "coming") {
    return [];
  }
  return [
    ...(now.enrolment_open && placeFreed(told.free, now.free)
      ? ["place_freed"]
      : []),
    ...(now.enrolment_open && !told.enrolment_open ? ["enrolment_opened"] : []),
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
  look: ({ lesson_id }) =>
    Effect.gen(function* lookAtLesson() {
      const lesson = yield* fetchLesson(lesson_id).pipe(
        Effect.mapError((failure) => ({
          _tag:
            failure._tag === "AsvzUnavailable"
              ? "ServiceUnavailable"
              : failure._tag,
          message: `Cannot read ASVZ lesson ${lesson_id} (${failure._tag})`,
          status: failure._tag === "AsvzRefused" ? failure.status : undefined,
        }))
      );
      const now = yield* Clock.currentTimeMillis;
      // ASVZ gives no revision. An opening or the end can pass with the same answer.
      return { snapshot: snapshot(lesson, now), version: String(now) };
    }),
  news,
});
