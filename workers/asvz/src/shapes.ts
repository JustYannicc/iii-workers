/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes callers get: a lesson, a timetable hit, an enrolment, a membership, a course
// registration. Field names are this worker's, the same whichever ASVZ page a value came from;
// raw.ts reads ASVZ's own answers into them.
import { Schema } from "effect";

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

export const LessonId = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1)
).annotate({
  description:
    "A lesson's id: the number in its link, schalter.asvz.ch/tn/lessons/<id>.",
});

/**
 * The guard's facts for a function that changes something at ASVZ in the member's name: a write,
 * for this account. Whether a person confirms it is the approval policy's decision.
 */
export const writes = {
  guard: {
    facts: ({ account: name }: { readonly account?: string }) => ({
      ...(name === undefined ? {} : { account: name }),
      effect: "write" as const,
    }),
  },
};

/**
 * What the person approves about a lesson, as asvz::lessons::get shows it: the worker reads the
 * lesson again after the approval and sends nothing if any of it moved.
 */
export const ApprovedLesson = {
  place: Schema.String.annotate({
    description:
      'The lesson\'s facilities as asvz::lessons::get names them, joined by ", ".',
  }),
  starts: Schema.String.annotate({
    description: "When the lesson starts, as asvz::lessons::get gives it.",
  }),
  title: Schema.String.annotate({
    description: "The lesson's title, as asvz::lessons::get gives it.",
  }),
};

/** A lesson's place, as the person approves it: its facilities' names, joined. */
export const placeOf = (facilities: readonly { readonly name: string }[]) =>
  facilities.map(({ name }) => name).join(", ");

export const account = Schema.optionalKey(
  Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,62}$/u)).annotate(
    {
      description:
        "The signed-in ASVZ account's name, such as personal. Left out: the only, or default, account.",
    }
  )
);

/** A date and time with its offset, as ASVZ gives it, such as 2026-12-15T08:00:00+01:00. */
const Moment = Schema.String.annotate({
  description: "A date and time with its offset, ISO 8601.",
});

export const Enrolment = Schema.Struct({
  cancel_until: Schema.NullOr(Moment).annotate({
    description: "Until when a member may withdraw.",
  }),
  closes: Schema.NullOr(Moment).annotate({
    description: "When enrolment closes, usually the lesson's start.",
  }),
  how: Schema.Literals([
    "enrolment",
    "registration",
    "none",
    "elsewhere",
  ]).annotate({
    description:
      "enrolment: enrol here with asvz::enrolments::create. registration: a course, registered and paid for on ASVZ's site. none: its page offers no enrolment (open to all, or enrolment switched off). elsewhere: booked on another site.",
  }),
  opens: Schema.NullOr(Moment).annotate({
    description: "When enrolment opens.",
  }),
});
export type Enrolment = typeof Enrolment.Type;

export const Places = Schema.Struct({
  free: Schema.NullOr(Schema.Int),
  max: Schema.NullOr(Schema.Int),
  taken: Schema.NullOr(Schema.Int),
});

export const Facility = Schema.Struct({
  id: Schema.Int.annotate({ description: "The facility's id in ASVZ's app." }),
  name: Schema.String,
  short: Schema.NullOr(Schema.String),
});

/** One lesson, everything ASVZ's lesson page shows anyone. */
export const Lesson = Schema.Struct({
  cancellation_reason: Schema.NullOr(Schema.String),
  cancelled: Schema.Boolean,
  class_id: Schema.Int.annotate({
    description:
      "The class this lesson is one of (ASVZ's event): the same class every week shares it.",
  }),
  details: Schema.NullOr(Schema.String).annotate({
    description:
      "What to bring and other notes, as ASVZ writes them (Markdown).",
  }),
  ends: Moment,
  enrolment: Enrolment,
  facilities: Schema.Array(Facility),
  id: LessonId,
  instructors: Schema.Array(Schema.String),
  language: Schema.NullOr(Schema.String),
  level: Schema.NullOr(Schema.String),
  location: Schema.NullOr(Schema.String).annotate({
    description: "Where it is held when that is not a facility of ASVZ.",
  }),
  meeting_point: Schema.NullOr(Schema.String),
  places: Places,
  rooms: Schema.Array(Schema.String),
  sport: Schema.Struct({ id: Schema.Int, name: Schema.String }),
  starts: Moment,
  title: Schema.String,
  url: Schema.String,
});
export type Lesson = typeof Lesson.Type;

/** One row of the timetable, as the search on ASVZ's timetable page returns it. */
export const Hit = Schema.Struct({
  cancelled: Schema.Boolean,
  ends: Moment,
  enrolment: Schema.Struct({
    closes: Schema.NullOr(Moment),
    opens: Schema.NullOr(Moment),
  }),
  facilities: Schema.Array(Schema.String),
  id: Schema.NullOr(LessonId).annotate({
    description:
      "The lesson's id for asvz::lessons::get and asvz::enrolments::create; null for a course or event, whose page is elsewhere.",
  }),
  instructors: Schema.Array(Schema.String),
  kind: Schema.String.annotate({
    description:
      "Lektion (a lesson), Kurs (a course) and so on, as ASVZ names it.",
  }),
  places: Places,
  sport: Schema.String,
  starts: Moment,
  title: Schema.String,
  url: Schema.String,
});
export type Hit = typeof Hit.Type;

export const Choice = Schema.Struct({
  count: Schema.Int.annotate({
    description: "Lessons and events from the given date on.",
  }),
  id: Schema.String,
  name: Schema.String,
});

/** ASVZ's codes for an enrolment's or a registration's state, named as its app names them. */
export const STATES = {
  0: "none",
  1: "waitlist",
  2: "temporary",
  3: "payment_pending",
  4: "enrolled",
  5: "additional_payment",
  6: "cancelled",
  80: "pass_photo",
  90: "new",
  91: "expired",
  92: "error",
  93: "deleted",
  99: "user_data",
  331: "cancelled_by_asvz",
} as const;

/** ASVZ's code for an enrolment that holds a place. */
export const ENROLLED = 4;

export const State = Schema.String.annotate({
  description:
    "enrolled, waitlist, cancelled, cancelled_by_asvz, deleted, expired, payment_pending, temporary, new, error; unknown-<code> for a code ASVZ added since.",
});

export const stateOf = (code: number): string =>
  (STATES as Record<number, string>)[code] ?? `unknown-${code}`;

export const MyEnrolment = Schema.Struct({
  ends: Schema.NullOr(Moment),
  lesson_id: LessonId,
  location: Schema.NullOr(Schema.String),
  place_number: Schema.NullOr(Schema.Int).annotate({
    description: "The member's place number in the lesson.",
  }),
  room: Schema.NullOr(Schema.String),
  sport: Schema.NullOr(Schema.String),
  starts: Schema.NullOr(Moment),
  state: State,
  state_code: Schema.Int,
  title: Schema.NullOr(Schema.String),
});
export type MyEnrolment = typeof MyEnrolment.Type;

export const Membership = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  id: Schema.NullOr(Schema.String),
  person_membership_id: Schema.NullOr(Schema.String).annotate({
    description:
      "The member's own membership record, for asvz::memberships::insurance-confirmation.",
  }),
  state: State,
  state_code: Schema.NullOr(Schema.Int),
  valid_from: Schema.NullOr(Moment),
  valid_until: Schema.NullOr(Moment),
});

export const Registration = Schema.Struct({
  class_id: Schema.NullOr(Schema.Int),
  id: Schema.NullOr(Schema.String),
  state: State,
  state_code: Schema.Int,
  title: Schema.NullOr(Schema.String),
});

/** An entry of the member's course waitlist. */
export const WaitlistEntry = Schema.Struct({
  class_id: Schema.NullOr(Schema.Int),
  ends: Schema.NullOr(Moment),
  free_places: Schema.NullOr(Schema.Int).annotate({
    description: "Places free on the course now; null when ASVZ does not say.",
  }),
  id: Schema.String.annotate({
    description:
      "The registration's id, for asvz::registrations::leave-waitlist.",
  }),
  sport: Schema.NullOr(Schema.String),
  starts: Schema.NullOr(Moment),
  title: Schema.NullOr(Schema.String),
});

/** A followed lesson, or a followed class (every lesson of it within lookAheadDays). */
export const Follow = Schema.Struct({
  class_id: Schema.Int,
  lesson_id: LessonId.annotate({
    description:
      "The lesson followed, or for a class the lesson it was followed from.",
  }),
  title: Schema.String,
  whole_class: Schema.Boolean,
});
export type Follow = typeof Follow.Type;
