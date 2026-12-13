// A member's own, through the signed-in door: enrolments, enrolling with one attempt when called,
// and withdrawing. The answers are the shapes ASVZ's app reads; its error body is the one its
// enrolment button handles ({ errorStatus, errors: [{ message }] }).
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import {
  AsvzUnavailable,
  ExitNodeDown,
  enrol,
  EnrolmentRefused,
  EnrolmentUnknown,
  getEnrolment,
  LessonCancelled,
  LessonChanged,
  listEnrolments,
  NotEnrollable,
  ExitNodeRequired,
  NotOpenYet,
  SignInRequired,
  withdraw,
  WithdrawalRefused,
} from "../src/contracts.ts";
import {
  FACTS,
  fromAgent,
  fromNow,
  lesson,
  ok,
  SESSION,
  standIn,
  WITHDRAWAL,
} from "./support.ts";
import type { Asvz } from "./support.ts";

const full = {
  body: {
    errorStatus: "ValidationFailure",
    errors: [{ message: "Die Lektion ist ausgebucht." }],
  },
  status: 422,
};

const enrolled = (placeNumber: number) =>
  ok({ data: { placeNumber, status: 4 } });

/** A lesson whose enrolment opens at `opens`, a member not enrolled, `post` answering the attempt. */
const lessonOpening = (
  opens: string,
  post: () => ReturnType<Asvz>,
  readBack: () => ReturnType<Asvz> = () => enrolled(17)
) => {
  let isEnrolled = false;
  const asvz: Asvz = (request) => {
    if (request.method === "POST") {
      const answer = post();
      isEnrolled = typeof answer === "object" && answer.status === 200;
      return answer;
    }
    if (request.path.endsWith("/MyEnrollment")) {
      return isEnrolled ? readBack() : { body: null, status: 404 };
    }
    return ok(
      lesson({ enrollmentFrom: opens, enrollmentUntil: fromNow(3_600_000) })
    );
  };
  return asvz;
};

type Stand = Pick<ReturnType<typeof standIn>, "gate" | "run">;

/** The person allows this very enrolment, and the agent's call of it comes through the harness. */
const enrolling = async (
  stand: Stand,
  changes: Partial<typeof enrol.input.Type> = {}
) => {
  const input = { ...FACTS, ...changes };
  stand.gate.allow(enrol, input, SESSION);
  return await stand.run(call(enrol, input, fromAgent));
};

/** The person allows this very withdrawal; ASVZ takes it until the lesson's cancel_until. */
const withdrawing = async (stand: Stand) => {
  const input = WITHDRAWAL;
  stand.gate.allow(withdraw, input, SESSION);
  return await stand.run(call(withdraw, input, fromAgent));
};

const posts = (sent: readonly { readonly method: string }[]) =>
  sent.filter((request) => request.method === "POST").length;

test("enrolling makes one attempt, as the lesson page's button does, and reads the place back", async () => {
  const { gate, run, sent } = standIn(
    lessonOpening(fromNow(-60_000), () => ok({ data: {} }))
  );
  const result = await enrolling({ gate, run });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.already, false);
  assert.equal(result.success.enrolment.place_number, 17);
  assert.equal(result.success.enrolment.title, "Strength Basics");
  const post = sent.filter((request) => request.method === "POST");
  assert.deepEqual(
    post.map(({ account, body, path, site }) => ({
      account,
      body,
      path,
      site,
    })),
    [
      {
        account: "personal",
        body: {},
        path: "/Lessons/800001/Enrollment",
        site: "schalter",
      },
    ]
  );
});

test("before enrolment opens, nothing is sent and the answer says when it opens", async () => {
  const opens = fromNow(3_600_000);
  const { gate, run, sent } = standIn(
    lessonOpening(opens, () => ok({ data: {} }))
  );
  const result = await enrolling({ gate, run });
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOpenYet);
  assert.equal(result.failure.opens, opens);
  assert.deepEqual(
    sent.map(({ method, path }) => `${method} ${path}`),
    ["GET /Lessons/800001"]
  );
});

test("a full lesson is refused once, with ASVZ's reason, and not tried again", async () => {
  const { gate, run, sent } = standIn(
    lessonOpening(fromNow(-1000), () => full)
  );
  const result = await enrolling({ gate, run });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof EnrolmentRefused
  );
  assert.equal(result.failure.reason, "Die Lektion ist ausgebucht.");
  assert.equal(posts(sent), 1);
});

test("already enrolled: nothing is posted", async () => {
  const { gate, run, sent } = standIn((request) =>
    request.path.endsWith("/MyEnrollment")
      ? enrolled(3)
      : ok(
          lesson({
            enrollmentFrom: fromNow(-1000),
            enrollmentUntil: fromNow(60_000),
          })
        )
  );
  const result = await enrolling({ gate, run });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.already, true);
  assert.equal(posts(sent), 0);
});

test("a course, or a cancelled lesson, is refused before anything is posted", async () => {
  const course = standIn(() => ok(lesson({ webRegistrationType: 1 })));
  const isCourse = await enrolling(course);
  assert.ok(
    isCourse._tag === "Failure" && isCourse.failure instanceof NotEnrollable
  );
  assert.equal(posts(course.sent), 0);
  const cancelled = standIn(() =>
    ok(
      lesson({
        enrollmentFrom: fromNow(-1000),
        enrollmentUntil: fromNow(60_000),
        status: 3,
      })
    )
  );
  const isCancelled = await enrolling(cancelled);
  assert.ok(
    isCancelled._tag === "Failure" &&
      isCancelled.failure instanceof LessonCancelled,
    JSON.stringify(isCancelled)
  );
  assert.equal(posts(cancelled.sent), 0);
});

test("a lesson whose page shows no enrolment button is refused before anything is posted", async () => {
  const { gate, run, sent } = standIn(() =>
    ok(
      lesson({
        enrollmentEnabled: false,
        enrollmentFrom: fromNow(-1000),
        enrollmentUntil: fromNow(60_000),
      })
    )
  );
  const result = await enrolling({ gate, run });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotEnrollable,
    JSON.stringify(result)
  );
  assert.match(result.failure.reason, /switched off/u);
  assert.equal(posts(sent), 0);
});

test("a lapsed sign-in ends the call with nothing more sent", async () => {
  const { gate, run, sent } = standIn(
    lessonOpening(fromNow(-1000), () => ({ body: null, status: 401 }))
  );
  const result = await enrolling({ gate, run });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.equal(posts(sent), 1);
});

test("an attempt whose answer was lost, but which got the place: the read-back says enrolled", async () => {
  let posted = false;
  const { gate, run } = standIn((request) => {
    if (request.method === "POST") {
      posted = true;
      return "lost";
    }
    if (request.path.endsWith("/MyEnrollment")) {
      return posted ? enrolled(8) : { body: null, status: 404 };
    }
    return ok(
      lesson({
        enrollmentFrom: fromNow(-1000),
        enrollmentUntil: fromNow(3_600_000),
      })
    );
  });
  const result = await enrolling({ gate, run });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.enrolment.place_number, 8);
});

test("a lost answer or a gateway's error, with the place unreadable: not known, never refused", async () => {
  for (const lost of [
    "lost",
    { body: "upstream timed out", status: 504 },
  ] as const) {
    let posted = false;
    const { gate, run } = standIn((request) => {
      if (request.method === "POST") {
        posted = true;
        return lost;
      }
      if (request.path.endsWith("/MyEnrollment")) {
        return posted ? "lost" : { body: null, status: 404 };
      }
      return ok(
        lesson({
          enrollmentFrom: fromNow(-1000),
          enrollmentUntil: fromNow(3_600_000),
        })
      );
    });
    // oxlint-disable-next-line no-await-in-loop -- two cases, one after the other
    const result = await enrolling({ gate, run });
    assert.ok(
      result._tag === "Failure" && result.failure instanceof EnrolmentUnknown,
      JSON.stringify(result)
    );
  }
});

test("a gateway's error, with the place readable and not held: not known, since the attempt may still land", async () => {
  const { gate, run } = standIn(
    lessonOpening(fromNow(-1000), () => ({ body: "bad gateway", status: 502 }))
  );
  const result = await enrolling({ gate, run });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof EnrolmentUnknown
  );
  assert.match(result.failure.reason, /not held yet/u);
});

test("ASVZ took the attempt but shows no enrolment: its answers disagree, so it is not known", async () => {
  const { gate, run } = standIn(
    lessonOpening(
      fromNow(-1000),
      () => ok({ data: {} }),
      () => ({ body: null, status: 404 })
    )
  );
  const result = await enrolling({ gate, run });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof EnrolmentUnknown
  );
});

test("enrolled, though the place could not be read back: still a success", async () => {
  const { gate, run } = standIn(
    lessonOpening(
      fromNow(-1000),
      () => ok({ data: {} }),
      () => "lost"
    )
  );
  const result = await enrolling({ gate, run });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.enrolment.state, "enrolled");
  assert.equal(result.success.enrolment.place_number, null);
});

/** The lesson as ASVZ shows it, read again before a withdrawal; `withdrawal` answers the DELETE. */
const lessonThen =
  (withdrawal: Asvz): Asvz =>
  (request) =>
    request.method === "GET" ? ok(lesson()) : withdrawal(request);

test("withdrawing sends what the app's button sends, and passes on ASVZ's refusal", async () => {
  const fine = standIn(lessonThen(() => ok({ data: null })));
  const done = await withdrawing(fine);
  assert.ok(done._tag === "Success" && done.success.withdrawn);
  assert.deepEqual(
    fine.sent.map(({ body, method, path }) => ({ body, method, path })),
    [
      { body: undefined, method: "GET", path: "/Lessons/800001" },
      { body: {}, method: "DELETE", path: "/Lessons/800001/Enrollment" },
    ]
  );
  const late = standIn(
    lessonThen(() => ({
      body: {
        errorStatus: "NotUpdateable",
        errors: [{ message: "Abmeldefrist abgelaufen." }],
      },
      status: 422,
    }))
  );
  const refused = await withdrawing(late);
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof WithdrawalRefused
  );
  assert.equal(refused.failure.reason, "Abmeldefrist abgelaufen.");
});

test("the member's enrolments: coming by default, each with its state", async () => {
  const { run } = standIn(() =>
    ok([
      {
        lessonEnd: fromNow(86_400_000),
        lessonId: 800_002,
        lessonName: "Strength Basics",
        lessonStart: fromNow(86_000_000),
        location: "Sport Centre East",
        placeNumber: 5,
        room: "Hall A",
        sportName: "Strength",
        status: 4,
      },
      {
        lessonEnd: fromNow(-86_400_000),
        lessonId: 800_000,
        lessonName: "Strength Basics",
        lessonStart: fromNow(-86_800_000),
        placeNumber: 9,
        sportName: "Strength",
        status: 6,
      },
    ])
  );
  const coming = await run(call(listEnrolments, {}));
  assert.ok(coming._tag === "Success");
  assert.deepEqual(
    coming.success.enrolments.map(({ lesson_id, state }) => ({
      lesson_id,
      state,
    })),
    [{ lesson_id: 800_002, state: "enrolled" }]
  );
  const past = await run(call(listEnrolments, { when: "past" }));
  assert.ok(past._tag === "Success");
  assert.equal(past.success.enrolments[0]?.state, "cancelled");
  const all = await run(call(listEnrolments, { when: "all" }));
  assert.ok(all._tag === "Success");
  assert.equal(all.success.enrolments.length, 2);
});

test("one lesson's enrolment: ASVZ's 404 means not enrolled", async () => {
  const { run } = standIn(() => ({ body: null, status: 404 }));
  const result = await run(call(getEnrolment, { lesson_id: 800_001 }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { enrolled: false, enrolment: null });
});

test("without the exit node, a signed-in call is refused before it reaches the session", async () => {
  const { run, sent } = standIn(() => ok([]), { egressRoute: "" });
  const result = await run(call(listEnrolments, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ExitNodeRequired
  );
  assert.deepEqual(sent, []);
});

test("a gateway's error on withdrawing is not ASVZ refusing: the outcome is not known", async () => {
  const stand = standIn(
    lessonThen(() => ({ body: "bad gateway", status: 502 }))
  );
  const result = await withdrawing(stand);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AsvzUnavailable,
    JSON.stringify(result)
  );
});

test("with the exit-node route down, nothing is sent, public or signed in", async () => {
  const { gate, run, sent } = standIn(() => ok([]), { route: { up: false } });
  const signedIn = await run(call(listEnrolments, {}));
  assert.ok(
    signedIn._tag === "Failure" && signedIn.failure instanceof ExitNodeDown,
    JSON.stringify(signedIn)
  );
  assert.equal(signedIn.failure.reason, "exit node offline");
  const lesson800 = await enrolling({ gate, run });
  assert.ok(
    lesson800._tag === "Failure" && lesson800.failure instanceof ExitNodeDown
  );
  assert.deepEqual(sent, []);
});

/** A call refused because the route's status failed with `fails`, nothing sent. */
const refuses = async (fails: string) => {
  const { run, sent } = standIn(() => ok([]), { route: { fails } });
  const result = await run(call(getEnrolment, { lesson_id: 800_001 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ExitNodeDown,
    JSON.stringify(result)
  );
  assert.ok(
    result.failure.reason.includes(fails.split(":")[0] ?? ""),
    result.failure.reason
  );
  assert.deepEqual(sent, []);
};

test("a route still starting, or one the tailscale worker does not know, is refused like one that is down", async () => {
  await Promise.all([
    refuses("starting: the route has not been read yet"),
    refuses("unknown_route: no route named home"),
  ]);
});

test("a route that is down is refused though its answer still names a proxy", async () => {
  const { run } = standIn(() => ({ body: null, status: 404 }), {
    route: { up: false },
  });
  const result = await run(call(getEnrolment, { lesson_id: 800_001 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ExitNodeDown
  );
  assert.equal(result.failure.reason, "exit node offline");
});

test("without the person's allow of exactly this enrolment, nothing at all is sent", async () => {
  const { run, sent } = standIn(
    lessonOpening(fromNow(-1000), () => ok({ data: {} }))
  );
  const result = await run(call(enrol, FACTS, fromAgent));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsPersonApproval,
    JSON.stringify(result)
  );
  assert.deepEqual(sent, []);
});

test("an allow for other arguments is not this enrolment's: nothing is sent", async () => {
  const { gate, run, sent } = standIn(
    lessonOpening(fromNow(-1000), () => ok({ data: {} }))
  );
  gate.allow(enrol, { ...FACTS, lesson_id: 800_002 }, SESSION);
  const result = await run(call(enrol, FACTS, fromAgent));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
  );
  assert.deepEqual(sent, []);
});

test("an allow is spent by its enrolment: the same call again is refused, with nothing sent", async () => {
  const stand = standIn(lessonOpening(fromNow(-1000), () => ok({ data: {} })));
  const first = await enrolling(stand);
  assert.ok(first._tag === "Success", JSON.stringify(first));
  const posted = posts(stand.sent);
  const again = await stand.run(call(enrol, FACTS, fromAgent));
  assert.ok(
    again._tag === "Failure" && again.failure instanceof NeedsPersonApproval
  );
  assert.equal(posts(stand.sent), posted);
});

test("the enrolment goes as the request the person approved: one bound POST, the page's empty body", async () => {
  const stand = standIn(lessonOpening(fromNow(-1000), () => ok({ data: {} })));
  const result = await enrolling(stand);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    stand.sent
      .filter((one) => one.method === "POST")
      .map(({ account, approved, body, path }) => ({
        account,
        approved,
        body,
        path,
      })),
    [
      {
        account: "personal",
        approved: true,
        body: {},
        path: "/Lessons/800001/Enrollment",
      },
    ]
  );
});

test("a lesson that moved since the person approved it is not enrolled in: nothing is posted", async () => {
  const stand = standIn(lessonOpening(fromNow(-1000), () => ok({ data: {} })));
  const result = await enrolling(stand, {
    starts: "2026-12-15T09:00:00+01:00",
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof LessonChanged,
    JSON.stringify(result)
  );
  assert.deepEqual(result.failure.changed, ["starts"]);
  assert.equal(posts(stand.sent), 0);
});

test("a withdrawal without the person's allow sends nothing; with it, one bound DELETE", async () => {
  const stand = standIn(() => ok(lesson()));
  const refused = await stand.run(call(withdraw, WITHDRAWAL, fromAgent));
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NeedsPersonApproval
  );
  assert.equal(stand.sent.length, 0);
  const done = await withdrawing(stand);
  assert.ok(done._tag === "Success", JSON.stringify(done));
  assert.deepEqual(
    stand.sent
      .filter((one) => one.method === "DELETE")
      .map(({ approved, path }) => ({ approved, path })),
    [{ approved: true, path: "/Lessons/800001/Enrollment" }]
  );
});

test("a lesson whose title or place moved, or a withdrawal whose deadline moved, sends nothing", async () => {
  const opening = lessonOpening(fromNow(-1000), () => ok({ data: {} }));
  const [title, place] = await Promise.all([
    enrolling(standIn(opening), { title: "Strength Advanced" }),
    enrolling(standIn(opening), { place: "Sport Centre West" }),
  ]);
  assert.ok(title._tag === "Failure" && title.failure instanceof LessonChanged);
  assert.deepEqual(title.failure.changed, ["title"]);
  assert.ok(place._tag === "Failure" && place.failure instanceof LessonChanged);
  assert.deepEqual(place.failure.changed, ["place"]);
  const stand = standIn(lessonThen(() => ok({ data: null })));
  const moved = { ...WITHDRAWAL, cancel_until: "2026-12-13T20:00:00+01:00" };
  stand.gate.allow(withdraw, moved, SESSION);
  const late = await stand.run(call(withdraw, moved, fromAgent));
  assert.ok(late._tag === "Failure" && late.failure instanceof LessonChanged);
  assert.deepEqual(late.failure.changed, ["cancel_until"]);
  assert.equal(stand.sent.filter((one) => one.method === "DELETE").length, 0);
});
