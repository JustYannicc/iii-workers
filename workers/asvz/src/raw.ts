/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// ASVZ's own answers, as its pages read them, and how each becomes this worker's shape. A field
// a shape can do without may be absent or null; the few it cannot (a lesson's id, times and
// title, an enrolment's state) are required, and an answer without them is UnexpectedAnswer.
// What a caller gets is shapes.ts.
import { Schema } from "effect";

import { stateOf } from "./shapes.ts";
import type { Hit, Lesson, MyEnrolment } from "./shapes.ts";

const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

// ── A lesson: GET schalter.asvz.ch/tn-api/api/Lessons/{id} ────────────────────────────────────

export const RawLesson = Schema.Struct({
  cancelationUntil: maybe(Schema.String),
  cancellationDate: maybe(Schema.String),
  cancellationReason: maybe(Schema.String),
  details: maybe(Schema.String),
  ends: Schema.String,
  enrollmentEnabled: maybe(Schema.Boolean),
  enrollmentFrom: maybe(Schema.String),
  enrollmentUntil: maybe(Schema.String),
  eventId: Schema.Int,
  externeAnmeldung: maybe(Schema.Boolean),
  facilities: maybe(
    Schema.Array(
      Schema.Struct({
        facilityId: Schema.Int,
        name: Schema.String,
        nameShort: maybe(Schema.String),
      })
    )
  ),
  id: Schema.Int,
  instructors: maybe(Schema.Array(Schema.Struct({ name: Schema.String }))),
  languageInfo: maybe(Schema.String),
  levelInfo: maybe(Schema.String),
  location: maybe(Schema.String),
  meetingPointInfo: maybe(Schema.String),
  participantCount: maybe(Schema.Int),
  participantsMax: maybe(Schema.Int),
  rooms: maybe(Schema.Array(Schema.String)),
  sportId: Schema.Int,
  sportName: Schema.String,
  starts: Schema.String,
  status: maybe(Schema.Int),
  title: Schema.String,
  webRegistrationType: maybe(Schema.Int),
});
export type RawLesson = typeof RawLesson.Type;

export const LessonAnswer = Schema.Struct({ data: RawLesson });

// ASVZ's app: 1 registration (a course), 4 no registration, 6 enrolment.
const howOf = (raw: RawLesson): Lesson["enrolment"]["how"] => {
  if (raw.externeAnmeldung === true) {
    return "elsewhere";
  }
  if (raw.webRegistrationType === 6) {
    // The lesson page shows its enrolment button only while enrollmentEnabled is true.
    return raw.enrollmentEnabled === false ? "none" : "enrolment";
  }
  if (raw.webRegistrationType === 1) {
    return "registration";
  }
  return "none";
};

const freeOf = (max: number | null, taken: number | null) =>
  max === null || taken === null ? null : Math.max(0, max - taken);

export const lessonOf = (raw: RawLesson): Lesson => {
  const max = raw.participantsMax ?? null;
  const taken = raw.participantCount ?? null;
  return {
    cancellation_reason: raw.cancellationReason ?? null,
    // ASVZ's app: lesson status 3 is cancelled.
    cancelled: raw.status === 3 || (raw.cancellationDate ?? null) !== null,
    class_id: raw.eventId,
    details: raw.details ?? null,
    ends: raw.ends,
    enrolment: {
      cancel_until: raw.cancelationUntil ?? null,
      closes: raw.enrollmentUntil ?? null,
      how: howOf(raw),
      opens: raw.enrollmentFrom ?? null,
    },
    facilities: (raw.facilities ?? []).map((facility) => ({
      id: facility.facilityId,
      name: facility.name,
      short: facility.nameShort ?? null,
    })),
    id: raw.id,
    instructors: (raw.instructors ?? []).map((instructor) => instructor.name),
    language: raw.languageInfo ?? null,
    level: raw.levelInfo ?? null,
    location: raw.location ?? null,
    meeting_point: raw.meetingPointInfo ?? null,
    places: { free: freeOf(max, taken), max, taken },
    rooms: [...(raw.rooms ?? [])],
    sport: { id: raw.sportId, name: raw.sportName },
    starts: raw.starts,
    title: raw.title,
    url: `https://schalter.asvz.ch/tn/lessons/${raw.id}`,
  };
};

// ── The timetable: GET www.asvz.ch/asvz_api/event_search ──────────────────────────────────────

const RawHit = Schema.Struct({
  cancelled: maybe(Schema.Boolean),
  event_type_name: maybe(Schema.String),
  facility_name: maybe(Schema.Array(Schema.String)),
  from_date: Schema.String,
  instructor_name: maybe(Schema.Array(Schema.String)),
  oe_from_date: maybe(Schema.String),
  oe_to_date: maybe(Schema.String),
  places_free: maybe(Schema.Int),
  places_max: maybe(Schema.Int),
  places_taken: maybe(Schema.Int),
  sport_name: maybe(Schema.String),
  title: Schema.String,
  to_date: Schema.String,
  url: Schema.String,
});

const Term = Schema.Struct({
  count: Schema.Int,
  label: Schema.String,
  tid: Schema.String,
});

export const SearchAnswer = Schema.Struct({
  count: Schema.Struct({ total: Schema.Int }),
  facets: maybe(
    Schema.Array(
      Schema.Struct({ id: Schema.String, terms: Schema.Array(Term) })
    )
  ),
  results: Schema.Array(RawHit),
});
export type SearchAnswer = typeof SearchAnswer.Type;

const LESSON_URL = /^https:\/\/schalter\.asvz\.ch\/tn\/lessons\/(?<id>\d+)$/u;

/** The lesson id in a timetable row's link. ASVZ's `nid` is another number: never use it. */
export const lessonIdOf = (url: string): number | null => {
  const found = LESSON_URL.exec(url)?.groups?.id;
  return found === undefined ? null : Number(found);
};

const LOCAL = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "2-digit",
  second: "2-digit",
  timeZone: "Europe/Zurich",
  year: "numeric",
});

/** A moment in ASVZ's own time zone, with its offset, the way its lesson page gives it. */
export const local = (iso: string): string => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) {
    return iso;
  }
  const part = Object.fromEntries(
    LOCAL.formatToParts(at).map(({ type, value }) => [type, value])
  );
  const wall = `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}`;
  const minutes = Math.round((Date.parse(`${wall}Z`) - at.getTime()) / 60_000);
  const sign = minutes < 0 ? "-" : "+";
  const hours = String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0");
  const rest = String(Math.abs(minutes) % 60).padStart(2, "0");
  return `${wall}${sign}${hours}:${rest}`;
};

const localOrNull = (iso: string | null | undefined) =>
  iso === undefined || iso === null ? null : local(iso);

/** A moment's milliseconds, NaN when there is none. */
export const at = (moment: string | null) =>
  moment === null ? Number.NaN : Date.parse(moment);

export const hitOf = (raw: typeof RawHit.Type): Hit => ({
  cancelled: raw.cancelled ?? false,
  ends: local(raw.to_date),
  enrolment: {
    closes: localOrNull(raw.oe_to_date),
    opens: localOrNull(raw.oe_from_date),
  },
  facilities: [...(raw.facility_name ?? [])],
  id: lessonIdOf(raw.url),
  instructors: [...(raw.instructor_name ?? [])],
  kind: raw.event_type_name ?? "",
  places: {
    free: raw.places_free ?? null,
    max: raw.places_max ?? null,
    taken: raw.places_taken ?? null,
  },
  sport: raw.sport_name ?? "",
  starts: local(raw.from_date),
  title: raw.title,
  url: raw.url,
});

// ── A member's own: Enrollments, Lessons/{id}/MyEnrollment, memberships/my, Registrations ─────

export const RawEnrolment = Schema.Struct({
  lessonEnd: maybe(Schema.String),
  lessonId: maybe(Schema.Int),
  lessonName: maybe(Schema.String),
  lessonStart: maybe(Schema.String),
  location: maybe(Schema.String),
  placeNumber: maybe(Schema.Int),
  room: maybe(Schema.String),
  sportName: maybe(Schema.String),
  status: Schema.Int,
});

/** A list as ASVZ's app reads it: the array itself, or wrapped in `data` as its other answers are. */
export const listAnswer = <S extends Schema.Top>(item: S) =>
  Schema.Union([
    Schema.Array(item),
    Schema.Struct({ data: Schema.Array(item) }),
  ]);

export const itemsOf = <A>(
  answer: readonly A[] | { readonly data: readonly A[] }
): readonly A[] => ("data" in answer ? answer.data : answer);

export const enrolmentOf = (
  raw: typeof RawEnrolment.Type,
  lessonId: number
): MyEnrolment => ({
  ends: raw.lessonEnd ?? null,
  lesson_id: raw.lessonId ?? lessonId,
  location: raw.location ?? null,
  place_number: raw.placeNumber ?? null,
  room: raw.room ?? null,
  sport: raw.sportName ?? null,
  starts: raw.lessonStart ?? null,
  state: stateOf(raw.status),
  state_code: raw.status,
  title: raw.lessonName ?? null,
});

const IdLike = Schema.Union([Schema.String, Schema.Int]);
const text = (value: string | number | null | undefined) =>
  value === null || value === undefined ? null : String(value);

export const RawMemberships = Schema.Struct({
  memberships: Schema.Array(
    Schema.Struct({
      description: maybe(Schema.String),
      id: maybe(IdLike),
      personMembershipId: maybe(IdLike),
      status: maybe(IdLike),
      validFrom: maybe(Schema.String),
      validUntil: maybe(Schema.String),
    })
  ),
});

export const membershipsOf = (raw: typeof RawMemberships.Type) =>
  raw.memberships.map((membership) => ({
    description: membership.description ?? null,
    id: text(membership.id),
    person_membership_id: text(membership.personMembershipId),
    state:
      typeof membership.status === "number"
        ? stateOf(membership.status)
        : (membership.status ?? "unknown"),
    state_code:
      typeof membership.status === "number" ? membership.status : null,
    valid_from: membership.validFrom ?? null,
    valid_until: membership.validUntil ?? null,
  }));

export const RawRegistration = Schema.Struct({
  eventId: maybe(Schema.Int),
  eventTitle: maybe(Schema.String),
  id: maybe(IdLike),
  status: Schema.Int,
  title: maybe(Schema.String),
});

export const registrationsOf = (
  raw: readonly (typeof RawRegistration.Type)[]
) =>
  raw.map((registration) => ({
    class_id: registration.eventId ?? null,
    id: text(registration.id),
    state: stateOf(registration.status),
    state_code: registration.status,
    title: registration.eventTitle ?? registration.title ?? null,
  }));

// ── The course waitlist: GET Registrations/Status/WaitList ─────────────────────────────────────

export const RawWaitlistEntry = Schema.Struct({
  availablePositions: maybe(Schema.Int),
  eventEnd: maybe(Schema.String),
  eventId: maybe(Schema.Int),
  eventName: maybe(Schema.String),
  eventStart: maybe(Schema.String),
  id: IdLike,
  sportName: maybe(Schema.String),
});

export const waitlistEntryOf = (raw: typeof RawWaitlistEntry.Type) => ({
  class_id: raw.eventId ?? null,
  ends: raw.eventEnd ?? null,
  free_places: raw.availablePositions ?? null,
  id: String(raw.id),
  sport: raw.sportName ?? null,
  starts: raw.eventStart ?? null,
  title: raw.eventName ?? null,
});

// ── A lesson's live stream: GET Lessons/{id}/livestream ────────────────────────────────────────

/** ASVZ's app: 0 not started yet, 1 starts soon, 2 live, 3 ended. */
export const STREAM_STATES = {
  0: "not_started",
  1: "starting_soon",
  2: "live",
  3: "ended",
} as const;

export const RawLivestream = Schema.Struct({
  showBeforeStartInSeconds: maybe(Schema.Int),
  status: Schema.Int,
});

// ── The health-insurer confirmation: POST Memberships/{id}/HealthInsuranceSummary/Request ──────

/** ASVZ's app: 1 success, 2 membership, 3 lessons, 4 too many requests, 5 anything else. */
export const CONFIRMATION_REFUSALS = {
  2: "the membership does not qualify",
  3: "there are not enough attended lessons",
  4: "too many confirmations were requested already",
  5: "ASVZ could not make it",
} as const;

export const RawConfirmation = Schema.Struct({ responseType: Schema.Int });
