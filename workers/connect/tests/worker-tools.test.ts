// The command-line tools on the Connections page's list: asked of the running workers whoever runs
// the engine lets send as accounts they do not own, and of nobody else. A worker that says nothing,
// or nothing readable, costs the page no more than its own line.
import assert from "node:assert/strict";

import { Effect, Exit, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { createLogger } from "evlog";
import {
  call,
  CallFailed,
  EvlogLogger,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import { test } from "vitest";

import { workersList } from "../src/callees.ts";
import { listConnectionsLive } from "../src/connections-list.ts";
import { listConnections } from "../src/contracts.ts";
import { lastAnswersLayer } from "../src/last-answers.ts";
import { operatorLayer } from "../src/operator.ts";
import { sharedAnswersLayer } from "../src/shared-answers.ts";
import { stockConnectionsLayer } from "../src/stock-connections.ts";
import { fromConnect } from "../src/worker-steps.ts";
import { MOST_TOOLS, workerTools } from "../src/worker-tools.ts";
import type { Tool } from "../src/worker-tools.ts";

const RUNNER = "runner";
const glab = { account: "work", name: "glab", service: "gitlab", works: true };

type Said = readonly unknown[] | "absent" | "failed" | "served";

/** Connect beside a worker that runs tools, and how often that worker was asked. */
const world = (
  said: () => Said,
  options: {
    readonly senders?: unknown;
    readonly status?: string;
    /** The worker's own handler, for an answer that is "served". */
    readonly served?: Effect.Effect<{ readonly tools: readonly Tool[] }>;
  } = {}
) => {
  const {
    senders = { gitlab: [RUNNER], npm: [RUNNER] },
    served,
    status = "connected",
  } = options;
  const { id } = workerTools(RUNNER);
  const asked: string[] = [];
  const engine = testLayer({
    caller: { worker: "connect" },
    intercept: ({ functionId }, proceed) => {
      if (functionId === workersList.id) {
        return Effect.succeed({ workers: [{ name: RUNNER, status }] });
      }
      if (functionId !== id) {
        return proceed;
      }
      asked.push(functionId);
      const answer = said();
      if (answer === "absent" || answer === "served") {
        return proceed;
      }
      return answer === "failed"
        ? Effect.fail(
            new CallFailed({
              code: "invocation_failed",
              functionId,
              message: "PRIVATE_FAILURE",
            })
          )
        : Effect.succeed({ tools: answer });
    },
    name: "connect",
  });
  const runner =
    served === undefined
      ? Layer.empty
      : serve(implement(workerTools(RUNNER), () => served));
  const parts = Layer.mergeAll(
    stockConnectionsLayer,
    sharedAnswersLayer,
    lastAnswersLayer,
    operatorLayer({ CONNECT_SENDERS: JSON.stringify(senders) }),
    runner
  ).pipe(Layer.provideMerge(engine));
  const layer = serve(listConnectionsLive).pipe(
    Layer.provideMerge(Layer.merge(parts, TestClock.layer()))
  );
  return { asked, layer, parts };
};

const list = call(listConnections, {});
const read = async (fixture: ReturnType<typeof world>) =>
  await Effect.runPromise(list.pipe(Effect.provide(fixture.layer)));

test("a listed worker that runs is asked once, however many services it is listed for", async () => {
  const fixture = world(() => [glab, { ...glab, name: "npm", works: false }]);
  assert.deepEqual(await read(fixture), {
    tools: [glab, { ...glab, name: "npm", works: false }],
    workers: [],
  });
  assert.equal(fixture.asked.length, 1);
});

test.each([
  ["one nobody listed", { senders: {} }],
  ["one that stopped", { status: "disconnected" }],
] as const)("%s is not asked", async (_case, options) => {
  const fixture = world(() => [glab], options);
  assert.deepEqual(await read(fixture), { workers: [] });
  assert.deepEqual(fixture.asked, []);
});

test.each([
  ["serves no such list", "absent"],
  ["fails", "failed"],
  ["has no tools", []],
  ["names a tool in words no command has", [{ ...glab, name: "rm -rf /" }]],
  [
    "lists more than a list may hold",
    Array.from({ length: MOST_TOOLS + 1 }, () => glab),
  ],
] satisfies readonly (readonly [string, Said])[])(
  "a worker that %s leaves the page's list as it was",
  async (_case, answer) => {
    const fixture = world(() => answer);
    assert.deepEqual(await read(fixture), { workers: [] });
    assert.equal(fixture.asked.length, 1);
  }
);

test("a silent worker holds the list three seconds and no longer", async () => {
  const { asked, parts } = world(() => "served", { served: Effect.never });
  // The test's clock runs the reading alone: the engine closes on the real one, which ends the
  // worker's unanswered call.
  const answer = await Effect.runPromise(
    Effect.gen(function* silent() {
      const reading = yield* Effect.forkChild(listConnectionsLive.handler({}));
      yield* waitFor("the question", () => asked.length === 1);
      yield* TestClock.adjust("2900 millis");
      assert.equal(reading.pollUnsafe(), undefined);
      yield* TestClock.adjust("200 millis");
      return yield* Fiber.join(reading);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestClock.layer(),
          Layer.sync(EvlogLogger, () => createLogger()),
          parts
        )
      )
    )
  );
  assert.deepEqual(answer, { workers: [] });
});

test("pages that read together share an answer, and seconds later the worker is asked again", async () => {
  let works = true;
  const { asked, layer } = world(() => [{ ...glab, works }]);
  await Effect.runPromise(
    Effect.gen(function* sharing() {
      yield* Effect.all([list, list, list], { concurrency: "unbounded" });
      assert.equal(asked.length, 1);
      works = false;
      yield* TestClock.adjust("3 seconds");
      const { tools } = yield* list;
      assert.deepEqual(tools, [{ ...glab, works: false }]);
      assert.equal(asked.length, 2);
    }).pipe(Effect.provide(layer))
  );
});

test.each([
  ["connect", true],
  ["harness", false],
] as const)(
  "asked by %s, the worker's own list answers: %s",
  async (worker, answers) => {
    const contract = workerTools(RUNNER);
    const layer = serve(
      implement(contract, () =>
        Effect.gen(function* inUse() {
          yield* fromConnect;
          return { tools: [glab] };
        })
      )
    ).pipe(Layer.provideMerge(testLayer({ caller: { worker }, name: RUNNER })));
    const exit = await Effect.runPromiseExit(
      call(contract, {}).pipe(Effect.provide(layer))
    );
    assert.equal(Exit.isSuccess(exit), answers);
    assert.equal(String(exit).includes("NotConnect"), !answers);
  }
);
