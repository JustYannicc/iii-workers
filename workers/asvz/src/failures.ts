/* oxlint-disable max-classes-per-file, no-redeclare -- the worker's failures, each saying what helps; a union and its type share a name. */
// What an ASVZ function can fail with. Each says what happens next: a person acts, the call is
// tried later, or the caller changes what it asks.
import { Schema } from "effect";

/** No exit node is set, so nothing is sent to ASVZ. */
export class ExitNodeRequired extends Schema.TaggedError<ExitNodeRequired>()(
  "ExitNodeRequired",
  { variable: Schema.Literal("ASVZ_EGRESS_ROUTE") }
) {
  override get message() {
    return `ASVZ is reached only through an exit node, and none is named: whoever runs the machine sets ${this.variable} in the asvz worker's environment. Nothing was sent.`;
  }
}

/** The named exit-node route is not up, or could not say; nothing was sent, nothing went direct. */
export class ExitNodeDown extends Schema.TaggedError<ExitNodeDown>()(
  "ExitNodeDown",
  { reason: Schema.String, route: Schema.String }
) {
  override get message() {
    return `the exit-node route ${this.route} is not up (${this.reason}): nothing was sent`;
  }
}

/**
 * No usable answer from ASVZ: it, or the exit node in front of it, could not be reached, answered
 * with a gateway's error or 429, or did not answer in time. Nothing went out directly.
 */
export class AsvzUnavailable extends Schema.TaggedError<AsvzUnavailable>()(
  "AsvzUnavailable",
  { reason: Schema.String }
) {
  override get message() {
    return `no usable answer from ASVZ through the exit node: ${this.reason}`;
  }
}

/** ASVZ answered with an error. */
export class AsvzRefused extends Schema.TaggedError<AsvzRefused>()(
  "AsvzRefused",
  { reason: Schema.String, status: Schema.Int }
) {
  override get message() {
    return `ASVZ answered HTTP ${this.status}: ${this.reason}`;
  }
}

/** ASVZ answered with something this worker cannot read; its pages may have changed. */
export class UnexpectedAnswer extends Schema.TaggedError<UnexpectedAnswer>()(
  "UnexpectedAnswer",
  { reason: Schema.String }
) {
  override get message() {
    return `ASVZ answered with something this worker cannot read: ${this.reason}`;
  }
}

export const SIGN_IN_UNAVAILABLE =
  "ASVZ sign-in needs a fixed exit node. The browser cannot route the sign-in tab through it yet.";

/** The account is not signed in to ASVZ, or its sign-in lapsed. */
export class SignInRequired extends Schema.TaggedError<SignInRequired>()(
  "SignInRequired",
  { account: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `the ASVZ account ${this.account} is signed out: ${this.reason}`;
  }
}

/**
 * The signed-in session sent nothing: it would not have left through the exit node, it is being
 * used faster than a person would, or it does not know the account. Nothing reached ASVZ.
 */
export class SessionRefused extends Schema.TaggedError<SessionRefused>()(
  "SessionRefused",
  { account: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `nothing was sent to ASVZ for account ${this.account}: ${this.reason}`;
  }
}

export class NoSuchLesson extends Schema.TaggedError<NoSuchLesson>()(
  "NoSuchLesson",
  { lesson_id: Schema.Int }
) {
  override get message() {
    return `ASVZ has no lesson ${this.lesson_id}`;
  }
}

/** Enrolment has not opened yet; nothing was sent. */
export class NotOpenYet extends Schema.TaggedError<NotOpenYet>()("NotOpenYet", {
  lesson_id: Schema.Int,
  opens: Schema.String,
}) {
  override get message() {
    return `enrolment for lesson ${this.lesson_id} opens at ${this.opens}: call again once it has opened`;
  }
}

export class EnrolmentClosed extends Schema.TaggedError<EnrolmentClosed>()(
  "EnrolmentClosed",
  { closed: Schema.String, lesson_id: Schema.Int }
) {
  override get message() {
    return `enrolment for lesson ${this.lesson_id} closed at ${this.closed}`;
  }
}

/** The lesson takes no enrolment on ASVZ's site: it is open to all, or booked elsewhere. */
export class NotEnrollable extends Schema.TaggedError<NotEnrollable>()(
  "NotEnrollable",
  { lesson_id: Schema.Int, reason: Schema.String }
) {
  override get message() {
    return `lesson ${this.lesson_id} takes no enrolment here: ${this.reason}`;
  }
}

export class LessonCancelled extends Schema.TaggedError<LessonCancelled>()(
  "LessonCancelled",
  { lesson_id: Schema.Int, reason: Schema.NullOr(Schema.String) }
) {
  override get message() {
    return `lesson ${this.lesson_id} is cancelled${this.reason === null ? "" : `: ${this.reason}`}`;
  }
}

/**
 * The lesson is no longer what the person approved: its title, start or place moved since. Nothing
 * was sent; the person approves again with what the lesson shows now.
 */
export class LessonChanged extends Schema.TaggedError<LessonChanged>()(
  "LessonChanged",
  { changed: Schema.Array(Schema.String), lesson_id: Schema.Int }
) {
  override get message() {
    return `lesson ${this.lesson_id} is no longer what was approved (${this.changed.join(", ")} changed): nothing was sent; ask again with what asvz::lessons::get shows now`;
  }
}

/** ASVZ refused the attempt, such as for a full lesson. Its reason is kept. */
export class EnrolmentRefused extends Schema.TaggedError<EnrolmentRefused>()(
  "EnrolmentRefused",
  { lesson_id: Schema.Int, reason: Schema.String }
) {
  override get message() {
    return `ASVZ refused enrolment in lesson ${this.lesson_id}: ${this.reason}`;
  }
}

/**
 * The outcome cannot be told: the attempt's answer was lost (none, 5xx, 408, 429) and the place
 * is not shown as held, or ASVZ took the attempt but then showed no enrolment. The member may be enrolled or not;
 * asvz::enrolments::get says which once ASVZ answers it.
 */
export class EnrolmentUnknown extends Schema.TaggedError<EnrolmentUnknown>()(
  "EnrolmentUnknown",
  { lesson_id: Schema.Int, reason: Schema.String }
) {
  override get message() {
    return `whether lesson ${this.lesson_id} was booked is not known (${this.reason}): check with asvz::enrolments::get before trying again`;
  }
}

/** ASVZ refused the withdrawal, such as after the deadline to withdraw. */
export class WithdrawalRefused extends Schema.TaggedError<WithdrawalRefused>()(
  "WithdrawalRefused",
  { lesson_id: Schema.Int, reason: Schema.String }
) {
  override get message() {
    return `ASVZ refused withdrawal from lesson ${this.lesson_id}: ${this.reason}`;
  }
}

/** A profile change names a field the member's profile does not have; nothing was changed. */
export class UnknownProfileField extends Schema.TaggedError<UnknownProfileField>()(
  "UnknownProfileField",
  { fields: Schema.Array(Schema.String), known: Schema.Array(Schema.String) }
) {
  override get message() {
    return `the profile has no field ${this.fields.join(", ")}; it has ${this.known.join(", ")}`;
  }
}

/** The id is not an entry of the member's course waitlist; nothing was sent. */
export class NotOnWaitlist extends Schema.TaggedError<NotOnWaitlist>()(
  "NotOnWaitlist",
  { registration_id: Schema.String }
) {
  override get message() {
    return `${this.registration_id} is not on the member's course waitlist: take an id from asvz::registrations::waitlist`;
  }
}

/** ASVZ would not issue the health-insurer confirmation, with its reason. */
export class ConfirmationRefused extends Schema.TaggedError<ConfirmationRefused>()(
  "ConfirmationRefused",
  { reason: Schema.String }
) {
  override get message() {
    return `ASVZ did not issue the confirmation: ${this.reason}`;
  }
}

/** Something a person does in ASVZ that this worker does not do, with the route it needs. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability} is not offered: ${this.reason} It needs ${this.route}.`;
  }
}

/** Something a person does in ASVZ that no route does for an agent. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  { capability: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.capability} cannot be done for an agent: ${this.reason}`;
  }
}

/** What any request to ASVZ can fail with. */
export const Failure = Schema.Union([
  ExitNodeRequired,
  ExitNodeDown,
  AsvzUnavailable,
  AsvzRefused,
  UnexpectedAnswer,
]);
export type Failure = typeof Failure.Type;

/** What a request signed in as an account can fail with. */
export const SignedInFailure = Schema.Union([
  ExitNodeRequired,
  ExitNodeDown,
  AsvzUnavailable,
  AsvzRefused,
  UnexpectedAnswer,
  SignInRequired,
  SessionRefused,
]);
export type SignedInFailure = typeof SignedInFailure.Type;
