// A member's own, through the signed-in door: enrolments, enrolling with one attempt when called,
// and withdrawing. The answers are the shapes ASVZ's app reads; its error body is the one its
// enrolment button handles ({ errorStatus, errors: [{ message }] }).
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call, testLayer } from "iii-effect";

import {
  AsvzUnavailable,
  ExitNodeDown,
  enrol,
  EnrolmentRefused,
  EnrolmentUnknown,
  getEnrolment,
  LessonCancelled,
  listEnrolments,
  NotEnrollable,
  ExitNodeRequired,
  NotOpenYet,
  SignInRequired,
  withdraw,
  WithdrawalRefused,
} from "../src/contracts.ts";
import { proofsLayer } from "../src/egress.ts";
import { functions } from "../src/functions.ts";
import { Public, sessionPending } from "../src/http.ts";
import { paceLayer } from "../src/pace.ts";
import { settings } from "../src/settings.ts";
import {
  defaults,
  fromNow,
  lesson,
  ok,
  routeStandIn,
  standIn,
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

const posts = (sent: readonly { readonly method: string }[]) =>
  sent.filter((request) => request.method === "POST").length;

await test("enrolling makes one attempt, as the lesson page's button does, and reads the place back", async () => {
  const { run, sent } = standIn(
    lessonOpening(fromNow(-60_000), () => ok({ data: {} }))
  );
  const result = await run(
    call(enrol, { account: "personal", lesson_id: 800_001 })
  );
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

await test("before enrolment opens, nothing is sent and the answer says when it opens", async () => {
  const opens = fromNow(3_600_000);
  const { run, sent } = standIn(lessonOpening(opens, () => ok({ data: {} })));
  const result = await run(call(enrol, { lesson_id: 800_001 }));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOpenYet);
  assert.equal(result.failure.opens, opens);
  assert.deepEqual(
    sent.map(({ method, path }) => `${method} ${path}`),
    ["GET /Lessons/800001"]
  );
});

await test("a full lesson is refused once, with ASVZ's reason, and not tried again", async () => {
  const { run, sent } = standIn(lessonOpening(fromNow(-1000), () => full));
  const result = await run(call(enrol, { lesson_id: 800_001 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof EnrolmentRefused
  );
  assert.equal(result.failure.reason, "Die Lektion ist ausgebucht.");
  assert.equal(posts(sent), 1);
});

await test("already enrolled: nothing is posted", async () => {
  const { run, sent } = standIn((request) =>
    request.path.endsWith("/MyEnrollment")
      ? enrolled(3)
      : ok(
          lesson({
            enrollmentFrom: fromNow(-1000),
            enrollmentUntil: fromNow(60_000),
          })
        )
  );
  const result = await run(call(enrol, { lesson_id: 800_001 }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.already, true);
  assert.equal(posts(sent), 0);
});

await test("a course, or a cancelled lesson, is refused before anything is posted", async () => {
  const course = standIn(() => ok(lesson({ webRegistrationType: 1 })));
  const isCourse = await course.run(call(enrol, { lesson_id: 800_001 }));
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
  const isCancelled = await cancelled.run(call(enrol, { lesson_id: 800_001 }));
  assert.ok(
    isCancelled._tag === "Failure" &&
      isCancelled.failure instanceof LessonCancelled,
    JSON.stringify(isCancelled)
  );
  assert.equal(posts(cancelled.sent), 0);
});

await test("a lapsed sign-in ends the call with nothing more sent", async () => {
  const { run, sent } = standIn(
    lessonOpening(fromNow(-1000), () => ({ body: null, status: 401 }))
  );
  const result = await run(call(enrol, { lesson_id: 800_001 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.equal(posts(sent), 1);
});

await test("an attempt whose answer was lost, but which got the place: the read-back says enrolled", async () => {
  let posted = false;
  const { run } = standIn((request) => {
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
  const result = await run(call(enrol, { lesson_id: 800_001 }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.enrolment.place_number, 8);
});

await test("a lost answer or a gateway's error, with the place unreadable: not known, never refused", async () => {
  for (const lost of [
    "lost",
    { body: "upstream timed out", status: 504 },
  ] as const) {
    let posted = false;
    const { run } = standIn((request) => {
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
    const result = await run(call(enrol, { lesson_id: 800_001 }));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof EnrolmentUnknown,
      JSON.stringify(result)
    );
  }
});

await test("a gateway's error, with the place readable and not held: not known, since the attempt may still land", async () => {
  const { run } = standIn(
    lessonOpening(fromNow(-1000), () => ({ body: "bad gateway", status: 502 }))
  );
  const result = await run(call(enrol, { lesson_id: 800_001 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof EnrolmentUnknown
  );
  assert.match(result.failure.reason, /not held yet/u);
});

await test("ASVZ took the attempt but shows no enrolment: its answers disagree, so it is not known", async () => {
  const { run } = standIn(
    lessonOpening(
      fromNow(-1000),
      () => ok({ data: {} }),
      () => ({ body: null, status: 404 })
    )
  );
  const result = await run(call(enrol, { lesson_id: 800_001 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof EnrolmentUnknown
  );
});

await test("enrolled, though the place could not be read back: still a success", async () => {
  const { run } = standIn(
    lessonOpening(
      fromNow(-1000),
      () => ok({ data: {} }),
      () => "lost"
    )
  );
  const result = await run(call(enrol, { lesson_id: 800_001 }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.enrolment.state, "enrolled");
  assert.equal(result.success.enrolment.place_number, null);
});

await test("withdrawing sends what the app's button sends, and passes on ASVZ's refusal", async () => {
  const fine = standIn(() => ok({ data: null }));
  const done = await fine.run(call(withdraw, { lesson_id: 800_001 }));
  assert.ok(done._tag === "Success" && done.success.withdrawn);
  assert.deepEqual(
    fine.sent.map(({ body, method, path }) => ({ body, method, path })),
    [{ body: {}, method: "DELETE", path: "/Lessons/800001/Enrollment" }]
  );
  const late = standIn(() => ({
    body: {
      errorStatus: "NotUpdateable",
      errors: [{ message: "Abmeldefrist abgelaufen." }],
    },
    status: 422,
  }));
  const refused = await late.run(call(withdraw, { lesson_id: 800_001 }));
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof WithdrawalRefused
  );
  assert.equal(refused.failure.reason, "Abmeldefrist abgelaufen.");
});

await test("the member's enrolments: coming by default, each with its state", async () => {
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

await test("one lesson's enrolment: ASVZ's 404 means not enrolled", async () => {
  const { run } = standIn(() => ({ body: null, status: 404 }));
  const result = await run(call(getEnrolment, { lesson_id: 800_001 }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { enrolled: false, enrolment: null });
});

await test("until signed-in web sessions are on the engine, signed-in functions say so and send nothing", async () => {
  const worker = Layer.mergeAll(
    functions,
    routeStandIn({}, { status: 0, verify: 0 })
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Public, {
          send: () => Effect.die("nothing public here"),
        }),
        sessionPending,
        paceLayer(1),
        proofsLayer()
      )
    ),
    Layer.provide(settings.of(defaults)),
    Layer.provideMerge(testLayer())
  );
  const result = await Effect.runPromise(
    Effect.result(call(listEnrolments, { account: "personal" })).pipe(
      Effect.provide(worker),
      Effect.scoped
    )
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.equal(result.failure.account, "personal");
});

await test("without the exit node, a signed-in call is refused before it reaches the session", async () => {
  const { run, sent } = standIn(() => ok([]), {
    settings: { egressRoute: "" },
  });
  const result = await run(call(listEnrolments, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ExitNodeRequired
  );
  assert.deepEqual(sent, []);
});

await test("a gateway's error on withdrawing is not ASVZ refusing: the outcome is not known", async () => {
  const { run } = standIn(() => ({ body: "bad gateway", status: 502 }));
  const result = await run(call(withdraw, { lesson_id: 800_001 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AsvzUnavailable,
    JSON.stringify(result)
  );
});

await test("with the exit-node route down, nothing is sent, public or signed in", async () => {
  const { run, sent } = standIn(() => ok([]), { route: { up: false } });
  const signedIn = await run(call(listEnrolments, {}));
  assert.ok(
    signedIn._tag === "Failure" && signedIn.failure instanceof ExitNodeDown,
    JSON.stringify(signedIn)
  );
  assert.equal(signedIn.failure.reason, "exit node offline");
  const lesson800 = await run(call(enrol, { lesson_id: 800_001 }));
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

await test("a route still starting, or one the tailscale worker does not know, is refused like one that is down", async () => {
  await Promise.all([
    refuses("starting: the route has not been read yet"),
    refuses("unknown_route: no route named home"),
  ]);
});

await test("a route that is down is refused though its answer still names a proxy", async () => {
  const { run } = standIn(() => ({ body: null, status: 404 }), {
    route: { up: false },
  });
  const result = await run(call(getEnrolment, { lesson_id: 800_001 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ExitNodeDown
  );
  assert.equal(result.failure.reason, "exit node offline");
});
