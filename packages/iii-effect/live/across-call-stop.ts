// Section 6 of the across-call proof: start live/across-call-stopping.ts as a worker of its own,
// call it, stop it mid-call with SIGTERM within and past its grace and with SIGKILL, and check what
// the caller got.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import path from "node:path";

import { Cause, Effect, Exit, Fiber } from "effect";

import { CallFailed, call } from "../src/index.ts";
import { check, functionsInfo, poll, remote } from "./across-call-engine.ts";
import { describe, outcomeOf, WORKER } from "./across-call-functions.ts";
import { slowOf } from "./across-call-stopping.ts";

/** Start the stopping worker, call it, signal it mid-call, and return what the caller got. */
const stopMidCall = (mode: "finish" | "cut" | "kill") =>
  Effect.gen(function* stopWorkerMidCall() {
    const name = `${WORKER}-stop-${mode}`;
    const slow = slowOf(name);
    const lines: string[] = [];
    const child = yield* Effect.acquireRelease(
      Effect.sync(() =>
        spawn(
          process.execPath,
          [
            path.join(import.meta.dirname, "across-call-stopping.ts"),
            name,
            mode === "finish" ? "5000" : "100",
          ],
          { env: { ...process.env, OTEL_ENABLED: "false" }, stdio: "pipe" }
        )
      ),
      (spawned: ChildProcess) =>
        Effect.sync(() => {
          if (spawned.exitCode === null && spawned.signalCode === null) {
            spawned.kill("SIGKILL");
          }
        })
    );
    child.stdout?.on("data", (chunk: Buffer) => {
      lines.push(
        ...chunk
          .toString()
          .split("\n")
          .filter((line) => line !== "")
      );
    });
    const exited = Effect.callback<number | string | null>((resume) => {
      // A process killed by a signal has no exit code, only its signal.
      if (child.exitCode !== null || child.signalCode !== null) {
        resume(Effect.succeed(child.exitCode ?? child.signalCode));
        return;
      }
      child.once("exit", (code, signal) => {
        resume(Effect.succeed(code ?? signal));
      });
    });
    yield* poll(
      Effect.exit(call(functionsInfo, { function_id: slow.id })),
      Exit.isSuccess
    );
    const caller = yield* Effect.forkChild(
      Effect.exit(
        call(slow, { millis: mode === "finish" ? 800 : 20_000 }, remote)
      )
    );
    yield* poll(
      Effect.sync(() => lines),
      (now) => now.includes("started")
    );
    child.kill(mode === "kill" ? "SIGKILL" : "SIGTERM");
    const exit = yield* Fiber.join(caller);
    const code = yield* exited;
    const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    console.log(
      `  ${mode}: caller ${outcomeOf(exit)}; worker printed ${lines.filter((line) => line === "started" || line.startsWith("finalizer")).join(", ")}; exit ${String(code)}`
    );
    return { code, error, exit, lines };
  }).pipe(Effect.scoped);

export const stopping = Effect.gen(function* stopping() {
  console.log("\n6. A worker stopped mid-call under runMain.");
  const finish = yield* stopMidCall("finish");
  check(
    "SIGTERM within the grace: the caller gets the result, the finalizer saw success, exit 0",
    Exit.isSuccess(finish.exit) &&
      finish.lines.includes("finalizer success") &&
      finish.code === 0
  );
  const cut = yield* stopMidCall("cut");
  check(
    "SIGTERM past the grace: CallFailed interrupted, the finalizer saw an interruption, exit 0",
    cut.error instanceof CallFailed &&
      cut.error.code === "interrupted" &&
      cut.lines.includes("finalizer interrupted") &&
      cut.code === 0
  );
  const kill = yield* stopMidCall("kill");
  check(
    "SIGKILL: the caller gets CallFailed invocation_stopped from the engine",
    kill.error instanceof CallFailed &&
      kill.error.code === "invocation_stopped",
    describe(kill.error)
  );
});
