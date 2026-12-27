// Member requests, service registration, approvals and failures through web-sessions.
import assert from "node:assert/strict";

import { Deferred, Effect, Fiber, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  call,
  CallFailed,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { engineInfo, GateStandIn } from "person-approval/testing";
import { test } from "vitest";
import {
  CONTRACT,
  json,
  listAccounts,
  NeedsPerson,
  NotAllowed,
  register,
  RouteUnavailable,
  SiteUnavailable,
  TooFast,
  UnknownSite,
} from "web-sessions/contracts";

import {
  AsvzUnavailable,
  enrol,
  EnrolmentUnknown,
  getEnrolment,
  getLivestream,
  getProfile,
  leaveWaitlist,
  listEnrolments,
  listMemberships,
  listRegistrations,
  listWaitlist,
  requestInsuranceConfirmation,
  SessionRefused,
  SignInRequired,
  updateProfile,
  withdraw,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { Public, Session, SESSION_TIMEOUT_MS } from "../src/http.ts";
import { paceLayer } from "../src/pace.ts";
import { sessionLive } from "../src/session.ts";
import { settings } from "../src/settings.ts";
import { asvzKit as asvzSite, siteRegistered } from "../src/site.ts";
import {
  defaults,
  FACTS,
  fromAgent,
  fromNow,
  lesson,
  SESSION,
  WITHDRAWAL,
} from "./support.ts";

type Answered = Effect.Effect<
  typeof json.output.Type,
  | NeedsPerson
  | NotAllowed
  | RouteUnavailable
  | SiteUnavailable
  | TooFast
  | UnknownSite
>;

interface Stand {
  readonly testClock?: boolean;
  /** The accounts web-sessions has for ASVZ; `personal` unless said. */
  readonly accounts?: readonly string[];
  /** web-sessions' answer to one JSON call, or its failure. */
  readonly answer?: (call: typeof json.input.Type) => Answered;
  /** The code a change web-sessions is asked for fails with in the engine, never run. */
  readonly changeFailsWith?: string;
  /** How many reads web-sessions never begins, since the engine does not say who asked. */
  readonly unbegunReads?: number;
}

const ok = (body: Schema.Json) =>
  Effect.succeed({ account: "personal", body, status: 200 });

const worker = (stand: Stand) => {
  const gate = new GateStandIn();
  const calls: (typeof json.input.Type)[] = [];
  let unbegun = stand.unbegunReads ?? 0;
  const registered: (typeof register.input.Type)[] = [];
  const webSessions = serve(
    implement(json, (input) => {
      calls.push(input);
      return stand.answer?.(input) ?? ok({ data: [] });
    }),
    implement(listAccounts, () =>
      Effect.succeed({
        accounts: (stand.accounts ?? ["personal"]).map((account) => ({
          account,
          site: "asvz",
          state: "connected" as const,
        })),
      })
    ),
    implement(register, (site) =>
      Effect.sync(() => {
        registered.push(site);
        return { contract: CONTRACT, site: site.id };
      })
    )
  );
  const layer = Layer.mergeAll(
    functions,
    webSessions,
    // approval-gate with receipts standing in, and the engine saying a gate runs.
    serve(gate.consume, engineInfo(true))
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Public, {
          // A lesson open for enrolment now.
          send: () =>
            Effect.succeed({
              body: lesson({
                enrollmentFrom: fromNow(-60_000),
                enrollmentUntil: fromNow(3_600_000),
              }),
              status: 200,
            }),
        }),
        sessionLive,
        paceLayer(1)
      )
    ),
    Layer.provide(settings.of(defaults)),
    // The test's calls come as an agent's, through the harness, as person-approval requires.
    Layer.provideMerge(
      testLayer({
        caller: { worker: "harness" },
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId !== json.id) {
            return proceed;
          }
          const isChange = Schema.is(
            Schema.Struct({ method: Schema.Literal("POST") })
          )(payload);
          const failing = (code: string) =>
            Effect.fail(
              new CallFailed({ code, functionId, message: "no answer" })
            );
          if (!isChange && unbegun > 0) {
            unbegun -= 1;
            return failing("caller_unanswered");
          }
          return isChange && stand.changeFailsWith !== undefined
            ? failing(stand.changeFailsWith)
            : proceed;
        },
      })
    ),
    Layer.provideMerge(
      stand.testClock === true ? TestClock.layer() : Layer.empty
    )
  );
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof layer>>
  ) =>
    await Effect.runPromise(
      Effect.result(effect).pipe(Effect.provide(layer), Effect.scoped)
    );
  return { calls, gate, registered, run };
};

test("ASVZ's description leaves routing to web-sessions, carries its token only as a derived credential, and the door registers nothing", async () => {
  const { site } = asvzSite;
  assert.equal(site.id, "asvz");
  assert.equal(site.require_egress, undefined);
  assert.deepEqual(
    site.apis?.[0]?.auth?.map((auth) =>
      "storage" in auth ? [auth.storage, auth.header] : []
    ),
    [["access_token", "authorization"]]
  );
  // No endpoint takes a header from the caller, and no page is one whose GET changes anything.
  assert.ok(site.endpoints.every((endpoint) => endpoint.headers === undefined));
  assert.deepEqual(site.pages, ["/tn", "/tn/lessons/*"]);
  const { registered, run } = worker({});
  await run(call(listEnrolments, { account: "personal" }));
  assert.deepEqual(registered, []);
});

/** web-sessions as it answers each of ASVZ's signed-in calls, enough for each function to go on. */
const member = (made: typeof json.input.Type): Answered => {
  if (made.path.endsWith("/MyEnrollment")) {
    return Effect.succeed({ account: "personal", body: null, status: 404 });
  }
  if (made.path.endsWith("/WaitList")) {
    return ok([
      {
        availablePositions: 2,
        eventEnd: "2027-01-20T21:00:00+01:00",
        eventId: 710_001,
        eventName: "Climbing Course",
        eventStart: "2027-01-06T19:00:00+01:00",
        id: "a1b2c3",
        sportName: "Climbing",
      },
    ]);
  }
  if (made.path.endsWith("/MemberPerson")) {
    return made.method === "PUT"
      ? ok({ data: made.body ?? null })
      : ok({ phone: "+00 00 000 00 00" });
  }
  return ok({ data: [] });
};

const glob = (pattern: string) =>
  new RegExp(`^${pattern.replaceAll("*", "[^/]+")}$`, "u");

const LEAVING = {
  account: "personal",
  registration_id: "a1b2c3",
  starts: "2027-01-06T19:00:00+01:00",
  title: "Climbing Course",
};
const CHANGE = {
  account: "personal",
  changes: [
    { field: "phone", now: "+00 00 000 00 00", to: "+00 11 111 11 11" },
  ],
};

test("the twelve signed-in calls leave routing to web-sessions", async () => {
  const { calls, gate, run } = worker({ answer: member });
  const account = "personal";
  gate.allow(enrol, FACTS, SESSION);
  gate.allow(withdraw, WITHDRAWAL, SESSION);
  gate.allow(leaveWaitlist, LEAVING, SESSION);
  gate.allow(updateProfile, CHANGE, SESSION);
  const made: Effect.Effect<unknown, unknown, IIIWorker>[] = [
    call(listEnrolments, { account }),
    call(getEnrolment, { account, lesson_id: 800_001 }),
    call(enrol, FACTS, fromAgent),
    call(withdraw, WITHDRAWAL, fromAgent),
    call(getLivestream, { account, lesson_id: 800_001 }),
    call(listMemberships, { account }),
    call(requestInsuranceConfirmation, { account, membership_id: "m-1" }),
    call(listRegistrations, { account }),
    call(listWaitlist, { account }),
    call(leaveWaitlist, LEAVING, fromAgent),
    call(getProfile, { account }),
    call(updateProfile, CHANGE, fromAgent),
  ];
  // One call after the other, as a person would make them.
  await run(Effect.all(made.map((one) => Effect.result(one))));
  assert.ok(
    calls.every(
      (sent) => sent.require_egress === undefined && sent.guest !== true
    )
  );
  assert.deepEqual(
    calls
      .filter(
        (sent) => sent.method !== "GET" && !sent.path.endsWith("/Request")
      )
      .map((sent) => [sent.method, sent.path, sent.approved !== undefined]),
    [
      ["POST", "/tn-api/api/Lessons/800001/Enrollment", true],
      ["DELETE", "/tn-api/api/Lessons/800001/Enrollment", true],
      ["PUT", "/tn-api/api/Registrations/a1b2c3/Deleted", true],
      ["PUT", "/tn-api/api/MemberPerson", true],
    ]
  );
  const endpoints = asvzSite.site.endpoints
    .filter(
      ({ path }) =>
        path !== "/asvz_api/event_search" && path !== "/tn-api/api/Lessons/*"
    )
    .map(({ method, path }) => `${method} ${path}`);
  const reached = new Set(
    calls.map(
      (sent) =>
        endpoints.find((endpoint) => {
          const [method, path = ""] = endpoint.split(" ");
          return method === sent.method && glob(path).test(sent.path);
        }) ?? `${sent.method} ${sent.path} (not described)`
    )
  );
  assert.deepEqual([...reached].toSorted(), endpoints.toSorted());
  assert.equal(endpoints.length, 12);
});

test("unregistered, web-sessions knows no ASVZ: a signed-in call says so, and nothing was sent", async () => {
  const { run } = worker({
    answer: () => Effect.fail(new UnknownSite({ site: "asvz" })),
  });
  const result = await run(call(listEnrolments, { account: "personal" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SessionRefused,
    JSON.stringify(result)
  );
  assert.match(result.failure.reason, /not registered with web-sessions/u);
});

test("a signed-in read goes to web-sessions as the account, on the API's path", async () => {
  const { calls, run } = worker({});
  const result = await run(
    call(listEnrolments, { account: "personal", when: "coming" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.account, "personal");
  assert.equal(calls[0]?.method, "GET");
  assert.equal(calls[0]?.path, "/tn-api/api/Enrollments");
});

test("web-sessions' failures say whether anything reached ASVZ", async () => {
  const cases = [
    [
      new NeedsPerson({
        account: "personal",
        fix: "Sign in to ASVZ on Connect's page.",
        site: "asvz",
        why: "signed_out",
      }),
      SignInRequired,
    ],
    [new TooFast({ retry_after_ms: 1500, site: "asvz" }), AsvzUnavailable],
    [
      new RouteUnavailable({
        reason: "no proxy per tab",
        route: "home",
        site: "asvz",
      }),
      SessionRefused,
    ],
    [
      new SiteUnavailable({ reason: "not JSON", site: "asvz" }),
      AsvzUnavailable,
    ],
    [new NotAllowed({ reason: "not its owner", site: "asvz" }), SessionRefused],
    [new UnknownSite({ site: "asvz" }), SessionRefused],
  ] as const;
  const answered = await Promise.all(
    cases.map(async ([failure, expected]) => ({
      expected,
      failure,
      result: await worker({ answer: () => Effect.fail(failure) }).run(
        call(listEnrolments, { account: "personal" })
      ),
    }))
  );
  for (const { expected, failure, result } of answered) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof expected,
      `${failure._tag}: ${JSON.stringify(result)}`
    );
    if (result.failure instanceof SignInRequired) {
      assert.equal(result.failure.reason, "Sign in to ASVZ on Connect's page.");
    }
  }
});

test("an enrolment turned away for its pace may have been ASVZ's 429: it is read back, never reported refused", async () => {
  // Not enrolled before or after: ASVZ answers 404, as its app reads it.
  const { calls, gate, run } = worker({
    answer: (made) =>
      made.method === "POST"
        ? Effect.fail(new TooFast({ retry_after_ms: 1500, site: "asvz" }))
        : Effect.succeed({ account: "personal", body: null, status: 404 }),
  });
  gate.allow(enrol, FACTS, SESSION);
  const result = await run(call(enrol, FACTS, fromAgent));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof EnrolmentUnknown,
    JSON.stringify(result)
  );
  assert.deepEqual(
    calls.map(({ method, path }) => `${method} ${path}`),
    [
      "GET /tn-api/api/Lessons/800001/MyEnrollment",
      "POST /tn-api/api/Lessons/800001/Enrollment",
      "GET /tn-api/api/Lessons/800001/MyEnrollment",
    ]
  );
});

test("an enrolment web-sessions refused before sending says nothing was sent, and is not read back", async () => {
  const { calls, gate, run } = worker({
    answer: (made) =>
      made.method === "POST"
        ? Effect.fail(new NotAllowed({ reason: "not its owner", site: "asvz" }))
        : Effect.succeed({ account: "personal", body: null, status: 404 }),
  });
  gate.allow(enrol, FACTS, SESSION);
  const result = await run(call(enrol, FACTS, fromAgent));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SessionRefused,
    JSON.stringify(result)
  );
  assert.equal(calls.length, 2);
});

test.each([
  ["caller_unanswered", SessionRefused],
  ["TIMEOUT", EnrolmentUnknown],
] as const)(
  "an enrolment that ends in the engine with %s says whether it may have happened",
  async (changeFailsWith, expected) => {
    const { gate, run } = worker({
      answer: () =>
        Effect.succeed({ account: "personal", body: null, status: 404 }),
      changeFailsWith,
    });
    gate.allow(enrol, FACTS, SESSION);
    const result = await run(call(enrol, FACTS, fromAgent));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof expected,
      JSON.stringify(result)
    );
  }
);

/** An enrolment web-sessions never begins, after so many reads it never began either. */
const enrolling = async (unbegunReads: number) => {
  const { calls, gate, run } = worker({
    answer: () =>
      Effect.succeed({ account: "personal", body: null, status: 404 }),
    changeFailsWith: "caller_unanswered",
    unbegunReads,
  });
  gate.allow(enrol, FACTS, SESSION);
  const result = await run(call(enrol, FACTS, fromAgent));
  assert.ok(result._tag === "Failure");
  return { looks: calls.length, message: result.failure.message };
};

test("the look before an enrolment goes again when web-sessions never began it, under the same approval", async () => {
  const begun = await enrolling(0);
  assert.match(begun.message, /nothing was sent/u);
  assert.deepEqual(await enrolling(2), begun);
});

test("a profile read can finish after a slow renewal and the account's turns", async () => {
  const answer = Deferred.makeUnsafe<true>();
  const { calls, run } = worker({
    answer: (sent) => Deferred.await(answer).pipe(Effect.andThen(member(sent))),
    testClock: true,
  });
  const result = await run(
    Effect.gen(function* waitForMember() {
      const read = yield* Effect.forkChild(
        Effect.result(call(getProfile, { account: "personal" }))
      );
      yield* waitFor(
        "the member request",
        TestClock.adjust(10).pipe(Effect.map(() => calls.length === 1))
      );
      // The first turn is busy. The site then takes almost the full return window.
      yield* TestClock.adjust("30 seconds");
      yield* TestClock.adjust(29_750);
      yield* TestClock.adjust("30 seconds");
      yield* TestClock.adjust("28 seconds");
      yield* Deferred.succeed(answer, true);
      yield* waitFor(
        "the profile answer",
        TestClock.adjust(10).pipe(
          Effect.map(() => read.pollUnsafe() !== undefined)
        )
      );
      return yield* Fiber.join(read);
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(result.success._tag === "Success", JSON.stringify(result.success));
  assert.deepEqual(result.success.success.profile, {
    phone: "+00 00 000 00 00",
  });
  assert.equal(calls.length, 1);
});

/** The worker with a session that never answers, on the test clock. */
const silent = async <A, E>(made: Effect.Effect<A, E, IIIWorker>) => {
  const gate = new GateStandIn();
  gate.allow(withdraw, WITHDRAWAL, SESSION);
  const layer = Layer.mergeAll(
    functions,
    serve(gate.consume, engineInfo(true))
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Public, {
          send: () => Effect.succeed({ body: lesson(), status: 200 }),
        }),
        Layer.succeed(Session, {
          send: (_account, request) =>
            request.path === "/MemberPerson"
              ? Effect.succeed({ body: {}, status: 200 })
              : Effect.never,
          sendApproved: () => Effect.never,
        }),
        paceLayer(1)
      )
    ),
    Layer.provide(settings.of(defaults)),
    Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
  );
  return await Effect.runPromise(
    Effect.gen(function* waiting() {
      const fiber = yield* Effect.forkChild(Effect.result(made));
      for (let waited = 0; waited <= SESSION_TIMEOUT_MS; waited += 1000) {
        yield* TestClock.adjust("1 second");
        yield* Effect.yieldNow;
      }
      return yield* Fiber.join(fiber);
    }).pipe(
      Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer()))),
      Effect.scoped
    )
  );
};

test("a signed-in request with no answer counts as lost after 118 seconds; a change says it may have happened", async () => {
  const read = await silent(call(listEnrolments, { account: "personal" }));
  assert.ok(
    read._tag === "Failure" && read.failure instanceof AsvzUnavailable,
    JSON.stringify(read)
  );
  assert.match(read.failure.reason, /no answer within 118 seconds$/u);
  const change = await silent(call(withdraw, WITHDRAWAL, fromAgent));
  assert.ok(
    change._tag === "Failure" && change.failure instanceof AsvzUnavailable,
    JSON.stringify(change)
  );
  assert.match(change.failure.reason, /may still have reached ASVZ/u);
});

test("a write with no account named goes as web-sessions' only ASVZ account, and is refused with none or several", async () => {
  const { account: _named, ...unnamed } = WITHDRAWAL;
  const outcome = async (accounts: readonly string[]) => {
    const stand = worker({ accounts, answer: member });
    stand.gate.allow(withdraw, unnamed, SESSION);
    const result = await stand.run(call(withdraw, unnamed, fromAgent));
    return { calls: stand.calls, result };
  };
  const [one, none, several] = await Promise.all([
    outcome(["personal"]),
    outcome([]),
    outcome(["personal", "other"]),
  ]);
  assert.ok(one.result._tag === "Success", JSON.stringify(one.result));
  assert.deepEqual(
    one.calls.map((sent) => [sent.method, sent.path, sent.account]),
    [
      ["GET", "/tn-api/api/MemberPerson", "personal"],
      ["DELETE", "/tn-api/api/Lessons/800001/Enrollment", "personal"],
    ]
  );
  assert.ok(
    none.result._tag === "Failure" &&
      none.result.failure instanceof SignInRequired,
    JSON.stringify(none.result)
  );
  assert.ok(
    several.result._tag === "Failure" &&
      several.result.failure instanceof SessionRefused,
    JSON.stringify(several.result)
  );
  assert.match(
    several.result.failure.reason,
    /name the account: personal, other/u
  );
  assert.equal(
    [...none.calls, ...several.calls].filter((sent) => sent.method === "DELETE")
      .length,
    0
  );
});

test("the worker registers the site on a fresh engine with no route", async () => {
  const registered: (typeof register.input.Type)[] = [];
  const stand = serve(
    implement(register, (site) =>
      Effect.sync(() => {
        registered.push(site);
        return { contract: CONTRACT, site: site.id };
      })
    )
  );
  await Effect.runPromise(
    Effect.gen(function* registeringSite() {
      yield* waitFor("the site registered", () => registered.length > 0);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(siteRegistered, stand).pipe(
          Layer.provideMerge(testLayer())
        )
      ),
      Effect.scoped
    )
  );
  const [site] = registered;
  assert.equal(site?.id, "asvz");
  assert.equal(site?.require_egress, undefined);
  assert.equal(site?.contract, 4);
  assert.deepEqual(
    site?.apis?.find((api) => api.origin === "https://api.id.asvz.ch"),
    {
      cookie_path: "/api/sso/status",
      login_field: "hasSession",
      origin: "https://api.id.asvz.ch",
    }
  );
  assert.deepEqual(site?.signed_in, {
    endpoint: "/tn-api/api/MemberPerson",
    renew_before_end_minutes: 120,
    signed_out: "app-login-provider-selector app-switch-edu-button button",
  });
  // A check ends at the first of these pages that does not load: the one a renewal needs is first.
  assert.deepEqual(
    site?.apis?.flatMap(({ cookie_path: path, origin }) =>
      path === undefined ? [] : [origin + path]
    ),
    ["https://api.id.asvz.ch/api/sso/status", "https://idp.asvz.ch/robots.txt"]
  );
  // The tries of an account ASVZ calls signed out: asked for by this alone, with no newer contract.
  assert.equal(site?.signed_out_may_pass, true);
  // From the first sign-in started until every account is forgotten, web-sessions refuses another
  // list of hosts: a change here costs every member a new sign-in, so it is made on purpose or not
  // at all. Registration compares the set of hosts.
  assert.deepEqual(
    [
      ...new Set([
        ...(site?.origins ?? []),
        ...(site?.apis ?? []).map((api) => api.origin),
      ]),
    ].toSorted(),
    [
      "https://api.id.asvz.ch",
      "https://id.asvz.ch",
      "https://idp.asvz.ch",
      "https://schalter.asvz.ch",
      "https://www.asvz.ch",
    ]
  );
  // Only the member app may receive restored storage. The provider has a cookie page.
  assert.deepEqual(site?.origins, ["https://schalter.asvz.ch"]);
  assert.deepEqual(
    site?.apis?.find((api) => api.origin === "https://idp.asvz.ch"),
    {
      cookie_path: "/robots.txt",
      origin: "https://idp.asvz.ch",
    }
  );
});

test("an offline exit asks the member to turn the same device back on", async () => {
  const { run } = worker({
    answer: () =>
      Effect.fail(
        new RouteUnavailable({
          egress: "home",
          reason: "offline",
          route: "home",
          site: "asvz",
          state: "exit_offline",
        })
      ),
  });
  const result = await run(call(getProfile, { account: "personal" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SessionRefused
  );
  assert.equal(
    result.failure.reason,
    "Route “home” is unavailable: its exit node is offline. Turn that device on and try again."
  );
});

test("an approved withdrawal waits for a slow member read and sends the DELETE once", async () => {
  const ready = Deferred.makeUnsafe<true>();
  const { calls, gate, run } = worker({
    answer: (sent) =>
      sent.method === "GET"
        ? Deferred.await(ready).pipe(Effect.andThen(member(sent)))
        : ok({}),
    testClock: true,
  });
  gate.allow(withdraw, WITHDRAWAL, SESSION);
  const result = await run(
    Effect.gen(function* waitForRead() {
      const task = yield* Effect.forkChild(
        Effect.result(call(withdraw, WITHDRAWAL, fromAgent))
      );
      yield* waitFor(
        "the first member call",
        TestClock.adjust(10).pipe(Effect.map(() => calls.length > 0))
      );
      yield* TestClock.adjust("65 seconds");
      const before = calls.map((c) => c.method);
      yield* Deferred.succeed(ready, true);
      yield* waitFor(
        "the withdrawal",
        TestClock.adjust(10).pipe(
          Effect.map(() => task.pollUnsafe() !== undefined)
        )
      );
      return { before, outcome: yield* Fiber.join(task) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, ["GET"]);
  assert.ok(
    result.success.outcome._tag === "Success",
    JSON.stringify(result.success.outcome)
  );
  assert.deepEqual(
    calls.map((c) => [c.account, c.method, c.approved !== undefined]),
    [
      ["personal", "GET", false],
      ["personal", "DELETE", true],
    ]
  );
});
