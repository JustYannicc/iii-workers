// An answer that holds key material (an Audible download's voucher) goes through
// connect::request-secret, which no observer sees, and never through connect::request: a
// description names those paths in api.secret_answers, connect holds each request to its door on
// the path it sends, before any token is read, and the kit picks the door by the template.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Schema } from "effect";
import {
  call,
  CurrentInvocation,
  defineFunction,
  implement,
  serve,
} from "iii-effect";
import { IIIWorker } from "iii-effect/client";
import { onTestFinished, test } from "vitest";

import { accountDeviceLive } from "../src/account-device.ts";
import { request, requestSecret } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { requestLive, requestSecretLive } from "../src/functions.ts";
import { defineService } from "../src/kit.ts";
import {
  asksSecret,
  isSecretPath,
  PAYLOADS_ON,
} from "../src/secret-answers.ts";
import { removeServiceLive } from "../src/service-owners.ts";
import { registerServiceLive, whyNot } from "../src/services.ts";
import { withConnect } from "../src/testing.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

const LICENCE = "/api/1.0/content/*/licenserequest";

/** The stand-in service, whose licence answers hold key material. */
const books: OAuthService = {
  ...provider.service,
  api: { ...provider.service.api, secret_answers: [LICENCE] },
  id: "books",
  name: "Books",
};

/**
 * The trace payload switch for one test, as a worker's `iii-effect/private` sets it ("1") or a
 * worker without it leaves it; put back when the test ends.
 */
const payloads = (value: "1" | undefined) => {
  const { env } = process;
  const before = env.III_DISABLE_TRACE_PAYLOADS;
  if (value === undefined) {
    delete env.III_DISABLE_TRACE_PAYLOADS;
  } else {
    env.III_DISABLE_TRACE_PAYLOADS = value;
  }
  onTestFinished(() => {
    if (before === undefined) {
      delete env.III_DISABLE_TRACE_PAYLOADS;
    } else {
      env.III_DISABLE_TRACE_PAYLOADS = before;
    }
  });
};

/** The worker that registers books, which alone may call connect::request-secret for it. */
const OWNER = "books-worker";

/** Runs `effect` as if `worker` called it. */
const as =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "test",
      invocationId: "test",
      within: undefined,
    });

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const found = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(found?._tag === "Fail", String(exit));
  return found.error;
};

test("a description whose secret_answers name no endpoints, or not plainly, is not registered", async () => {
  const refused = /^api\.secret_answers takes paths under base_url/u;
  for (const entry of [
    "api/1.0/content",
    "/api/1.0/../content",
    "/api//content",
    "/api/1.0/content/%2A/licenserequest",
    "/",
    "/*",
    "/*/*/",
    // Entries that read back as another path would match nothing, and leave the door open.
    "/api/./1.0/content/*/licenserequest",
    "/api/1.0/content/*/licenserequest?",
    "/api/1.0/content/*/licenserequest#",
    "/api/1.0/content\\*",
    "/api/1.0/content;v/*/licenserequest",
    `/api/${"x".repeat(300)}`,
  ]) {
    assert.match(
      whyNot({ ...books, api: { ...books.api, secret_answers: [entry] } })
        ?.text ?? "",
      refused,
      entry
    );
  }
  assert.equal(whyNot(books), undefined);
  // A few entries only: each request's check reads every one.
  assert.match(
    whyNot({
      ...books,
      api: {
        ...books.api,
        secret_answers: Array.from({ length: 33 }, (_, at) => `/api/k${at}`),
      },
    })?.text ?? "",
    refused
  );
  // The function a service worker calls refuses it, in connect's words.
  const made = makeWorld();
  const exit = await Effect.runPromiseExit(
    registerServiceLive
      .handler({ ...books, api: { ...books.api, secret_answers: ["/a/../b"] } })
      .pipe(
        Effect.provideService(CurrentInvocation, {
          caller: {
            function: undefined,
            invocation: undefined,
            worker: "books-worker",
          },
          functionId: "connect::services::register",
          invocationId: "test",
          within: undefined,
        }),
        Effect.provide(made.layer)
      )
  );
  assert.equal(failure(exit)._tag, "ServiceRejected");
  assert.match(failure(exit).message, /api\.secret_answers takes paths/u);
});

/** books with these secret_answers. */
const naming = (entries: readonly string[]): OAuthService => ({
  ...books,
  api: { ...books.api, secret_answers: [...entries] },
});

test("registered again, a description may add or widen secret_answers, never drop or narrow one", async () => {
  const made = makeWorld();
  const register = (entries: readonly string[]) =>
    registerServiceLive.handler(naming(entries)).pipe(as(OWNER), Effect.exit);
  const again = async (entries: readonly string[]) =>
    await Effect.runPromise(register(entries).pipe(Effect.provide(made.layer)));
  const first = await again([LICENCE, "/api/keys"]);
  assert.ok(Exit.isSuccess(first), String(first));
  const refusedFor = [
    // One dropped.
    [LICENCE],
    // One narrowed: a book where any book was.
    ["/api/1.0/content/B0BOOK0001/licenserequest", "/api/keys"],
    // A longer path is narrower too.
    [LICENCE, "/api/keys/own"],
    [],
  ];
  // One after another, each against the description first taken.
  const refusals = await Effect.runPromise(
    // Effect.all runs them in order unless told otherwise.
    Effect.all(refusedFor.map((entries) => register(entries))).pipe(
      Effect.provide(made.layer)
    )
  );
  for (const [at, exit] of refusals.entries()) {
    const refused = failure(exit);
    assert.equal(refused._tag, "ServiceRejected", refusedFor[at]?.join(" "));
    assert.match(refused.message, /no longer names/u);
    // Said without the paths.
    assert.doesNotMatch(refused.message, /licenserequest|keys|content/u);
  }
  // Adding one is fine, and so is a broader entry standing for one it replaces.
  const added = await again([LICENCE, "/api/keys", "/api/vouchers"]);
  assert.ok(Exit.isSuccess(added), String(added));
  const widened = await again(["/api/1.0/content", "/api/*", "/api/vouchers"]);
  assert.ok(Exit.isSuccess(widened), String(widened));
  // What is stored is what was last taken: the old entries are covered by it.
  const narrowedAfter = await again(["/api/1.0/content"]);
  assert.equal(failure(narrowedAfter)._tag, "ServiceRejected");
  // Dropping them on purpose is removing the service and registering it again.
  const removed = await Effect.runPromiseExit(
    removeServiceLive
      .handler({ service: books.id })
      .pipe(as(OWNER), Effect.provide(made.layer))
  );
  assert.ok(Exit.isSuccess(removed), String(removed));
  const fresh = await again([]);
  assert.ok(Exit.isSuccess(fresh), String(fresh));
});

/**
 * Connect's two doors on a world where books, registered by its worker, has its account main
 * signed in; calls come from `caller`, the owner unless given.
 */
const doors = async (described: OAuthService = books, caller = OWNER) => {
  const made = makeWorld({ caller: { worker: caller } });
  const live = serve(requestLive, requestSecretLive).pipe(
    Layer.provideMerge(made.layer)
  );
  const ready = await Effect.runPromiseExit(
    Effect.gen(function* signIn() {
      yield* registerServiceLive.handler(described).pipe(as(OWNER));
      yield* connect(provider, "main", described);
    }).pipe(Effect.provide(live))
  );
  assert.ok(Exit.isSuccess(ready), String(ready));
  /** Run a call, and say whether it read a token or reached the service. */
  const asked = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof live>>
  ) => {
    const calls = provider.apiCalls.length;
    const { reads } = made;
    const exit = await Effect.runPromiseExit(effect.pipe(Effect.provide(live)));
    return {
      exit,
      reachedService: provider.apiCalls.length > calls,
      readToken: made.reads > reads,
    };
  };
  return { asked, live };
};

const licence = (asin: string) => ({
  method: "POST" as const,
  params: { asin },
  path: "/api/1.0/content/{asin}/licenserequest",
  service: "books",
});

test("connect::request refuses a path secret_answers names, and request-secret one it does not, before a token is read", async () => {
  const { asked } = await doors();
  const secretPath = await asked(call(request, licence("B0BOOK0001")));
  const plainPath = await asked(
    call(requestSecret, {
      method: "GET",
      path: "/api/1.0/library",
      service: "books",
    })
  );
  for (const [at, one] of [secretPath, plainPath].entries()) {
    const refused = failure(one.exit);
    assert.equal(refused._tag, "RequestRefused", String(at));
    assert.equal(one.readToken, false, "no token was read");
    assert.equal(one.reachedService, false, "the service saw no request");
    // Said in connect's words, never the path.
    assert.doesNotMatch(refused.message, /licenserequest|library|B0BOOK/u);
  }
  assert.match(failure(secretPath.exit).message, /connect::request-secret/u);
  assert.match(
    failure(plainPath.exit).message,
    /send it with connect::request$/u
  );
  // Each door sends what is its own.
  const secret = await asked(call(requestSecret, licence("B0BOOK0001")));
  assert.ok(Exit.isSuccess(secret.exit), String(secret.exit));
  assert.equal(secret.exit.value.status, 200);
  assert.ok(secret.reachedService);
  assert.ok(secret.readToken, "a request that goes out reads its token");
  const plain = await asked(
    call(request, { method: "GET", path: "/api/1.0/library", service: "books" })
  );
  assert.ok(Exit.isSuccess(plain.exit), String(plain.exit));
  assert.ok(plain.reachedService);
});

test("connect::request-secret answers only the worker that registered the service, before a token is read", async () => {
  const stranger = await doors(books, "another-worker");
  const refused = await stranger.asked(
    call(requestSecret, licence("B0BOOK0001"))
  );
  assert.equal(failure(refused.exit)._tag, "NotOwner");
  assert.equal(refused.readToken, false, "no token was read");
  assert.equal(refused.reachedService, false, "the service saw no request");
  // connect::request is no owner's: anyone may still send the ordinary paths.
  const plain = await stranger.asked(
    call(request, { method: "GET", path: "/api/1.0/library", service: "books" })
  );
  assert.ok(Exit.isSuccess(plain.exit), String(plain.exit));
  const own = await doors();
  const answered = await own.asked(call(requestSecret, licence("B0BOOK0001")));
  assert.ok(Exit.isSuccess(answered.exit), String(answered.exit));
  assert.ok(answered.reachedService);
});

test("a path a service may read as a secret answer is refused by connect::request, however it is spelled", async () => {
  const { asked } = await doors();
  const spellings = [
    // A {name} value with a slash goes out as one segment, %2F, which a server may decode.
    {
      method: "POST" as const,
      params: { asin: "B0BOOK0001/licenserequest" },
      path: "/api/1.0/content/{asin}",
      service: "books",
    },
    { path: "/api/1.0/content/B0BOOK0001%2Flicenserequest" },
    { path: "/api/1.0/content/B0BOOK0001%252Flicenserequest" },
    { path: "/api/1.0/content/B0BOOK0001%5Clicenserequest" },
    { path: "/api/1.0/CONTENT/B0BOOK0001/LicenseRequest;v=1" },
    { path: "/api/1.0/content/B0BOOK0001/x/../licenserequest" },
    { path: "/api/1.0/content/B0BOOK0001/%2e/licenserequest?x=1" },
    { path: "/api/1.0/content/B0BOOK0001/licenserequest/more" },
  ];
  const all = await asked(
    Effect.all(
      spellings.map((spelling) =>
        Effect.exit(
          call(request, { method: "POST", service: "books", ...spelling })
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(all.exit), String(all.exit));
  for (const [at, one] of all.exit.value.entries()) {
    assert.equal(failure(one)._tag, "RequestRefused", spellings[at]?.path);
  }
  assert.equal(all.reachedService, false, "the service saw none of them");
  assert.equal(all.readToken, false, "no token was read");
  // The other way round: a {name} value with a slash inside the licence's template still names
  // the licence, so request-secret sends it.
  const inside = await asked(call(requestSecret, licence("B0/BOOK")));
  assert.ok(Exit.isSuccess(inside.exit), String(inside.exit));
});

test("the matcher reads a path as a service might, and a template by its segments", () => {
  const entries = ["/1.0/content/*/licenserequest"];
  assert.ok(isSecretPath(entries, "/1.0/content/B0/licenserequest"));
  assert.ok(isSecretPath(entries, "/1.0/content/B0%2Fx/licenserequest"));
  assert.ok(isSecretPath(entries, "/1.0/content/B0%2Flicenserequest"));
  assert.equal(isSecretPath(entries, "/1.0/content/B0/metadata"), false);
  // A server may ignore a file extension on the last segment.
  assert.ok(isSecretPath(entries, "/1.0/content/B0/licenserequest.json"));
  assert.equal(isSecretPath(entries, "/1.0/content"), false);
  assert.equal(
    isSecretPath(undefined, "/1.0/content/B0/licenserequest"),
    false
  );
  const service = { ...books, api: { ...books.api, secret_answers: entries } };
  assert.ok(asksSecret(service, "/1.0/content/{asin}/licenserequest", true));
  assert.ok(asksSecret(service, "/1.0/content/B0/licenserequest", false));
  // A placeholder is one segment: it never stands for a literal one.
  assert.equal(asksSecret(service, "/1.0/content/{asin}", true), false);
  assert.equal(
    asksSecret(service, "/1.0/{what}/B0/licenserequest", true),
    false
  );
});

const audible = defineService({
  api: {
    base_url: "https://api.audible.example.com",
    secret_answers: ["/1.0/content/*/licenserequest"],
  },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "audiobooks",
  name: "Audiobooks",
});

const fetchLicence = defineFunction({
  description: "Asks for one book's licence.",
  error: audible.Failure,
  id: "audiobooks::licence::get",
  input: Schema.Struct({ asin: Schema.String, template: Schema.String }),
  output: Schema.Unknown,
});

const licences = serve(
  implement(fetchLicence, ({ asin, template }) =>
    audible.send({ method: "POST", params: { asin }, path: template })
  )
);

test("the kit sends a path the description names through request-secret, and the stand-in marks it", async () => {
  payloads("1");
  const { run, sent } = withConnect(
    licences,
    (asked) => ({ body: { secret: asked.secret === true }, status: 200 }),
    { service: audible.service }
  );
  const answer = await run(
    call(fetchLicence, {
      asin: "B0BOOK0001",
      template: "/1.0/content/{asin}/licenserequest",
    })
  );
  assert.ok(answer._tag === "Success", String(answer));
  assert.deepEqual(answer.success, { secret: true });
  assert.deepEqual(
    sent.map((each) => [each.path, each.secret]),
    [["/1.0/content/B0BOOK0001/licenserequest", true]]
  );
});

test("the stand-in's request-secret answers only the worker that registered the service", async () => {
  payloads("1");
  const { run, sent } = withConnect(
    licences,
    { body: {}, status: 200 },
    { caller: { worker: "another-worker" }, service: audible.service }
  );
  const refused = await run(
    call(requestSecret, {
      method: "POST",
      params: { asin: "B0BOOK0001" },
      path: "/1.0/content/{asin}/licenserequest",
      service: audible.id,
    }).pipe(Effect.exit)
  );
  assert.ok(refused._tag === "Success");
  assert.equal(failure(refused.success)._tag, "NotOwner");
  assert.deepEqual(sent, [], "nothing was sent");
  // The worker's own function, through the kit, is the owner's call.
  const own = await run(
    call(fetchLicence, {
      asin: "B0BOOK0001",
      template: "/1.0/content/{asin}/licenserequest",
    })
  );
  assert.ok(own._tag === "Success", String(own));
  assert.equal(sent.length, 1);
});

/**
 * What a call failed with, said whole: the function under test died, which its caller gets as the
 * engine reports a defect, a CallFailed with its message.
 */
const died = (exit: Exit.Exit<unknown, unknown>) => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  assert.match(String(exit), /CallFailed/u);
  return String(exit);
};

test("a worker with payloads on is refused key material before anything is sent, by the kit and the stand-in", async () => {
  payloads(undefined);
  const { run, sent } = withConnect(
    licences,
    { body: {}, status: 200 },
    { service: audible.service }
  );
  // Through the kit, from the worker's own function.
  const kit = await run(
    call(fetchLicence, {
      asin: "B0BOOK0001",
      template: "/1.0/content/{asin}/licenserequest",
    }).pipe(Effect.exit)
  );
  assert.ok(kit._tag === "Success");
  assert.match(died(kit.success), /payloads in traces/u);
  // Straight to the stand-in, as a worker asking without the kit would.
  const direct = await run(
    call(requestSecret, {
      method: "POST",
      params: { asin: "B0BOOK0001" },
      path: "/1.0/content/{asin}/licenserequest",
      service: audible.id,
    }).pipe(Effect.exit)
  );
  assert.ok(direct._tag === "Success");
  assert.match(died(direct.success), /payloads in traces/u);
  assert.deepEqual(sent, [], "nothing was sent");
  assert.ok(PAYLOADS_ON.includes("iii-effect/private"));
  // An ordinary path still goes, payloads on or off.
  const plain = await run(
    call(fetchLicence, { asin: "B0BOOK0001", template: "/1.0/library/{asin}" })
  );
  assert.ok(plain._tag === "Success", String(plain));
});

test("a template that is no secret answer, filled into one, is refused, not sent through the door observers see", async () => {
  const { run, sent } = withConnect(
    licences,
    { body: {}, status: 200 },
    { service: audible.service }
  );
  const answer = await run(
    call(fetchLicence, {
      asin: "B0BOOK0001/licenserequest",
      template: "/1.0/content/{asin}",
    }).pipe(Effect.exit)
  );
  assert.ok(answer._tag === "Success" && answer.success._tag === "Failure");
  // Asked of connect::request, which refused it: nothing was answered.
  assert.deepEqual(
    sent.map((each) => [each.path, each.secret]),
    [["/1.0/content/B0BOOK0001%2Flicenserequest", undefined]]
  );
});

test("the kit's template reaches connect's own request-secret, which sends it", async () => {
  payloads("1");
  const made = makeWorld();
  const service = defineService(books);
  const asking = defineFunction({
    description: "Asks for one book's licence.",
    error: service.Failure,
    id: "books::licence::get",
    input: Schema.Struct({ asin: Schema.String }),
    output: Schema.Unknown,
  });
  const live = serve(
    requestLive,
    requestSecretLive,
    implement(asking, ({ asin }) =>
      service.send({
        method: "POST",
        params: { asin },
        path: "/api/1.0/content/{asin}/licenserequest",
      })
    )
  ).pipe(Layer.provideMerge(made.layer));
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* licenced() {
      // The kit calls from inside books::licence::get, on the world's own worker: it owns books.
      yield* registerServiceLive.handler(books).pipe(as("connect"));
      yield* connect(provider, "main", books);
      return yield* call(asking, { asin: "B0BOOK0002" });
    }).pipe(Effect.provide(live))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    body: null,
    method: "POST",
    path: "/api/1.0/content/B0BOOK0002/licenserequest",
    query: {},
  });
});

test("request-secret and the device's facts register unobservable; request does not", async () => {
  const registered = new Map<string, unknown>();
  const recording = Layer.effect(
    IIIWorker,
    Effect.gen(function* record() {
      const worker = yield* IIIWorker;
      return IIIWorker.of({
        ...worker,
        register: (id, handler, registration) => {
          registered.set(id, registration);
          return worker.register(id, handler, registration);
        },
      });
    })
  );
  const made = makeWorld();
  const built = await Effect.runPromiseExit(
    Effect.scoped(
      Layer.build(
        serve(requestLive, requestSecretLive, accountDeviceLive).pipe(
          Layer.provide(recording),
          Layer.provideMerge(made.layer)
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(built), String(built));
  const shown = (id: string) =>
    Schema.decodeUnknownSync(
      Schema.Struct({ observable: Schema.optionalKey(Schema.Boolean) })
    )(registered.get(id));
  assert.equal(shown("connect::request-secret").observable, false);
  assert.equal(shown("connect::accounts::device").observable, false);
  assert.equal("observable" in shown("connect::request"), false);
  assert.equal(registered.has("connect::request"), true);
});

test("a redirect never crosses between an ordinary path and one whose answer holds key material", async () => {
  // /api/hop redirects to /api/me. With /api/me named a secret answer, connect::request answers
  // the redirect itself and never follows it into the secret path.
  const { asked } = await doors({
    ...books,
    api: { ...books.api, secret_answers: [LICENCE, "/api/me"] },
  });
  const crossing = await asked(
    call(request, { method: "GET", path: "/api/hop", service: "books" })
  );
  assert.ok(Exit.isSuccess(crossing.exit), String(crossing.exit));
  assert.equal(crossing.exit.value.status, 302);
  // Without it, the same redirect is followed as before.
  const { asked: plainAsked } = await doors();
  const followed = await plainAsked(
    call(request, { method: "GET", path: "/api/hop", service: "books" })
  );
  assert.ok(Exit.isSuccess(followed.exit), String(followed.exit));
  assert.equal(followed.exit.value.status, 200);
});
