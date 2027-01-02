/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The timetable: what anyone can read on asvz.ch, no sign-in.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Failure, NoSuchLesson } from "../failures.ts";
import { Choice, Hit, Lesson, LessonId, optional } from "../shapes.ts";

const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)
).annotate({ description: "A day in ASVZ's own time zone, YYYY-MM-DD." });

const Time = Schema.String.check(
  Schema.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/u)
).annotate({ description: "A time of day in ASVZ's own time zone, HH:mm." });

const FilterId = Schema.String.check(Schema.isPattern(/^\d{1,9}$/u));
const filter = (what: string) =>
  optional(FilterId, `Only ${what}: its id from asvz::filters::list.`);

export const searchLessons = defineFunction({
  title: "Search lessons",
  description:
    "Searches ASVZ's timetable, from a day and time on, by sport, facility, instructor, weekday, words or free places. The same search as the timetable page on asvz.ch.",
  error: Failure,
  id: "asvz::lessons::search",
  input: Schema.Struct({
    date: optional(Day, "From this day on; today unless given."),
    facility: filter("at this facility"),
    free_only: optional(Schema.Boolean, "Only lessons with a free place."),
    instructor: filter("with this instructor"),
    kind: filter("of this kind (lesson, course, event)"),
    label: filter("of this group of sports, such as dance"),
    level: filter("at this level"),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 60, minimum: 1 })),
      "Most rows to return, 20 unless given."
    ),
    offset: optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      "Rows to skip: the next_offset of the page before."
    ),
    sport: filter("of this sport"),
    text: optional(
      Schema.String.check(Schema.isMaxLength(100)),
      "Words to look for, such as yoga."
    ),
    time: optional(Time, "From this time on that day; 00:00 unless given."),
    weekday: filter("on this weekday"),
  }),
  output: Schema.Struct({
    lessons: Schema.Array(Hit),
    next_offset: Schema.NullOr(Schema.Int),
    total: Schema.Int,
  }),
  readOnly: true,
});

export const listFilters = defineFunction({
  title: "List what you can search by",
  description:
    "The sports, facilities, instructors, groups of sports, levels, kinds and weekdays the timetable can be searched by, with their ids for asvz::lessons::search.",
  error: Failure,
  id: "asvz::filters::list",
  input: Schema.Struct({
    date: optional(Day, "Count lessons from this day on; today unless given."),
  }),
  output: Schema.Struct({
    facilities: Schema.Array(Choice),
    instructors: Schema.Array(Choice),
    kinds: Schema.Array(Choice),
    labels: Schema.Array(Choice),
    levels: Schema.Array(Choice),
    sports: Schema.Array(Choice),
    weekdays: Schema.Array(Choice),
  }),
  readOnly: true,
});

export const getLesson = defineFunction({
  title: "Show a lesson",
  description:
    "One ASVZ lesson: when and where, instructors, free places, when enrolment opens and closes, until when one may withdraw, whether it is cancelled, and its class.",
  error: Schema.Union([Failure, NoSuchLesson]),
  id: "asvz::lessons::get",
  input: Schema.Struct({ lesson_id: LessonId }),
  output: Lesson,
  readOnly: true,
});

export const nextLessons = defineFunction({
  title: "List the class's next lessons",
  description:
    "The same class's coming lessons after one lesson, week by week, each checked to be that class. Weeks whose lesson is not where the class usually is come back in missing.",
  error: Schema.Union([Failure, NoSuchLesson]),
  id: "asvz::lessons::next",
  input: Schema.Struct({
    count: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 8, minimum: 1 })),
      "How many weeks ahead to look, 4 unless given."
    ),
    lesson_id: LessonId,
  }),
  output: Schema.Struct({
    lessons: Schema.Array(Lesson),
    missing: Schema.Array(Day).annotate({
      description:
        "Days a lesson of the class was expected and not found: moved, cancelled or not published yet.",
    }),
  }),
  readOnly: true,
});
