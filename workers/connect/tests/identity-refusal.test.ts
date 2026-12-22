// Only the service's own identity answer can confirm what a caller's path says about a token.
import assert from "node:assert/strict";

import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Redacted,
  Struct,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { onTestFinished, test } from "vitest";

import { findAccount } from "../src/accounts.ts";
import { sendAs, whoIs } from "../src/api.ts";
import { checkAccount } from "../src/check.ts";
import { requestExactLive } from "../src/exact-account.ts";
import { listLimitsLive } from "../src/limits.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const service = {
  ...provider.service,
  api: {
    ...provider.service.api,
    token_refused: { field: "error", values: ["invalid_auth"] },
  },
};
const echo = "/api/api.test?error=invalid_auth";
const original = { error: "invalid_auth", ok: false };
const address = (path: string) => new URL(path, service.api.base_url);

// Change only the answer to the identity request, after the account has signed in.
type Reply = (
  ...args: Parameters<typeof fetch>
) => Response | Promise<Response>;
const answering = (reply: Reply, path = "/api/me") =>
  Effect.provideService(FetchHttpClient.Fetch, async (input, init) =>
    String(input instanceof Request ? input.url : input) === address(path).href
      ? await reply(input, init)
      : await fetch(input, init)
  );

const redirected = () => Response.redirect(address(echo), 302);
const elsewhere: typeof fetch = async (_input, init) =>
  await fetch(address(echo), init);
const unreadable = () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new Error("incomplete response"));
    },
  });
  return new Response(stream, { status: 401 });
};

const request = Effect.gen(function* request() {
  const record = yield* findAccount("tasks", "main");
  const before = provider.apiCalls.length;
  const { refreshRequests } = provider;
  const answer = yield* sendAs(service, record, { method: "GET", path: echo });
  return {
    account: (yield* findAccount("tasks", "main")).status,
    body: answer.body,
    calls: provider.apiCalls.slice(before),
    refreshes: provider.refreshRequests - refreshRequests,
    status: answer.status,
  };
});

const unchanged = {
  account: "connected",
  body: original,
  calls: [`GET ${echo}`],
  refreshes: 0,
  status: 401,
};

test.each([
  ["a redirect to the caller's path", redirected, unchanged.calls],
  [
    "a refusal at another final URL",
    elsewhere,
    [...unchanged.calls, ...unchanged.calls],
  ],
  [
    "a server error",
    () => Response.json(original, { status: 503 }),
    unchanged.calls,
  ],
  [
    "a lost connection",
    () => {
      throw new TypeError("disconnected");
    },
    unchanged.calls,
  ],
  ["an unreadable answer", unreadable, unchanged.calls],
] as const)(
  "the caller keeps its refusal when the identity check gets %s",
  async (_what, reply, calls) => {
    const { close, run } = open(makeWorld());
    onTestFinished(close);
    const exit = await run(
      connect(provider, "main", service).pipe(
        Effect.andThen(request.pipe(answering(reply)))
      )
    );
    assert.deepEqual(exit, Exit.succeed({ ...unchanged, calls }));
  }
);

test("a timed out identity check leaves the original refusal and account alone", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* timedOut() {
      yield* connect(provider, "main", service);
      const asked = yield* Deferred.make<undefined>();
      const wait: typeof fetch = async (_input, init) => {
        Deferred.doneUnsafe(asked, Effect.undefined);
        const pending = Promise.withResolvers<Response>();
        init?.signal?.addEventListener("abort", () => {
          pending.reject(new Error("aborted"));
        });
        return await pending.promise;
      };
      const pending = yield* request.pipe(answering(wait), Effect.forkChild);
      yield* Deferred.await(asked);
      yield* TestClock.adjust("31 seconds");
      return yield* Fiber.join(pending);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(exit, Exit.succeed(unchanged));
});

const unauthorized = () => Response.json({ error: "denied" }, { status: 401 });

test.each([
  ["a healthy identity endpoint", service, "/api/denied"],
  [
    "a redirect without an identity endpoint",
    Struct.omit(service, ["identity"]),
    "/api/hop",
  ],
] as const)(
  "a caller's HTTP 401 with %s leaves the account connected",
  async (_what, given, path) => {
    const { close, run } = open(makeWorld());
    onTestFinished(close);
    const exit = await run(
      Effect.gen(function* refused() {
        const { record } = yield* connect(provider, "main", service);
        const { refreshRequests } = provider;
        const answer = yield* sendAs(given, record, {
          method: "GET",
          path,
        }).pipe(
          answering(unauthorized, path === "/api/hop" ? "/api/me" : path)
        );
        return [
          answer.status,
          answer.body,
          (yield* findAccount("tasks", "main")).status,
          provider.refreshRequests - refreshRequests,
        ];
      })
    );
    assert.deepEqual(
      exit,
      Exit.succeed([401, { error: "denied" }, "connected", 0])
    );
  }
);

test("a redirect back to the original URL still cannot confirm a 401", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* backAgain() {
      const { record } = yield* connect(provider, "main", service);
      const { refreshRequests } = provider;
      let followed = false;
      const back = () => {
        if (followed) {
          return unauthorized();
        }
        followed = true;
        return Response.redirect(address("/api/me"), 302);
      };
      const answer = yield* sendAs(Struct.omit(service, ["identity"]), record, {
        method: "GET",
        path: "/api/me",
      }).pipe(answering(back));
      return [answer.status, provider.refreshRequests - refreshRequests];
    })
  );
  assert.deepEqual(exit, Exit.succeed([401, 0]));
});

test("a direct identity 401 renews once, but a redirect on the second check ends nothing", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const checks: (string | null)[] = [];
  const reply: Reply = (_input, init) => {
    checks.push(new Headers(init?.headers).get("authorization"));
    return checks.length === 1 ? unauthorized() : redirected();
  };
  const exit = await run(
    connect(provider, "main", service).pipe(
      Effect.andThen(request.pipe(answering(reply)))
    )
  );
  assert.deepEqual(
    exit,
    Exit.succeed({
      ...unchanged,
      calls: [...unchanged.calls, ...unchanged.calls],
      refreshes: 1,
    })
  );
  assert.equal(checks.length, 2);
  assert.notEqual(checks[0], checks[1]);
  assert.deepEqual(
    checks,
    provider.headers.slice(-2).map((headers) => headers.authorization)
  );
});

const limited = () =>
  Response.json({}, { status: 429, headers: { "Retry-After": "90" } });

test.each(["scheduled", "confirmation"])(
  "a rate refusal on a %s identity check keeps the account and reports the retry",
  async (kind) => {
    const { close, run } = open(makeWorld());
    onTestFinished(close);
    const exit = await run(
      Effect.gen(function* limitedCheck() {
        yield* connect(provider, "main", service);
        if (kind === "scheduled") {
          const record = yield* findAccount("tasks", "main");
          assert.equal(
            yield* checkAccount(service, record).pipe(answering(limited)),
            "unreachable"
          );
        } else {
          assert.deepEqual(yield* request.pipe(answering(limited)), unchanged);
        }
        assert.equal((yield* findAccount("tasks", "main")).status, "connected");
        return yield* listLimitsLive.handler({});
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    const [entry] = exit.value.accounts;
    assert.ok(entry?.refused_at !== undefined);
    assert.equal(entry.retry_at, entry.refused_at + 90_000);
  }
);

test("an exact request records a rate refusal without returning an account or cache label", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* exactLimit() {
      yield* connect(provider, "main", service);
      const { account_id } = yield* findAccount("tasks", "main");
      assert.ok(account_id !== undefined);
      const answer = yield* requestExactLive
        .handler({
          service: service.id,
          path: "/api/me",
          account: {
            account_id,
            follow_redirects: false,
            host: address("/api/me").host,
          },
        })
        .pipe(answering(limited));
      assert.equal(answer.status, 429);
      assert.equal("account" in answer, false);
      assert.equal("limit_scope" in answer, false);
      return yield* listLimitsLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [entry] = exit.value.accounts;
  assert.ok(entry?.refused_at !== undefined);
  assert.equal(entry.retry_at, entry.refused_at + 90_000);
});

const forbidden = () => Response.json({ error: "denied" }, { status: 403 });
const otherRedirect = () => Response.json(original, { status: 399 });

test.each([
  ["a redirect", redirected, []],
  ["a different final URL", elsewhere, [`GET ${echo}`]],
  ["a permission error", forbidden, []],
  ["a 399 naming a refusal", otherRedirect, []],
] as const)(
  "a scheduled check leaves the account connected on %s",
  async (_what, reply, calls) => {
    const { close, run } = open(makeWorld());
    onTestFinished(close);
    const exit = await run(
      Effect.gen(function* scheduled() {
        const { record } = yield* connect(provider, "main", service);
        const { refreshRequests } = provider;
        const before = provider.apiCalls.length;
        const checked = yield* checkAccount(service, record).pipe(
          answering(reply)
        );
        return [
          checked,
          (yield* findAccount("tasks", "main")).status,
          provider.refreshRequests - refreshRequests,
          provider.apiCalls.slice(before),
        ];
      })
    );
    assert.deepEqual(
      exit,
      Exit.succeed(["unreachable", "connected", 0, calls])
    );
  }
);

test.each([
  [
    "a redirect to a valid identity",
    () => Response.redirect(address("/api/me?next"), 307),
    { identity: undefined, status: 307 },
    [],
  ],
  [
    "a 399 naming a refusal",
    otherRedirect,
    { identity: undefined, status: 399 },
    [],
  ],
  ["a different final URL", elsewhere, "ServiceUnavailable", [`GET ${echo}`]],
] as const)(
  "whoIs takes neither an identity nor a refusal from %s",
  async (_what, reply, expected, calls) => {
    const { close, run } = open(makeWorld());
    onTestFinished(close);
    const exit = await run(
      Effect.gen(function* who() {
        yield* connect(provider, "main", service);
        const before = provider.apiCalls.length;
        const result = yield* whoIs(
          service,
          Redacted.make(provider.accessToken ?? "")
        ).pipe(answering(reply), Effect.result);
        const answer =
          result._tag === "Failure"
            ? result.failure._tag
            : Option.getOrUndefined(result.success);
        return [answer, provider.apiCalls.slice(before)];
      })
    );
    assert.deepEqual(exit, Exit.succeed([expected, calls]));
  }
);
