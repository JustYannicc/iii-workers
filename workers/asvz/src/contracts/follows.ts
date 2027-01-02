/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Following lessons and classes, the job that watches them, and the events it raises.
import { Schema } from "effect";
import { RunInput, RunOutput } from "iii-effect-adapters/schedule";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { Failure, NoSuchLesson } from "../failures.ts";
import { Follow, Lesson, LessonId, optional } from "../shapes.ts";

export const follow = defineFunction({
  title: "Follow a lesson or class",
  description:
    "Follows a lesson, or with whole_class every coming lesson of its class, so the asvz::on-* events are raised for it.",
  error: Schema.Union([Failure, NoSuchLesson]),
  id: "asvz::follows::add",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      lesson_id: LessonId,
      whole_class: optional(
        Schema.Boolean,
        "Follow every coming lesson of this lesson's class, within the lookAheadDays setting."
      ),
    })
  ),
  output: Follow,
});

export const listFollows = defineFunction({
  title: "List lessons you follow",
  description: "The lessons and classes being followed.",
  id: "asvz::follows::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ follows: Schema.Array(Follow) }),
  readOnly: true,
});

export const unfollow = defineFunction({
  title: "Stop following a lesson or class",
  description:
    "Stops following a lesson, or the class followed from it, and hands back what was followed. No more events are raised for it. asvz::follows::add follows it again while ASVZ still has the lesson.",
  id: "asvz::follows::remove",
  keeps:
    "The answer has what was followed, and asvz::follows::add follows it again while ASVZ still has the lesson.",
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({ lesson_id: LessonId })),
  output: Schema.Struct({
    follow: Schema.NullOr(Follow).annotate({
      description:
        "What was followed, a lesson or its whole class; null when nothing was.",
    }),
    removed: Schema.Boolean,
  }),
});

/** What asvz::follows::check says about itself; the job in follows.ts registers it. */
export const CHECK_DESCRIPTION =
  "Looks at the followed lessons and raises the asvz::on-* events for what changed. Runs every minute; call it with {} to run it now.";

/** The job that watches followed lessons, to call by hand. It is served by its schedule. */
export const checkFollowsNow = defineFunction({
  title: "Check the lessons you follow",
  description: CHECK_DESCRIPTION,
  id: "asvz::follows::check",
  onBehalf: "nobody_else",
  // Its schedule serves it with an input of its own, which cron fills.
  input: RunInput,
  output: RunOutput,
});

const Before = Schema.Struct({
  ends: Schema.String,
  facilities: Schema.Array(Schema.String),
  rooms: Schema.Array(Schema.String),
  starts: Schema.String,
});

const followed = {
  lesson: Lesson,
  whole_class: Schema.Boolean.annotate({
    description: "The lesson is followed as one of its class.",
  }),
};

const OpeningEvent = Schema.Struct({
  ...followed,
  opens: Schema.String.annotate({ description: "When enrolment opens." }),
});
export const onEnrolmentOpening = defineFunction({
  description:
    "Raised once for a followed lesson shortly before its enrolment opens (the leadSeconds setting), or as soon as it is seen within a minute after; again if ASVZ moves the opening or raising it failed. Not raised for a lesson whose enrolment opened earlier. Call asvz::enrolments::create once it has opened: before then it fails with NotOpenYet. Nothing enrols by itself.",
  id: "asvz::on-enrolment-opening",
  input: OpeningEvent,
  output: OpeningEvent,
  private: true,
});

const FreedEvent = Schema.Struct({ ...followed, free: Schema.Int });
export const onPlaceFreed = defineFunction({
  description:
    "Raised when a followed lesson that was full has a free place again while enrolment is open.",
  id: "asvz::on-place-freed",
  input: FreedEvent,
  output: FreedEvent,
  private: true,
});

const CancelledEvent = Schema.Struct({
  ...followed,
  reason: Schema.NullOr(Schema.String),
});
export const onLessonCancelled = defineFunction({
  description:
    "Raised when ASVZ cancels a followed lesson, once unless raising it failed.",
  id: "asvz::on-lesson-cancelled",
  input: CancelledEvent,
  output: CancelledEvent,
  private: true,
});

const MovedEvent = Schema.Struct({ ...followed, before: Before });
export const onLessonMoved = defineFunction({
  description:
    "Raised when a followed lesson's time, facility or room changes. before holds what it was.",
  id: "asvz::on-lesson-moved",
  input: MovedEvent,
  output: MovedEvent,
  private: true,
});
