// A member's own: enrolments, memberships, course registrations, and enrolling and withdrawing.
// Each is the call ASVZ's app makes for the same page or button, sent as the account through the
// signed-in door, in turn.
import { Clock, Effect, Result, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  AsvzUnavailable,
  EnrolmentClosed,
  EnrolmentRefused,
  EnrolmentUnknown,
  enrol,
  getEnrolment,
  LessonCancelled,
  listEnrolments,
  listMemberships,
  listRegistrations,
  NoSuchLesson,
  NotEnrollable,
  NotOpenYet,
  SignInRequired,
  WithdrawalRefused,
  withdraw,
} from "./contracts.ts";
import type { Lesson, MyEnrolment, SignedInFailure } from "./contracts.ts";
import { accepted, isOk, reasonOf, signedIn, unsure } from "./http.ts";
import type { Answer, Request } from "./http.ts";
import {
  at,
  enrolmentOf,
  itemsOf,
  listAnswer,
  membershipsOf,
  RawEnrolment,
  RawMemberships,
  RawRegistration,
  registrationsOf,
} from "./raw.ts";
import { ENROLLED } from "./shapes.ts";
import { fetchLesson } from "./timetable.ts";

/** ASVZ answering 401 or 403 to a signed-in call means the session lapsed. */
const signedOut = (account: string | undefined, answer: Answer) =>
  answer.status === 401 || answer.status === 403
    ? Effect.fail(
        new SignInRequired({
          account: account ?? "default",
          reason: `ASVZ answered HTTP ${answer.status}: the sign-in lapsed.`,
        })
      )
    : Effect.succeed(answer);

export const asMember = (account: string | undefined, request: Request) =>
  signedIn(account, request).pipe(
    Effect.flatMap((answer) => signedOut(account, answer))
  );

const MyEnrollmentAnswer = Schema.Struct({ data: RawEnrolment });

/** The member's enrolment in a lesson, or null when ASVZ has none (its app reads 404 so). */
const mine = (account: string | undefined, lessonId: number) =>
  asMember(account, {
    method: "GET",
    path: `/Lessons/${lessonId}/MyEnrollment`,
    site: "schalter",
  }).pipe(
    Effect.flatMap((answer) =>
      answer.status === 404
        ? Effect.succeed(null)
        : accepted(MyEnrollmentAnswer)(answer).pipe(
            Effect.map(({ data }) => enrolmentOf(data, lessonId))
          )
    )
  );

/** Fill what the enrolment answer leaves out from the lesson itself. */
const withLesson = (enrolment: MyEnrolment, lesson: Lesson): MyEnrolment => ({
  ...enrolment,
  ends: enrolment.ends ?? lesson.ends,
  location:
    enrolment.location ?? lesson.location ?? lesson.facilities[0]?.name ?? null,
  room: enrolment.room ?? lesson.rooms[0] ?? null,
  sport: enrolment.sport ?? lesson.sport.name,
  starts: enrolment.starts ?? lesson.starts,
  title: enrolment.title ?? lesson.title,
});

export const listEnrolmentsLive = implement(
  listEnrolments,
  ({ account, when }) =>
    Effect.gen(function* listing() {
      const log = yield* EvlogLogger;
      const answer = yield* asMember(account, {
        method: "GET",
        path: "/Enrollments",
        site: "schalter",
      }).pipe(Effect.flatMap(accepted(listAnswer(RawEnrolment))));
      const now = yield* Clock.currentTimeMillis;
      const wanted = when ?? "coming";
      const enrolments = itemsOf(answer)
        .flatMap((raw) =>
          raw.lessonId === undefined || raw.lessonId === null
            ? []
            : [enrolmentOf(raw, raw.lessonId)]
        )
        .filter((enrolment) => {
          const end = Date.parse(enrolment.ends ?? enrolment.starts ?? "");
          const coming = Number.isNaN(end) || end >= now;
          return wanted === "all" || (wanted === "coming") === coming;
        });
      log.set({ enrolments: { returned: enrolments.length, when: wanted } });
      return { enrolments };
    })
);

export const getEnrolmentLive = implement(
  getEnrolment,
  ({ account, lesson_id }) =>
    Effect.gen(function* gettingEnrolment() {
      const log = yield* EvlogLogger;
      const enrolment = yield* mine(account, lesson_id);
      log.set({
        enrolment: { found: enrolment !== null, state: enrolment?.state },
        lesson: { id: lesson_id },
      });
      return {
        enrolled: enrolment?.state_code === ENROLLED,
        enrolment,
      };
    })
);

/** Whether the lesson takes an enrolment now; before it opens, when it will. */
const enrollable = (lesson: Lesson, now: number) =>
  Effect.gen(function* checking() {
    if (lesson.cancelled) {
      return yield* new LessonCancelled({
        lesson_id: lesson.id,
        reason: lesson.cancellation_reason,
      });
    }
    if (lesson.enrolment.how !== "enrolment") {
      return yield* new NotEnrollable({
        lesson_id: lesson.id,
        reason: {
          elsewhere: "it is booked on another site.",
          enrolment: "",
          none: "its page offers no enrolment: it is open to all, or enrolment is switched off.",
          registration:
            "it is a course, registered and paid for on ASVZ's site (asvz::registrations::create).",
        }[lesson.enrolment.how],
      });
    }
    const closes = at(lesson.enrolment.closes);
    if (!Number.isNaN(closes) && now >= closes) {
      return yield* new EnrolmentClosed({
        closed: lesson.enrolment.closes ?? "",
        lesson_id: lesson.id,
      });
    }
    if (now < at(lesson.enrolment.opens)) {
      return yield* new NotOpenYet({
        lesson_id: lesson.id,
        opens: lesson.enrolment.opens ?? "",
      });
    }
    return lesson;
  });

/** What became of the one attempt. */
interface Tried {
  readonly enrolled: boolean;
  /** The answer was lost or came from in front of ASVZ: the attempt may have got the place. */
  readonly lost: boolean;
  readonly reason: string;
}

/** The one attempt, as the lesson page's button makes it. */
const attempt = (account: string | undefined, lessonId: number) =>
  Effect.gen(function* attempting() {
    const sent = yield* Effect.result(
      asMember(account, {
        body: {},
        method: "POST",
        path: `/Lessons/${lessonId}/Enrollment`,
        site: "schalter",
      })
    );
    if (Result.isFailure(sent)) {
      // Lost on the way (the exit node, a timeout): it may have reached ASVZ.
      if (sent.failure._tag === "AsvzUnavailable") {
        return {
          enrolled: false,
          lost: true,
          reason: sent.failure.reason,
        } satisfies Tried;
      }
      return yield* sent.failure;
    }
    const answer = sent.success;
    if (isOk(answer)) {
      return { enrolled: true, lost: false, reason: "" } satisfies Tried;
    }
    if (unsure(answer.status)) {
      return {
        enrolled: false,
        lost: true,
        reason: `HTTP ${answer.status}: ${reasonOf(answer.body)}`,
      } satisfies Tried;
    }
    if (answer.status === 404) {
      return yield* new NoSuchLesson({ lesson_id: lessonId });
    }
    return {
      enrolled: false,
      lost: false,
      reason: reasonOf(answer.body),
    } satisfies Tried;
  });

/**
 * What the attempt and the read-back say together: the member's enrolment (null when only the
 * attempt's answer says so), or why not.
 */
const verdict = (
  tried: Tried,
  readBack: Result.Result<MyEnrolment | null, SignedInFailure>,
  lessonId: number
) =>
  Effect.gen(function* deciding() {
    const after = Result.isSuccess(readBack) ? readBack.success : null;
    const holds = after?.state_code === ENROLLED;
    // ASVZ took the attempt but says the member holds no place: its two answers disagree.
    if (tried.enrolled && Result.isSuccess(readBack) && !holds) {
      return yield* new EnrolmentUnknown({
        lesson_id: lessonId,
        reason: `ASVZ took the attempt but then showed the enrolment as ${after?.state ?? "absent"}`,
      });
    }
    if (holds || tried.enrolled) {
      return after;
    }
    // An answer lost on the way may still get the place after the read-back, or never have
    // reached ASVZ: saying no then would be a guess.
    if (tried.lost) {
      return yield* new EnrolmentUnknown({
        lesson_id: lessonId,
        reason: Result.isFailure(readBack)
          ? `${tried.reason}; reading the place back failed: ${readBack.failure.message}`
          : `${tried.reason}; the place is not held yet`,
      });
    }
    return yield* new EnrolmentRefused({
      lesson_id: lessonId,
      reason: tried.reason,
    });
  });

export const enrolLive = implement(enrol, ({ account, lesson_id }) =>
  Effect.gen(function* enrolling() {
    const log = yield* EvlogLogger;
    log.set({ lesson: { id: lesson_id } });
    const lesson = yield* fetchLesson(lesson_id);
    yield* enrollable(lesson, yield* Clock.currentTimeMillis);
    const before = yield* mine(account, lesson_id);
    if (before?.state_code === ENROLLED) {
      log.set({ enrolment: { already: true } });
      return { already: true, enrolment: withLesson(before, lesson) };
    }
    const tried = yield* attempt(account, lesson_id);
    // Whatever the answer said, the place is read back: an attempt whose answer was lost may
    // have got it.
    const after = yield* verdict(
      tried,
      yield* Effect.result(mine(account, lesson_id)),
      lesson_id
    );
    log.set({ enrolment: { state: after?.state ?? "enrolled" } });
    return {
      already: false,
      enrolment: withLesson(
        after ?? enrolmentOf({ status: ENROLLED }, lesson_id),
        lesson
      ),
    };
  })
);

export const withdrawLive = implement(withdraw, ({ account, lesson_id }) =>
  Effect.gen(function* withdrawing() {
    const log = yield* EvlogLogger;
    log.set({ lesson: { id: lesson_id } });
    const answer = yield* asMember(account, {
      body: {},
      method: "DELETE",
      path: `/Lessons/${lesson_id}/Enrollment`,
      site: "schalter",
    });
    if (unsure(answer.status)) {
      // From in front of ASVZ: the withdrawal may or may not have happened.
      return yield* new AsvzUnavailable({
        reason: `HTTP ${answer.status} on withdrawing; asvz::enrolments::get says whether the place is still held`,
      });
    }
    if (!isOk(answer)) {
      return yield* new WithdrawalRefused({
        lesson_id,
        reason: reasonOf(answer.body),
      });
    }
    return { withdrawn: true };
  })
);

export const listMembershipsLive = implement(listMemberships, ({ account }) =>
  asMember(account, {
    method: "GET",
    path: "/memberships/my",
    site: "schalter",
  }).pipe(
    Effect.flatMap(accepted(RawMemberships)),
    Effect.map((raw) => ({ memberships: membershipsOf(raw) }))
  )
);

export const listRegistrationsLive = implement(
  listRegistrations,
  ({ account }) =>
    asMember(account, {
      method: "GET",
      path: "/Registrations",
      site: "schalter",
    }).pipe(
      Effect.flatMap(accepted(listAnswer(RawRegistration))),
      Effect.map((answer) => ({
        registrations: registrationsOf(itemsOf(answer)),
      }))
    )
);
