// runMain as a process: how it ends, and with which exit code.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { test } from "node:test";

import { Cause, Effect, Exit, Fiber, Layer, PubSub, Stream } from "effect";
import { TestClock } from "effect/testing";

import { watchConnection } from "../src/connection.ts";
import { WorkerStopped } from "../src/errors.ts";
import { launch } from "../src/main.ts";
import { fakeSdk } from "./fake-sdk.ts";

const fixture = path.join(import.meta.dirname, "fixtures/run-main.ts");

const runProcess = async (mode: string, signal?: NodeJS.Signals) => {
  const child = spawn(process.execPath, [fixture, mode], { stdio: "pipe" });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.stdout.on("data", (chunk: Buffer) => {
    if (signal !== undefined && chunk.toString().includes("ready")) {
      child.kill(signal);
    }
  });
  await once(child, "exit");
  return { code: child.exitCode, stderr };
};

await test("a worker the engine refused fails its layer with WorkerStopped", async () => {
  const sdk = fakeSdk({
    fatal: () =>
      Object.assign(new Error("taken"), { code: "WORKER_NAMESPACE_CONFLICT" }),
  });
  const exit = await Effect.runPromiseExit(
    launch(Layer.effectDiscard(Effect.forkScoped(watchConnection(sdk.client))))
  );
  assert.ok(Exit.isFailure(exit));
  const error = Cause.squash(exit.cause);
  assert.ok(error instanceof WorkerStopped);
  assert.equal(error.message, "taken");
});

await test("a refusal code the SDK does not know says what to do about it", async () => {
  const sdk = fakeSdk({
    fatal: () =>
      Object.assign(new Error("new rule"), { code: "SOMETHING_NEW" }),
  });
  const exit = await Effect.runPromiseExit(
    launch(Layer.effectDiscard(Effect.forkScoped(watchConnection(sdk.client))))
  );
  assert.ok(Exit.isFailure(exit));
  const error = Cause.squash(exit.cause);
  assert.ok(error instanceof WorkerStopped);
  assert.equal(error.code, "SOMETHING_NEW");
  assert.match(error.message, /does not know; upgrade iii-sdk/u);
});

await test("each return of a lost connection is reported once; the first connection is not", async () => {
  let state = "connecting";
  const sdk = fakeSdk({ connection: () => state });
  const seen = await Effect.runPromise(
    Effect.gen(function* watchReconnects() {
      const reconnected = yield* PubSub.unbounded<undefined>();
      const counted = yield* Stream.fromPubSub(reconnected).pipe(
        Stream.take(2),
        Stream.runCount,
        Effect.forkChild
      );
      yield* Effect.forkChild(watchConnection(sdk.client, reconnected));
      for (const next of [
        "connected",
        "reconnecting",
        "connected",
        "disconnected",
        "connecting",
        "connected",
      ]) {
        yield* TestClock.adjust("1 second");
        state = next;
      }
      yield* TestClock.adjust("1 second");
      return yield* Fiber.join(counted);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(seen, 2);
});

await test("runMain exits 1 when the engine refuses the worker", async () => {
  const { code, stderr } = await runProcess("refused");
  assert.equal(code, 1);
  assert.match(
    stderr,
    /^WorkerStopped \(WORKER_NAMESPACE_CONFLICT\): worker name signalbox-test is taken/mu
  );
});

await test("runMain closes the worker and exits 0 on SIGTERM", async () => {
  const { code } = await runProcess("serve", "SIGTERM");
  assert.equal(code, 0);
});

await test("runMain closes the worker and exits 0 on SIGINT", async () => {
  const { code } = await runProcess("serve", "SIGINT");
  assert.equal(code, 0);
});
