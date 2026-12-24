import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Deferred, Effect, Exit, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { CallFailed, CurrentInvocation, testLayer } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { MOST_ANSWER_DEPTH } from "../src/answer-json.ts";
import { limitsChanged } from "../src/contracts.ts";
import {
  listAccountsLive,
  requestLive,
  requestSecretLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import {
  forgetKeyLimits,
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
    within: undefined,
  });

const setup = async (
  status: number,
  intercept?: Intercept,
  body = JSON.stringify({ message: "private response" })
) => {
  let requests = 0;
  const server = createServer((_, response) => {
    requests += 1;
    response.writeHead(status, {
      "content-type": "application/json",
      "Retry-After": "90",
    });
    response.end(body);
  });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => {
    server.close();
  });
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  // Another worker that may send for search, and still reports no limits of it.
  const world = makeWorld({ senders: { search: ["other"] } }, intercept);
  const { run, close } = open(world);
  onTestFinished(close);
  const register = (id: string) =>
    Effect.gen(function* registerSearchService() {
      yield* registerServiceLive
        .handler({
          id,
          name: id,
          api: {
            base_url: `http://127.0.0.1:${port}`,
            secret_answers: ["/protected"],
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
  return { register, run, world, requests: () => requests };
};

const ask = (service: string, worker: string, secret: boolean) => {
  const endpoint = secret ? requestSecretLive : requestLive;
  return endpoint
    .handler({
      service,
      method: "GET",
      path: secret ? "/protected" : "/find",
      report_limits: true,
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

test("only the owner, no other sender, gets a cache label on an ordinary response and one failed read leaves the others intact", async () => {
  const calls: unknown[] = [];
  const reading = { unit: "credits", observed_at: Date.now(), remaining: 42 };
  const { run, register, world, requests } = await setup(
    200,
    ({ functionId, payload }, proceed) => {
      if (functionId === "broken::limits") {
        return Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId,
            message: "Unavailable",
          })
        );
      }
      if (functionId === "search::limits") {
        calls.push(payload);
        return Effect.succeed({ readings: [reading] });
      }
      return proceed;
    }
  );
  const exit = await run(
    Effect.gen(function* join() {
      yield* register("search");
      yield* register("broken");
      const owner = yield* ask("search", "search", false);
      assert.ok(owner.limit_scope !== undefined);
      const sibling = yield* ask("broken", "broken", false);
      assert.ok(sibling.limit_scope !== undefined);
      assert.notEqual(owner.limit_scope, sibling.limit_scope);
      assert.equal(
        (yield* ask("search", "other", false)).limit_scope,
        undefined
      );
      assert.equal(
        (yield* ask("search", "search", true)).limit_scope,
        undefined
      );
      const { reads } = world;
      world.readsDown = true;
      const result = yield* listLimitsLive.handler({});
      assert.deepEqual(result.accounts, [
        {
          suite: "search",
          service: "search",
          account: owner.account,
          readings: [reading],
        },
      ]);
      assert.deepEqual(calls, [{ scope: owner.limit_scope }]);
      assert.equal(world.reads, reads);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(requests(), 4);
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
      assert.deepEqual(yield* listLimitsLive.handler({}), { accounts: [] });
      assert.equal(world.reads, reads);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(requests(), 1);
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
