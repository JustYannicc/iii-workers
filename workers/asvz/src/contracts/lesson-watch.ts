// One chat watches a public lesson. Its notes, instructors and cancellation text stay on the page.
import { Schema } from "effect";
import { defineWatch } from "iii-effect-adapters/watch-contract";
import { takesOnly } from "person-approval/line";

import { LessonId } from "../shapes.ts";

const snapshot = Schema.Struct({
  ends: Schema.String,
  enrolment: Schema.Literals(["not_yet", "open", "closed", "unknown", "none"]),
  facilities: Schema.Array(Schema.String),
  free: Schema.NullOr(Schema.Int),
  last_known_free: Schema.NullOr(Schema.Int).annotate({
    description:
      "The most recent free count ASVZ gave, or null if it has never given one.",
  }),
  lesson_id: LessonId,
  rooms: Schema.Array(Schema.String),
  starts: Schema.String,
  state: Schema.Literals(["coming", "cancelled", "over", "gone"]),
});
export type LessonState = typeof snapshot.Type;

export const lessonWatch = defineWatch({
  called: "an ASVZ lesson",
  doneWhen: "cancelled, over or gone",
  kinds:
    "place_freed (full before, now free with enrolment open), enrolment_opened, moved (time, facility or room), and at the end cancelled, over or gone (ASVZ no longer has the lesson)",
  prefix: "asvz::lessons",
  readWith: "asvz::lessons::get",
  snapshot,
  takesOnly,
  thing: Schema.Struct({ lesson_id: LessonId }),
});

export const {
  onEvent: lessonEvent,
  unwatch: unwatchLesson,
  watch: watchLesson,
  watchLook: lookAtLessons,
  watchStatus: lessonWatchStatus,
} = lessonWatch;
