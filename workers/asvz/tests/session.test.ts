// The signed-in door through web-sessions: every call requires the worker's exit-node route, no
// site is registered, and web-sessions' answers and failures reach the caller saying whether
// anything was sent; a signed-in request that gets no answer counts as lost. web-sessions and the
// tailscale route are stand-ins served on the test layer.
import assert from "node:assert/strict";

import { Effect, Fiber, Layer } from "effect";
import type { Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { engineInfo, GateStandIn } from "person-approval/testing";
import { test } from "vitest";
import {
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
import { proofsLayer } from "../src/egress.ts";
import { functions } from "../src/functions.ts";
import { Public, Session, SESSION_TIMEOUT_MS } from "../src/http.ts";
import { paceLayer } from "../src/pace.ts";
import { egressRouteNamed } from "../src/route.ts";
import { sessionLive } from "../src/session.ts";
import { settings } from "../src/settings.ts";
import { siteFor, siteRegistered } from "../src/site.ts";
import {
  defaults,
  FACTS,
  fromAgent,
  fromNow,
  lesson,
  routeStandIn,
  SESSION,
  WITHDRAWAL,
} from "./support.ts";

const asvzSite = siteFor("home");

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
  /** The accounts web-sessions has for ASVZ; `personal` unless said. */
  readonly accounts?: readonly string[];
  /** web-sessions' answer to one JSON call, or its failure. */
  readonly answer?: (call: typeof json.input.Type) => Answered;
}

const ok = (body: Schema.Json) =>
  Effect.succeed({ account: "personal", body, status: 200 });

const worker = (stand: Stand) => {
  const gate = new GateStandIn();
  const calls: (typeof json.input.Type)[] = [];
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
        return { contract: 1, site: site.id };
      })
    )
  );
  const layer = Layer.mergeAll(
    functions,
    webSessions,
    routeStandIn({}, { status: 0, verify: 0 }),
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
        paceLayer(1),
        proofsLayer()
      ).pipe(Layer.provideMerge(egressRouteNamed("home")))
    ),
    Layer.provide(settings.of(defaults)),
    // The test's calls come as an agent's, through the harness, as person-approval requires.
    Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
  );
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof layer>>
  ) =>
    await Effect.runPromise(
      Effect.result(effect).pipe(Effect.provide(layer), Effect.scoped)
    );
  return { calls, gate, registered, run };
};

test("ASVZ's description requires the route for every account, carries its token only as a derived credential, and the door registers nothing", async () => {
  const { site } = asvzSite;
  assert.equal(site.id, "asvz");
  assert.equal(site.require_egress, "home");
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

test("each of the twelve signed-in calls requires the exit-node route", async () => {
  const { calls, gate, run } = worker({ answer: member });
  const account = "personal";
  gate.allow(enrol, FACTS, SESSION);
  gate.allow(withdraw, WITHDRAWAL, SESSION);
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
    call(leaveWaitlist, { account, registration_id: "a1b2c3" }),
    call(getProfile, { account }),
    call(updateProfile, { account, changes: { phone: "+00 11 111 11 11" } }),
  ];
  // One call after the other, as a person would make them.
  await run(Effect.all(made.map((one) => Effect.result(one))));
  // Each read requires the route; each write goes as the request the person approved, and the
  // site requires the route for every account.
  assert.ok(
    calls.every((sent) =>
      sent.method === "GET"
        ? sent.require_egress === "home"
        : sent.approved !== undefined || sent.require_egress === "home"
    )
  );
  assert.deepEqual(
    calls
      .filter((sent) => sent.path.endsWith("/Enrollment"))
      .map((sent) => [sent.method, sent.approved !== undefined]),
    [
      ["POST", true],
      ["DELETE", true],
    ]
  );
  const endpoints = asvzSite.site.endpoints.map(
    ({ method, path }) => `${method} ${path}`
  );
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

/** The worker with a session that never answers, on the test clock. */
const silent = async <A, E>(made: Effect.Effect<A, E, IIIWorker>) => {
  const gate = new GateStandIn();
  gate.allow(withdraw, WITHDRAWAL, SESSION);
  const layer = Layer.mergeAll(
    functions,
    routeStandIn({}, { status: 0, verify: 0 }),
    serve(gate.consume, engineInfo(true))
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Public, {
          send: () => Effect.succeed({ body: lesson(), status: 200 }),
        }),
        Layer.succeed(Session, {
          send: () => Effect.never,
          sendApproved: () => Effect.never,
        }),
        paceLayer(1),
        proofsLayer()
      ).pipe(Layer.provideMerge(egressRouteNamed("home")))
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

test("a signed-in request with no answer counts as lost after 45 seconds; a change says it may have happened", async () => {
  const read = await silent(call(listEnrolments, { account: "personal" }));
  assert.ok(
    read._tag === "Failure" && read.failure instanceof AsvzUnavailable,
    JSON.stringify(read)
  );
  assert.match(read.failure.reason, /no answer within 45 seconds$/u);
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
    one.calls
      .filter((sent) => sent.method === "DELETE")
      .map((sent) => sent.account),
    ["personal"]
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

/** The site's registration with the route `route` names, as web-sessions receives it. */
const registering = async (route: string) => {
  const registered: (typeof register.input.Type)[] = [];
  const stand = serve(
    implement(register, (site) =>
      Effect.sync(() => {
        registered.push(site);
        return { contract: 2, site: site.id };
      })
    )
  );
  await Effect.runPromise(
    Effect.gen(function* registeringSite() {
      if (route !== "") {
        yield* waitFor("the site registered", () => registered.length > 0);
      }
    }).pipe(
      Effect.provide(
        Layer.mergeAll(siteRegistered, stand).pipe(
          Layer.provide(egressRouteNamed(route)),
          Layer.provideMerge(testLayer())
        )
      ),
      Effect.scoped
    )
  );
  return registered;
};

test("the site is registered requiring the route the environment names, and not at all without one", async () => {
  const [site] = await registering("home");
  assert.equal(site?.id, "asvz");
  assert.equal(site?.require_egress, "home");
  // Written for a contract that takes require_egress: 2 or later.
  assert.ok((site?.contract ?? 0) >= 2, String(site?.contract));
  assert.deepEqual(await registering(""), []);
});
