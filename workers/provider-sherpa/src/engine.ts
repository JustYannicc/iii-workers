// The bridge to sherpa-onnx: one Python process (python/run.py) answering one JSON request per
// line, by id, in any order. It starts on first use and again after it stopped; a request in
// flight when it stops fails as engine_unavailable, and the next one starts it again.
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

import { Context, Effect, Layer, Option, Schema, Semaphore } from "effect";

import { SherpaFailed } from "./contracts.ts";
import type { Reason } from "./contracts.ts";
import { RUN } from "./machine.ts";
import type { Machine } from "./machine.ts";

/** What one operation of python/run.py is given: JSON, as it is sent. */
export type EngineArgs = Schema.JsonObject;

/** The first start imports sherpa-onnx and numpy, which a cold disk makes slow. */
const READY_MS = 60_000;

export class Engine extends Context.Service<
  Engine,
  {
    /** Run one operation of python/run.py: speak, transcribe, follow, unpack or forget (a no-op while none runs). */
    readonly run: (
      op: "speak" | "transcribe" | "follow" | "unpack" | "forget",
      args: EngineArgs,
      model: string | null
    ) => Effect.Effect<unknown, SherpaFailed>;
  }
>()("provider-sherpa/Engine") {}

const Ready = Schema.Struct({ ready: Schema.Literal(true) });
const Envelope = Schema.Struct({ id: Schema.Int });

/** A line python/run.py wrote, as JSON; none when it is not JSON. */
const parse = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** An answer to one request, or why the process stopped before giving it. */
type Reply = Error | typeof Envelope.Type;

interface Running {
  readonly child: ChildProcessWithoutNullStreams;
  readonly pending: Map<number, (reply: Reply) => void>;
  next: number;
  exited: string | undefined;
}

const Answer = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), result: Schema.Unknown }),
  Schema.Struct({
    failure: Schema.Struct({ kind: Schema.String, message: Schema.String }),
    ok: Schema.Literal(false),
  }),
]);

const failed = (reason: Reason, message: string, model: string | null) =>
  new SherpaFailed({ message, model, reason });

/** Any other failure of an operation. */
const OTHERWISE = {
  follow: "transcription_failed",
  forget: "engine_unavailable",
  speak: "synthesis_failed",
  transcribe: "transcription_failed",
  unpack: "unpack_failed",
} as const satisfies Record<string, Reason>;

/** What python/run.py's failure kinds mean to a caller. */
const REASONS = new Map<string, Reason>([
  ["bad_audio", "invalid_audio"],
  ["bad_voice", "unknown_voice"],
  ["no_audio", "synthesis_failed"],
  ["not_installed", "not_installed"],
]);

const start = (machine: Machine) =>
  Effect.callback<Running, SherpaFailed>((resume) => {
    const [command = "python3", ...rest] = machine.python;
    const child = spawn(command, [...rest, "-I", RUN], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const running: Running = {
      child,
      exited: undefined,
      next: 1,
      pending: new Map(),
    };
    let ready = false;
    const end = (reason: string) => {
      if (running.exited !== undefined) {
        return;
      }
      running.exited = reason;
      clearTimeout(timer);
      if (!ready) {
        resume(Effect.fail(failed("engine_unavailable", reason, null)));
      }
      for (const answer of running.pending.values()) {
        answer(new Error(reason));
      }
      running.pending.clear();
    };
    const timer = setTimeout(() => {
      child.kill();
      end("sherpa-onnx did not start within a minute");
    }, READY_MS);
    // Its diagnostics go to the worker's output, never onto a wide event: they can quote text.
    child.stderr.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
    });
    child.stdin.on("error", () => {
      end("the sherpa-onnx process stopped taking requests");
    });
    child.on("error", (problem: NodeJS.ErrnoException) => {
      end(
        problem.code === "ENOENT"
          ? `${command} was not found: run pnpm --filter provider-sherpa python, or set SHERPA_PYTHON`
          : `the sherpa-onnx process could not start (${problem.code ?? "error"})`
      );
    });
    // close, not exit: an answer still in the pipe when the process ends is read first.
    child.on("close", (code) => {
      end(
        `the sherpa-onnx process stopped (exit ${code ?? "by a signal"}); check that SHERPA_PYTHON has python/requirements.txt installed`
      );
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      const reply = Option.getOrUndefined(parse(line));
      if (!ready) {
        if (Schema.is(Ready)(reply)) {
          ready = true;
          clearTimeout(timer);
          resume(Effect.succeed(running));
        } else {
          child.kill();
          end("the sherpa-onnx process did not say it was ready");
        }
        return;
      }
      if (Schema.is(Envelope)(reply)) {
        const answer = running.pending.get(reply.id);
        running.pending.delete(reply.id);
        answer?.(reply);
      } else {
        child.kill();
        end(
          "the sherpa-onnx process answered with something other than an answer"
        );
      }
    });
    return Effect.sync(() => {
      clearTimeout(timer);
      if (!ready) {
        child.kill();
      }
    });
  });

const send = (
  running: Running,
  op: keyof typeof OTHERWISE,
  args: EngineArgs,
  model: string | null
) =>
  Effect.callback<unknown, SherpaFailed>((resume) => {
    if (running.exited !== undefined) {
      resume(Effect.fail(failed("engine_unavailable", running.exited, model)));
      return Effect.void;
    }
    const id = running.next;
    running.next += 1;
    running.pending.set(id, (reply) => {
      if (reply instanceof Error) {
        resume(Effect.fail(failed("engine_unavailable", reply.message, model)));
        return;
      }
      if (!Schema.is(Answer)(reply)) {
        resume(
          Effect.fail(
            failed(
              "engine_unavailable",
              "the sherpa-onnx process answered badly",
              model
            )
          )
        );
        return;
      }
      resume(
        reply.ok
          ? Effect.succeed(reply.result)
          : Effect.fail(
              failed(
                REASONS.get(reply.failure.kind) ?? OTHERWISE[op],
                reply.failure.message,
                model
              )
            )
      );
    });
    running.child.stdin.write(`${JSON.stringify({ args, id, op })}\n`);
    // Interrupted: a late answer is dropped, and what the request still waits to do is not done.
    return Effect.sync(() => {
      running.pending.delete(id);
      if (running.exited === undefined) {
        running.child.stdin.write(`${JSON.stringify({ id, op: "cancel" })}\n`);
      }
    });
  });

/** The bridge for `machine`; the process stops with the layer's scope. */
export const engineLive = (machine: Machine) =>
  Layer.effect(
    Engine,
    Effect.gen(function* makeEngine() {
      let running: Running | undefined;
      const starting = yield* Semaphore.make(1);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          running?.child.kill();
        })
      );
      const current = starting.withPermits(1)(
        Effect.suspend(() =>
          running !== undefined && running.exited === undefined
            ? Effect.succeed(running)
            : start(machine).pipe(
                Effect.tap((started) =>
                  Effect.sync(() => {
                    running = started;
                  })
                )
              )
        )
      );
      return {
        run: (op, args, model) =>
          // Nothing is loaded in a process that is not running: forgetting starts none.
          op === "forget" &&
          (running === undefined || running.exited !== undefined)
            ? Effect.succeed({ dropped: 0 })
            : current.pipe(
                Effect.flatMap((live) => send(live, op, args, model)),
                Effect.mapError((failure) =>
                  failure.model === null && model !== null
                    ? failed(failure.reason, failure.message, model)
                    : failure
                )
              ),
      };
    })
  );
