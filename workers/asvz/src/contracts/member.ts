/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// A member's own, as that member: enrolments, memberships, course registrations, and
// enrolling and withdrawing.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeId, NeedsPersonApproval } from "person-approval/contract";
import { asked } from "person-approval/line";

import {
  EnrolmentClosed,
  EnrolmentRefused,
  EnrolmentUnknown,
  LessonCancelled,
  LessonChanged,
  NoSuchLesson,
  NotEnrollable,
  NotOpenYet,
  SignedInFailure,
  WithdrawalRefused,
} from "../failures.ts";
import { enrolLine, withdrawLine } from "../lesson-lines.ts";
import {
  account,
  ApprovedLesson,
  LessonId,
  Membership,
  MyEnrolment,
  optional,
  Registration,
  writes,
} from "../shapes.ts";

export const listEnrolments = defineFunction({
  title: "List your lessons",
  description:
    "The member's lesson enrolments, coming or past, with each one's state and place number. left_out counts enrolments without a lesson id before filtering by date.",
  error: SignedInFailure,
  id: "asvz::enrolments::list",
  input: Schema.Struct({
    account,
    when: optional(
      Schema.Literals(["coming", "past", "all"]),
      "coming unless given."
    ),
  }),
  output: Schema.Struct({
    enrolments: Schema.Array(MyEnrolment),
    left_out: Schema.Int.annotate({
      description:
        "Enrolments ASVZ sent without a lesson id, before filtering by date.",
    }),
  }),
  readOnly: true,
});

export const getEnrolment = defineFunction({
  title: "Check your place in a lesson",
  description:
    "Whether the member is enrolled in one lesson, with the state and place number.",
  error: SignedInFailure,
  id: "asvz::enrolments::get",
  input: Schema.Struct({ account, lesson_id: LessonId }),
  output: Schema.Struct({
    enrolled: Schema.Boolean,
    enrolment: Schema.NullOr(MyEnrolment),
  }),
  readOnly: true,
});

/** The input of enrol, and the line the person reads. */
export const enrolment = asked(
  Schema.Struct({ account, lesson_id: LessonId, ...ApprovedLesson }),
  enrolLine
);

export const enrol = defineFunction({
  title: "Sign up for a lesson",
  description:
    "Enrols the member in a lesson: one attempt, made now, as the lesson page's button does, then the place read back. It takes a place others compete for, so it runs only on the person's approval of exactly this call: pass the lesson's title, start and place as asvz::lessons::get gives them, which the person reads; if the lesson moved since, it fails with LessonChanged and sends nothing. Before enrolment opens it fails with NotOpenYet, saying when it opens; already enrolled, it returns that enrolment. The worker never enrols by itself, and never tries again on its own.",
  error: Schema.Union([
    SignedInFailure,
    NeedsPersonApproval,
    LessonChanged,
    NoSuchLesson,
    NotOpenYet,
    EnrolmentClosed,
    NotEnrollable,
    LessonCancelled,
    EnrolmentRefused,
    EnrolmentUnknown,
  ]),
  ...writes,
  approvalDescribe: describeId({ id: "asvz::enrolments::create" }),
  id: "asvz::enrolments::create",
  input: enrolment.input,
  onBehalf: "sends",
  output: Schema.Struct({
    already: Schema.Boolean.annotate({
      description: "The member was enrolled before this call.",
    }),
    enrolment: MyEnrolment,
  }),
});

/** The input of withdraw, and the line the person reads. */
export const withdrawal = asked(
  Schema.Struct({
    account,
    cancel_until: Schema.NullOr(Schema.String).annotate({
      description:
        "Until when ASVZ takes a withdrawal, as asvz::lessons::get gives it (cancel_until); null when it does not say.",
    }),
    lesson_id: LessonId,
    ...ApprovedLesson,
  }),
  withdrawLine
);

export const withdraw = defineFunction({
  title: "Give up your place in a lesson",
  description:
    "Withdraws the member from a lesson they are enrolled in. It gives up a place others wait for and cannot be taken back, so it runs only on the person's approval of exactly this call: pass the lesson's title, start, place and cancel_until as asvz::lessons::get gives them, which the person reads; if the lesson moved since, it fails with LessonChanged and sends nothing. ASVZ allows it until the lesson's cancel_until.",
  error: Schema.Union([
    SignedInFailure,
    NeedsPersonApproval,
    LessonChanged,
    NoSuchLesson,
    WithdrawalRefused,
  ]),
  ...writes,
  approvalDescribe: describeId({ id: "asvz::enrolments::delete" }),
  id: "asvz::enrolments::delete",
  input: withdrawal.input,
  onBehalf: "sends",
  output: Schema.Struct({ withdrawn: Schema.Boolean }),
});

export const listMemberships = defineFunction({
  title: "List your memberships",
  description:
    "The member's ASVZ memberships, with what each is and from when until when it is valid.",
  error: SignedInFailure,
  id: "asvz::memberships::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ memberships: Schema.Array(Membership) }),
  readOnly: true,
});

export const listRegistrations = defineFunction({
  title: "List your courses",
  description:
    "The member's course registrations (courses are registered and paid for, unlike lessons), with each one's state, waitlist included.",
  error: SignedInFailure,
  id: "asvz::registrations::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ registrations: Schema.Array(Registration) }),
  readOnly: true,
});
