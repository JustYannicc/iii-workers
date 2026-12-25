// Which connection is the worker a function answers, over a stand-in for the engine's
// `engine::workers::info`: whom it names, how often it is asked, and what is remembered.
import assert from "node:assert/strict";

import { Clock, ConfigProvider, Effect, Layer } from "effect";
import { CallFailed, CurrentInvocation, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { Callers, callersLayer } from "../src/callers.ts";
import { infoOver, WORKERS_INFO } from "./support/engine-workers.ts";
import type { Connected } from "./support/engine-workers.ts";

const SECRETS = { id: "conn-1", name: "secrets", namespace: "default", pid: 1 };
const OTHER = {
  id: "conn-2",
  name: "llm-router",
  namespace: "default",
  pid: 1,
};
const FAR = { id: "conn-3", name: "secrets", namespace: "elsewhere", pid: 1 };

const away = new CallFailed({
  code: "TIMEOUT",
  functionId: WORKERS_INFO,
  message: "timed out",
});

/** An engine whose workers the test changes, and the questions it was asked. */
interface Engine {
  /** Answers instead of the workers, when set. */
  answer?: Effect.Effect<unknown, CallFailed> | undefined;
  readonly asked: unknown[];
  connected: readonly Connected[];
}

const engine = (...connected: readonly Connected[]): Engine => ({
  asked: [],
  connected,
});

const run = async <A, E>(
  over: Engine,
  effect: Effect.Effect<A, E, Callers | IIIWorker>,
  env: Readonly<Record<string, string>> = {}
) =>
  await Effect.runPromise(
    effect.pipe(
      Effect.provide(
        Layer.mergeAll(
          callersLayer.pipe(
            Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))
          ),
          testLayer({
            intercept: ({ functionId, payload }, proceed) => {
              if (functionId !== WORKERS_INFO) {
                return proceed;
              }
              over.asked.push(payload);
              // Yields first, as a call that leaves the process does.
              return Effect.yieldNow.pipe(
                Effect.andThen(over.answer ?? infoOver(over.connected, payload))
              );
            },
          })
        )
      )
    )
  );

/** Whether a call from connection `id` is the worker of that name, as a handler asks it. */
const isWorker = (name: string, id: string | undefined) =>
  Callers.pipe(
    Effect.flatMap((callers) => callers.isWorker(name)),
    Effect.provideService(CurrentInvocation, {
      caller: undefined,
      connection: id,
      functionId: "onepassword::secrets::get",
      invocationId: "i-1",
      within: undefined,
    })
  );

const isSecrets = (id: string | undefined) => isWorker("secrets", id);

/** The same connection calling so many times at the same moment. */
const atOnce = (id: string, times: number) =>
  Effect.forEach(
    Array.from({ length: times }, () => id),
    isSecrets,
    { concurrency: "unbounded" }
  );

test("only the connection that holds the name in this worker's namespace is that worker", async () => {
  const over = engine(SECRETS, OTHER, FAR);
  const answers = await run(
    over,
    Effect.forEach(
      [SECRETS.id, OTHER.id, FAR.id, "conn-gone", "", undefined],
      isSecrets
    )
  );
  assert.deepEqual(answers, [true, false, false, false, false, false]);
  // Only ever about the accepted worker, once more before each refusal, and never for a call
  // without an id.
  assert.equal(over.asked.length, 7);
  for (const asked of over.asked) {
    assert.deepEqual(asked, { name: "secrets", namespace: "default" });
  }
});

test("a worker in a namespace of its own asks there", async () => {
  const answers = await run(
    engine(SECRETS, FAR),
    Effect.forEach([SECRETS.id, FAR.id], isSecrets),
    { III_NAMESPACE: " elsewhere " }
  );
  assert.deepEqual(answers, [false, true]);
});

test("an engine that reports no namespace is taken at its word, one that reports another is not", async () => {
  const over = engine();
  over.answer = Effect.succeed({ worker: { id: "conn-1", pid: 1 } });
  assert.equal(await run(over, isSecrets("conn-1")), true);
  over.answer = Effect.succeed({
    worker: { id: "conn-1", namespace: null, pid: 1 },
  });
  assert.equal(await run(over, isSecrets("conn-1")), true);
  over.answer = Effect.succeed({ worker: FAR });
  assert.equal(await run(over, isSecrets(FAR.id)), false);
});

test("no worker of that name is a no; an engine that cannot be asked is a failure, asked again at once", async () => {
  const over = engine(OTHER);
  assert.equal(await run(over, isSecrets("conn-1")), false);
  over.asked.length = 0;
  over.answer = Effect.fail(away);
  await run(
    over,
    Effect.gen(function* twice() {
      assert.equal(yield* Effect.flip(isSecrets("conn-1")), away);
      over.answer = undefined;
      over.connected = [SECRETS];
      assert.equal(yield* isSecrets("conn-1"), true);
    })
  );
  assert.equal(over.asked.length, 2);
});

test("a worker that reconnects is accepted at its first call, and its old connection no longer", async () => {
  const over = engine(SECRETS);
  await run(
    over,
    Effect.gen(function* reconnect() {
      assert.equal(yield* isSecrets("conn-1"), true);
      over.connected = [{ ...SECRETS, id: "conn-9" }];
      assert.equal(yield* isSecrets("conn-9"), true);
      assert.equal(yield* isSecrets("conn-1"), false);
      assert.equal(yield* isSecrets("conn-9"), true);
    })
  );
});

test("a connection is forgotten once an answer names nobody", async () => {
  const over = engine(SECRETS);
  await run(
    over,
    Effect.gen(function* leaves() {
      assert.equal(yield* isSecrets("conn-1"), true);
      over.connected = [];
      assert.equal(yield* isSecrets("conn-2"), false);
      assert.equal(yield* isSecrets("conn-1"), false);
    })
  );
});

test("an answer about the other accepted name forgets the connection remembered before", async () => {
  const over = engine(SECRETS, { ...OTHER, name: "browser" });
  await run(
    over,
    Effect.gen(function* both() {
      assert.equal(yield* isSecrets("conn-1"), true);
      // Accepted under one name only.
      assert.equal(yield* isWorker("browser", "conn-1"), false);
      assert.equal(yield* isWorker("browser", "conn-2"), true);
      // It gave its name up while it stayed connected.
      over.connected = [];
      assert.equal(yield* isSecrets("conn-1"), false);
    })
  );
});

test("a connection that reports no process id is not that worker, whatever its name", async () => {
  const over = engine({ id: "conn-1", name: "secrets", namespace: "default" });
  assert.equal(await run(over, isSecrets("conn-1")), false);
});

test("a worker that starts again is accepted at its first call while the engine still has its old connection", async () => {
  const next = { ...SECRETS, id: "conn-9" };
  const over = engine(next);
  // The engine names the connection it had for 30 ms more.
  let gone = Number.POSITIVE_INFINITY;
  over.answer = Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      gone = Math.min(gone, now + 30);
      return { worker: now < gone ? SECRETS : next };
    })
  );
  assert.equal(await run(over, isSecrets("conn-9")), true);
  assert.equal(over.asked.length, 2);
});

test("a connection the engine no longer names is forgotten at its first answer, whatever the second", async () => {
  const over = engine(SECRETS);
  await run(
    over,
    Effect.gen(function* replaced() {
      assert.equal(yield* isSecrets("conn-1"), true);
      over.asked.length = 0;
      over.answer = Effect.suspend(() =>
        over.asked.length === 1
          ? Effect.succeed({ worker: { ...SECRETS, id: "conn-9" } })
          : Effect.fail(away)
      );
      assert.equal(yield* Effect.flip(isSecrets("conn-7")), away);
      over.answer = undefined;
      over.connected = [{ ...SECRETS, id: "conn-9" }];
      assert.equal(yield* isSecrets("conn-1"), false);
    })
  );
});

test("a connection refused before the engine knew its name is accepted at its next call", async () => {
  const over = engine();
  await run(
    over,
    Effect.gen(function* early() {
      assert.equal(yield* isSecrets("conn-1"), false);
      over.connected = [SECRETS];
      assert.equal(yield* isSecrets("conn-1"), true);
    })
  );
});

test("an accepted connection is asked about once, a refused one with one question open at a time", async () => {
  const over = engine(SECRETS);
  await run(
    over,
    Effect.gen(function* often() {
      yield* atOnce("conn-1", 20);
      yield* atOnce("conn-1", 20);
      assert.equal(over.asked.length, 1);
      // Asked, and once more: two questions for twenty calls.
      yield* atOnce("conn-2", 20);
      assert.equal(over.asked.length, 3);
    })
  );
});
