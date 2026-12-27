// The caller check: a caller is recognised by its connection, and refused when it is not.
import assert from "node:assert/strict";

import { Duration, Effect, Exit, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { createLogger } from "evlog";
import { EvlogLogger } from "evlog/effect";
import { test } from "vitest";

import type { Caller, Recognition } from "../src/caller-directory.ts";
import {
  appCaller,
  appOnlyGuard,
  callerConnection,
  callerFirst,
  callerIs,
  callerName,
  CallerWait,
  knownCaller,
  settledCaller,
} from "../src/caller.ts";
import { defineFunction } from "../src/contract.ts";
import { CurrentInvocation } from "../src/service.ts";
import type { Invocation } from "../src/service.ts";

const calledBy = (
  worker: string | undefined,
  recognised: Recognition | null = "recognised"
): Invocation => ({
  caller:
    worker === undefined
      ? undefined
      : { function: undefined, invocation: undefined, worker },
  functionId: "shop::confirm",
  invocationId: "i-1",
  recognised: recognised === null ? undefined : Effect.succeed(recognised),
  within: undefined,
});

const appOnly = defineFunction({
  callers: "app",
  description: "Confirms.",
  id: "shop::confirm",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

const allows = (invocation: Invocation | undefined) =>
  Effect.runSync(
    callerIs(appCaller("shop")).pipe(
      Effect.provideService(CurrentInvocation, invocation)
    )
  );

test("an app's callers: the worker and its page in the console", () => {
  assert.equal(allows(calledBy("shop")), true);
  assert.equal(allows(calledBy("browser:4d58c11a")), true);
});

test("another worker, an agent's harness, iii call and the mcp-apps door are refused", () => {
  // Every call through mcp-apps is an agent's, a view's among them: an MCP host forwards both alike.
  for (const worker of [
    "billing",
    "harness",
    "iii-cli:call",
    "mcp-apps",
    "shop-other",
  ]) {
    assert.equal(allows(calledBy(worker)), false, worker);
  }
});

test("a call the engine names no caller for is refused; a handler run directly is not checked", () => {
  assert.equal(allows(calledBy(undefined)), false);
  assert.equal(allows(calledBy("")), false);
  assert.equal(allows(undefined), true);
});

test("a named caller whose connection is not recognised is refused", () => {
  for (const found of ["console", "elsewhere", "unidentified", null] as const) {
    assert.equal(allows(calledBy("shop", found)), false, String(found));
    assert.equal(
      allows(calledBy("browser:4d58c11a", found)),
      false,
      String(found)
    );
  }
});

const read = (invocation: Invocation | undefined) => {
  const logger = createLogger();
  const name = Effect.runSync(
    callerName.pipe(
      Effect.provideService(CurrentInvocation, invocation),
      Effect.provideService(EvlogLogger, logger)
    )
  );
  return { callers: logger.getContext().callers, name };
};

const known = (invocation: Invocation) =>
  Effect.runSync(
    knownCaller.pipe(Effect.provideService(CurrentInvocation, invocation))
  );

test("callerName names a recognised caller only, and the event says why not", () => {
  assert.deepEqual(read(calledBy("billing")), {
    callers: undefined,
    name: "billing",
  });
  assert.deepEqual(read(calledBy("billing", "elsewhere")), {
    callers: { unrecognised: "elsewhere" },
    name: undefined,
  });
  assert.deepEqual(read(calledBy("browser:4d58c11a", "console")), {
    callers: { page: "console" },
    name: undefined,
  });
  assert.deepEqual(read(calledBy(undefined)), {
    callers: undefined,
    name: undefined,
  });
  assert.deepEqual(read(undefined), { callers: undefined, name: undefined });
});

test("knownCaller keeps an unanswered question apart from a caller that is another", () => {
  assert.deepEqual(known(calledBy("billing", "unanswered")), {
    name: "billing",
    recognition: "unanswered",
  });
  assert.deepEqual(known(calledBy(undefined)), {
    name: undefined,
    recognition: "unidentified",
  });
});

const unanswered = (effect: Effect.Effect<unknown>) =>
  Effect.runSyncExit(
    effect.pipe(
      Effect.provideService(CurrentInvocation, calledBy("shop", "unanswered"))
    )
  );

test("while the engine does not say who called, the call fails instead of being refused", () => {
  for (const exit of [
    unanswered(callerName),
    unanswered(callerIs(appCaller("shop"))),
  ] as const) {
    assert.ok(Exit.hasDies(exit));
    assert.match(String(exit), /did not say who called/u);
  }
});

test('while the engine does not say who called, callers: "app" asks it once', () => {
  let asked = 0;
  const exit = Effect.runSyncExit(
    appOnlyGuard(appOnly, "shop")().pipe(
      Effect.provideService(CurrentInvocation, {
        ...calledBy("shop"),
        recognised: Effect.sync(() => {
          asked += 1;
          return "unanswered" as const;
        }),
      }),
      Effect.provideService(EvlogLogger, createLogger())
    )
  );
  assert.ok(Exit.hasDies(exit));
  assert.equal(asked, 1);
});

const check = (worker: string, recognised?: Recognition) =>
  Effect.runSyncExit(
    appOnlyGuard(appOnly, "shop")().pipe(
      Effect.provideService(CurrentInvocation, calledBy(worker, recognised)),
      Effect.provideService(EvlogLogger, createLogger())
    )
  );

const connectionOf = (invocation: Invocation | undefined) =>
  Effect.runSync(
    callerConnection.pipe(Effect.provideService(CurrentInvocation, invocation))
  );

test("the connection a handler decides by is the invocation's, and nobody's through an observer", () => {
  const called = { ...calledBy("shop"), connection: "c-1" };
  assert.equal(connectionOf(called), "c-1");
  assert.equal(connectionOf({ ...called, observer: "obs-1" }), undefined);
  assert.equal(connectionOf({ ...called, connection: "" }), undefined);
  const payload = { _caller_worker_id: "c-1" };
  assert.equal(connectionOf({ ...calledBy("shop"), payload }), undefined);
  assert.equal(connectionOf(undefined), undefined);
});

test("callers says nothing more on a private function", () => {
  const base = {
    description: "Confirms.",
    id: "shop::confirm",
    input: Schema.Struct({}),
    output: Schema.Struct({}),
  };
  assert.equal(defineFunction({ ...base, callers: "app" }).callers, "app");
  assert.throws(
    () => defineFunction({ ...base, callers: "app", private: true }),
    /private function/u
  );
});

test('serve\'s check for callers: "app" refuses the mcp-apps door as Denied', () => {
  const door = check("mcp-apps");
  assert.ok(Exit.isFailure(door));
  assert.match(String(door.cause), /shop::confirm refused/u);
  assert.match(String(door.cause), /the caller mcp-apps/u);
  assert.ok(Exit.isSuccess(check("shop")));
  assert.ok(Exit.isSuccess(check("browser:4d58c11a")));
  assert.ok(Exit.isSuccess(check("browser:4d58c11a", "console")));
  assert.ok(Exit.hasDies(check("browser:4d58c11a", "unanswered")));
  const elsewhere = check("shop", "elsewhere");
  assert.ok(Exit.isFailure(elsewhere));
  assert.match(
    String(elsewhere.cause),
    /the caller shop, whose connection it does not know as that worker here/u
  );
});

/** An invocation whose engine says `answers` one after another, the last one from then on. */
const answering = (...answers: readonly Caller[]) => {
  let asked = 0;
  const next = Effect.sync(() => {
    const answer = answers[Math.min(asked, answers.length - 1)];
    assert.ok(answer !== undefined);
    asked += 1;
    return answer;
  });
  const { caller, ...rest } = calledBy(answers[0]?.name);
  return {
    asked: () => asked,
    invocation: {
      ...rest,
      caller,
      recognised: next.pipe(Effect.map(({ recognition }) => recognition)),
      unnamed: next,
    } satisfies Invocation,
  };
};

/** What `settledCaller` answers after `seconds`, or nothing yet, and what the event says. */
const settledAfter = async (invocation: Invocation, seconds: number) => {
  const logger = createLogger();
  const found = await Effect.runPromise(
    Effect.gen(function* settling() {
      const waiting = yield* Effect.forkChild(settledCaller);
      yield* TestClock.adjust(Duration.seconds(seconds));
      return yield* Effect.sync(() => waiting.pollUnsafe()).pipe(
        Effect.tap((exit) =>
          exit === undefined ? Fiber.interrupt(waiting) : Effect.void
        )
      );
    }).pipe(
      Effect.provideService(CurrentInvocation, invocation),
      Effect.provideService(EvlogLogger, logger),
      Effect.provide(TestClock.layer())
    )
  );
  return {
    callers: logger.getContext().callers,
    found: found !== undefined && Exit.isSuccess(found) ? found.value : found,
  };
};

const silent: Caller = { name: "billing", recognition: "unanswered" };
const nameless: Caller = { name: undefined, recognition: "unanswered" };
const settled: Caller = { name: "billing", recognition: "recognised" };

test("the engine is asked again who called until it says, and the event keeps the answer only", async () => {
  const slow = answering(silent, silent, settled);
  assert.deepEqual(await settledAfter(slow.invocation, 1), {
    callers: undefined,
    found: settled,
  });
  assert.equal(slow.asked(), 3);
});

test("a call without its caller's name waits for the engine to have one", async () => {
  const early = answering(nameless, settled);
  assert.deepEqual(await settledAfter(early.invocation, 1), {
    callers: undefined,
    found: settled,
  });
});

test("an engine that never says is given up on: after eight seconds, or three for a call without a name", async () => {
  const unsaid = { unrecognised: "unanswered" };
  const waiting = await settledAfter(answering(silent).invocation, 7);
  assert.equal(waiting.found, undefined);
  assert.deepEqual(await settledAfter(answering(silent).invocation, 8), {
    callers: unsaid,
    found: silent,
  });
  const waitingForName = await settledAfter(answering(nameless).invocation, 2);
  assert.equal(waitingForName.found, undefined);
  assert.deepEqual(await settledAfter(answering(nameless).invocation, 3), {
    callers: unsaid,
    found: nameless,
  });
});

const tell = {
  callerBound: true,
  description: "Tells.",
  id: "shop::tell",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
} as const;
const answersItself = defineFunction({ ...tell, answersUnnamed: true });

/** What a handler behind the wait reads as its caller, `seconds` after the call, and how it ended. */
const readBehind = async (
  spec: Parameters<typeof callerFirst>[0],
  invocation: Invocation,
  seconds: number,
  reads: typeof knownCaller = knownCaller
) => {
  const logger = createLogger();
  const exit = await Effect.runPromise(
    Effect.gen(function* calling() {
      const waiting = yield* Effect.forkChild(
        callerFirst(spec).pipe(Effect.andThen(reads))
      );
      yield* TestClock.adjust(Duration.seconds(seconds));
      return yield* Effect.sync(() => waiting.pollUnsafe()).pipe(
        Effect.tap((ended) =>
          ended === undefined ? Fiber.interrupt(waiting) : Effect.void
        )
      );
    }).pipe(
      Effect.provideService(CurrentInvocation, invocation),
      Effect.provideService(EvlogLogger, logger),
      Effect.provide(TestClock.layer())
    )
  );
  return { callers: logger.getContext().callers, exit };
};

test("a contract can leave the answer to its handler, which starts after the same wait", async () => {
  const failed = await readBehind(
    defineFunction(tell),
    answering(silent).invocation,
    8
  );
  assert.match(
    String(failed.exit),
    /did not say who called shop::tell, so nothing was done/u
  );
  const early = await readBehind(
    answersItself,
    answering(silent).invocation,
    7
  );
  assert.equal(early.exit, undefined);
  const late = await readBehind(answersItself, answering(silent).invocation, 8);
  assert.deepEqual(late.exit, Exit.succeed(silent));
});

test("a handler that answers itself never asks a second time, so an answer after the wait changes nothing", async () => {
  // Every half second from the start on: the engine would know it with the question after the last.
  const slow = answering(...Array.from({ length: 16 }, () => silent), settled);
  const { callers, exit } = await readBehind(answersItself, slow.invocation, 8);
  assert.deepEqual(exit, Exit.succeed(silent));
  assert.deepEqual(callers, { unrecognised: "unanswered" });
  assert.equal(slow.asked(), 16);
});

test("whatever waits for the caller after that wait has its answer at once", async () => {
  const { exit } = await readBehind(
    answersItself,
    answering(silent).invocation,
    8,
    settledCaller
  );
  assert.deepEqual(exit, Exit.succeed(silent));
});

test("only a function that acts on who calls it, and is not its app's alone, answers for itself", () => {
  const { callerBound: _bound, ...plain } = tell;
  assert.throws(
    () => defineFunction({ ...plain, answersUnnamed: true }),
    /needs callerBound: true/u
  );
  assert.throws(
    () => defineFunction({ ...tell, answersUnnamed: true, callers: "app" }),
    /drop answersUnnamed/u
  );
});

test("an answer is not asked for again", () => {
  for (const recognition of ["recognised", "elsewhere", "console"] as const) {
    const { asked, invocation } = answering({ name: "billing", recognition });
    assert.equal(
      Effect.runSync(
        settledCaller.pipe(
          Effect.provideService(CurrentInvocation, invocation),
          Effect.provideService(CallerWait, Duration.infinity)
        )
      ).recognition,
      recognition
    );
    assert.equal(asked(), 1);
  }
});

test("a caller known by its connection alone is a name like any other", () => {
  const { invocation } = answering(
    { name: undefined, recognition: "unidentified" },
    settled
  );
  const early = { ...invocation, unnamed: Effect.succeed(settled) };
  assert.equal(read(early).name, "billing");
  assert.equal(allows(early), false);
});

test("a first question that gets no answer counts for the wait too", async () => {
  const { invocation } = answering(nameless);
  const mute = { ...invocation, unnamed: Effect.never };
  const early = await settledAfter(mute, 2);
  assert.equal(early.found, undefined);
  const late = await settledAfter(mute, 3);
  assert.deepEqual(late.found, nameless);
});
