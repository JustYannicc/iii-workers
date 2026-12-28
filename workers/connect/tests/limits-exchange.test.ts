import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Deferred, Effect, Exit, Layer, Option, Queue, Schema } from "effect";
import { TestClock } from "effect/testing";
import { CurrentInvocation, testLayer } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import { MOST_ANSWER_DEPTH } from "../src/answer-json.ts";
import { sendAs } from "../src/api.ts";
import { limitsChanged } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { dailyForServices } from "../src/daily-limits.ts";
import {
  listAccountsLive,
  requestLive,
  requestSecretLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import {
  beginObservation,
  forgetKeyLimits,
  limitObserver,
  limitUpdates,
  listLimitsLive,
  observeRefusal,
} from "../src/limits.ts";
import { registerServiceLive } from "../src/services.ts";
import { makeWorld, open } from "./harness.ts";
import type { Intercept } from "./harness.ts";

const asWorker = (worker: string, functionId: string) =>
  Effect.provideService(CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker },
    functionId,
    invocationId: "test",
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  });

const RETRY = { "Retry-After": "90" };

const setup = async (
  status: number,
  intercept?: Intercept,
  body = JSON.stringify({ message: "private response" }),
  sent: Readonly<Record<string, string>> = RETRY
) => {
  let requests = 0;
  /** What the service answers, for a test to change. */
  const reply = { body, sent, status };
  const server = createServer((_, response) => {
    requests += 1;
    response.writeHead(reply.status, {
      "content-type": "application/json",
      ...reply.sent,
    });
    response.end(reply.body);
  });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => {
    server.close();
  });
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  const world = makeWorld({}, intercept);
  const { run, close } = open(world);
  onTestFinished(close);
  const register = (id: string, limits?: Service["api"]["limits"]) =>
    Effect.gen(function* registerSearchService() {
      const declared = limits === undefined ? undefined : { limits };
      yield* registerServiceLive
        .handler({
          id,
          name: id,
          api: {
            base_url: `http://127.0.0.1:${port}`,
            secret_answers: ["/protected"],
            ...declared,
          },
          auth: { in: "header", name: "x-api-key", type: "api_key" },
          connecting: { key_from: { url: "https://search.example.com/keys" } },
        })
        .pipe(asWorker(id, "connect::services::register"));
      yield* linkNewKeyLive.handler({
        service: id,
        key: `synthetic-${id}-key`,
      });
    });
  return { register, reply, run, world, requests: () => requests };
};

const ask = (service: string, worker: string, secret: boolean) => {
  const endpoint = secret ? requestSecretLive : requestLive;
  return endpoint
    .handler({
      service,
      method: "GET",
      path: secret ? "/protected" : "/find",
    })
    .pipe(
      asWorker(worker, secret ? "connect::request-secret" : "connect::request")
    );
};

test.each([false, true])(
  "a 429 stays private and repeated reads send nothing (secret answer %s)",
  async (secret) => {
    const { run, register, world, requests } = await setup(429);
    const exit = await run(
      Effect.gen(function* exchange() {
        yield* register("search");
        const reply = yield* ask("search", "search", secret);
        assert.equal(reply.status, 429);
        const { reads } = world;
        world.readsDown = true;
        const first = yield* listLimitsLive.handler({});
        assert.deepEqual(yield* listLimitsLive.handler({}), first);
        assert.equal(world.reads, reads);
        assert.equal(first.daily, null);
        const [entry] = first.accounts;
        assert.ok(entry?.refused_at !== undefined);
        assert.deepEqual(first.accounts, [
          {
            service: "search",
            suite: "search",
            account: reply.account,
            readings: [],
            refused_at: entry.refused_at,
            retry_at: entry.refused_at + 90_000,
          },
        ]);
        assert.equal(
          (yield* listAccountsLive.handler({})).accounts[0]?.status,
          "connected"
        );
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(requests(), 1);
  }
);

test("a rejected response body still leaves the retry time from the headers", async () => {
  const depth = MOST_ANSWER_DEPTH + 1;
  const { run, register, requests } = await setup(
    429,
    undefined,
    `${"[".repeat(depth)}null${"]".repeat(depth)}`
  );
  const exit = await run(
    Effect.gen(function* rejectedBody() {
      yield* register("search");
      const failure = yield* Effect.flip(ask("search", "search", false));
      assert.equal(failure._tag, "ServiceUnavailable");
      return yield* listLimitsLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [entry] = exit.value.accounts;
  assert.ok(entry?.refused_at !== undefined);
  assert.equal(entry.retry_at, entry.refused_at + 90_000);
  assert.equal(requests(), 1);
});

test("a stalled service owner read shares the daily lookup deadline", async () => {
  await Effect.runPromise(
    Effect.gen(function* timedOut() {
      const started = yield* Deferred.make<undefined>();
      const engine = testLayer({
        name: "connect",
        intercept: ({ functionId }, proceed) => {
          if (functionId === "agent-guard::daily-usage") {
            return Effect.succeed({
              configuration_id: "default-agent-guard",
              observed_at: 0,
              resets_at: 86_400_000,
              counts: [
                { functions: "*", workers: ["search"], used: 2, limit: 10 },
              ],
            });
          }
          if (functionId === "state::list") {
            return Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never)
            );
          }
          return proceed;
        },
      });
      const read = yield* dailyForServices([]).pipe(
        Effect.provide(engine),
        Effect.forkChild
      );
      yield* Deferred.await(started);
      yield* TestClock.adjust("2 seconds");
      const result = read.pollUnsafe();
      assert.ok(result && Exit.isSuccess(result));
      assert.deepEqual(result.value, { unavailable: "TimeoutError" });
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test("daily limits follow registered owners without another key or service read", async () => {
  const now = Date.now();
  const { run, register, world, requests } = await setup(
    200,
    ({ functionId }, proceed) =>
      functionId === "agent-guard::daily-usage"
        ? Effect.succeed({
            configuration_id: "default-agent-guard",
            observed_at: now,
            resets_at: now + 60_000,
            counts: [
              {
                functions: "*",
                workers: ["search", "other"],
                used: 3,
                limit: 10,
              },
              {
                functions: "other::*",
                workers: ["other"],
                used: null,
                limit: 7,
              },
            ],
          })
        : proceed
  );
  const exit = await run(
    Effect.gen(function* readDaily() {
      yield* register("search");
      const { reads } = world;
      world.readsDown = true;
      const first = yield* listLimitsLive.handler({});
      assert.equal(first.daily?.configuration_id, "default-agent-guard");
      assert.deepEqual(first.daily?.counts, [
        { functions: "*", services: ["search"], used: 3, limit: 10 },
      ]);
      assert.deepEqual(yield* listLimitsLive.handler({}), first);
      assert.equal(world.reads, reads);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(requests(), 0);
});

test("an ordinary answer leaves what it says is left, with nothing asked for it", async () => {
  const { run, register, world, requests } = await setup(
    200,
    undefined,
    JSON.stringify({
      data: { left: 42, plan: 100, words: "private response" },
    }),
    {
      "x-ratelimit-limit": "5000",
      "x-ratelimit-remaining": "4999",
      "x-ratelimit-reset": "60",
    }
  );
  const exit = await run(
    Effect.gen(function* answers() {
      yield* register("search", {
        answers: [
          {
            included: "/data/plan",
            name: "credits",
            path: "/find",
            remaining: "/data/left",
            unit: "credits",
          },
        ],
      });
      yield* register("quiet", "none");
      yield* register("fixed", {
        headers: [],
        published: "allows 100 requests a minute",
      });
      for (const id of ["search", "quiet", "fixed"]) {
        yield* ask(id, id, false);
      }
      const asked = requests();
      const { reads } = world;
      const first = yield* listLimitsLive.handler({});
      assert.deepEqual(yield* listLimitsLive.handler({}), first);
      assert.equal(world.reads, reads);
      assert.equal(requests(), asked);
      return first;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { accounts, low_percent: low, services: silent } = exit.value;
  assert.equal(low, 10);
  assert.deepEqual(
    silent.toSorted((a, b) => a.service.localeCompare(b.service)),
    [
      { published: "allows 100 requests a minute", service: "fixed" },
      { published: null, service: "quiet" },
    ]
  );
  assert.deepEqual(
    accounts.map(({ readings, service }) => [
      service,
      readings.map(({ limit, name, remaining }) => [name, remaining, limit]),
    ]),
    [
      [
        "search",
        [
          ["credits", 42, undefined],
          ["requests", 4999, 5000],
        ],
      ],
    ]
  );
  assert.doesNotMatch(JSON.stringify(exit.value), /private/u);
});

test("the figures of another address are nobody's: one a redirect ends at, one that says who it is", async () => {
  const elsewhere = createServer((_, response) => {
    response.writeHead(200, {
      "content-type": "application/json",
      "x-ratelimit-limit": "100",
      "x-ratelimit-remaining": "1",
    });
    response.end(JSON.stringify({ id: "person", name: "Person" }));
  });
  elsewhere.listen(0, "127.0.0.1");
  onTestFinished(() => {
    elsewhere.close();
  });
  await once(elsewhere, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(elsewhere.address());
  const at = `http://127.0.0.1:${port}/me`;
  const { run, register } = await setup(302, undefined, "{}", { Location: at });
  const exit = await run(
    Effect.gen(function* story() {
      yield* register("search");
      const answer = yield* ask("search", "search", false);
      const service = yield* services.get("search");
      const record = yield* findAccount("search", answer.account);
      assert.ok(Option.isSome(service));
      const who = yield* sendAs(
        { ...service.value, identity: { id: "id", name: "name", url: at } },
        yield* beginObservation(record),
        { method: "GET", path: "/", url: at },
        undefined,
        [],
        undefined,
        "identity-check"
      );
      assert.equal(who.status, 200);
      return (yield* listLimitsLive.handler({})).accounts;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, []);
});

test("a change to a stored key clears its warning without reading the key", async () => {
  const { run, register, world, requests } = await setup(429);
  const exit = await run(
    Effect.gen(function* rotation() {
      yield* register("search");
      yield* ask("search", "search", false);
      const [name] = world.secrets.keys();
      assert.ok(name !== undefined);
      const { reads } = world;
      world.readsDown = true;
      yield* forgetKeyLimits("UNRELATED");
      assert.equal((yield* listLimitsLive.handler({})).accounts.length, 1);
      yield* forgetKeyLimits(name);
      assert.deepEqual((yield* listLimitsLive.handler({})).accounts, []);
      assert.equal(world.reads, reads);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(requests(), 1);
});

test.each([
  [500, '{"message":"later"}', "application/json"],
  [502, "<h1>Bad gateway</h1>", "text/html"],
  [503, "", "application/json"],
])(
  "a failure (%s) takes no figure back, and its headers still count",
  async (status, body, type) => {
    const { reply, run, register } = await setup(
      200,
      undefined,
      '{"left":42}',
      {
        "x-ratelimit-limit": "100",
        "x-ratelimit-remaining": "9",
      }
    );
    const exit = await run(
      Effect.gen(function* story() {
        yield* register("search", {
          answers: [
            {
              name: "credits",
              path: "/find",
              remaining: "/left",
              unit: "credits",
            },
          ],
        });
        yield* ask("search", "search", false);
        reply.status = status;
        reply.body = body;
        reply.sent = {
          "content-type": type,
          "x-ratelimit-limit": "100",
          "x-ratelimit-remaining": "8",
        };
        assert.equal((yield* ask("search", "search", false)).status, status);
        return (yield* listLimitsLive.handler({})).accounts;
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    const left = exit.value.flatMap(({ readings }) =>
      readings.map(({ name, remaining }) => [name, remaining] as const)
    );
    assert.deepEqual(
      new Map(left),
      new Map([
        ["credits", 42],
        ["requests", 8],
      ])
    );
  }
);

test("an open page hears of every credit spent, and of requests by whole percents", async () => {
  await Effect.runPromise(
    Effect.gen(function* told() {
      const heard = yield* Queue.unbounded<string>();
      const engine = testLayer({
        name: "connect",
        observed: (id) => id === limitsChanged.id,
        intercept: ({ functionId }, proceed) =>
          functionId === limitsChanged.id
            ? Queue.offer(heard, functionId).pipe(Effect.as({}))
            : proceed,
      });
      const service: Service = {
        api: {
          base_url: "https://api.example.com",
          limits: {
            answers: [
              {
                included: "/plan",
                name: "credits",
                path: "/usage",
                period_end: "/end",
                remaining: "/left",
                unit: "credits",
              },
            ],
          },
        },
        auth: { in: "header", name: "x-api-key", type: "api_key" },
        id: "search",
        name: "Search",
      };
      /** An answer with these figures, and whether the page was told within the next second. */
      const answer = (
        credits: number,
        requests: number,
        end = "2027-01-01T00:00:00Z",
        plan = 3000
      ) =>
        Effect.gen(function* answered() {
          const { answered: tell } = yield* limitObserver(
            {
              account: "main",
              connected_at: new Date(0).toISOString(),
              identity: { id: "1", name: "one" },
              scopes: [],
              service: "search",
              status: "connected",
            },
            service,
            true
          );
          yield* (
            tell?.({
              body: { end, left: credits, plan },
              headers: {
                "x-ratelimit-limit": "5000",
                "x-ratelimit-remaining": String(requests),
              },
              path: "/usage",
              status: 200,
            }) ?? Effect.void
          );
          yield* TestClock.adjust("2 seconds");
          return (yield* Queue.clear(heard)).length;
        });
      yield* Effect.gen(function* story() {
        yield* TestClock.setTime(Date.UTC(2026, 11, 1));
        assert.equal(yield* answer(300, 5000), 1);
        assert.equal(yield* answer(299, 5000), 1);
        assert.equal(yield* answer(299, 4999), 0);
        assert.equal(yield* answer(299, 4940), 1);
        // The period and the plan are shown too; a second more or less is not.
        const later = "2027-02-01T00:00:00Z";
        assert.equal(yield* answer(299, 4940, later), 1);
        assert.equal(yield* answer(299, 4940, "2027-01-31T23:59:59Z"), 0);
        assert.equal(yield* answer(299, 4940, "2027-02-01T00:00:01Z"), 0);
        assert.equal(yield* answer(299, 4940, later, 5000), 1);
      }).pipe(Effect.provide(limitUpdates.pipe(Layer.provideMerge(engine))));
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test("a stalled refresh cannot delay a reply and a burst only queues one more refresh", async () => {
  await Effect.runPromise(
    Effect.gen(function* notifications() {
      const first = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      const next = yield* Deferred.make<undefined>();
      let calls = 0;
      const engine = testLayer({
        name: "connect",
        observed: (id) => id === limitsChanged.id,
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId !== limitsChanged.id) {
            return proceed;
          }
          assert.deepEqual(payload, {});
          calls += 1;
          return Effect.gen(function* notify() {
            yield* Deferred.succeed(calls === 1 ? first : next, undefined);
            yield* Deferred.await(release);
            return {};
          });
        },
      });
      const reply = observeRefusal(
        {
          service: "search",
          account: "main",
          scopes: [],
          identity: { id: "1", name: "one" },
          status: "connected",
          connected_at: new Date(0).toISOString(),
        },
        "search",
        { status: 429, headers: {} }
      );
      yield* Effect.gen(function* burst() {
        yield* reply;
        yield* Deferred.await(first);
        yield* Effect.all([reply, reply, reply]);
        assert.equal(calls, 1);
        yield* Deferred.succeed(release, undefined);
        yield* TestClock.adjust(1000);
        yield* Deferred.await(next);
        yield* TestClock.adjust(2000);
        assert.equal(calls, 2);
      }).pipe(Effect.provide(limitUpdates.pipe(Layer.provideMerge(engine))));
    }).pipe(Effect.provide(TestClock.layer()))
  );
});
