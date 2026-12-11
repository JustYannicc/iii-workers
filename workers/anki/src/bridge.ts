// The bridge to Anki's own library: one Python process (python/run.py) that holds the collection
// open and answers one JSON request per line. Requests go one at a time, so the collection has a
// single writer. The process starts on first use and again after it stopped, or when the folder
// or the Python command changed; the sync account is handed over again when it changed.
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import type { IIIWorker } from "iii-effect";

import { Activity } from "./activity.ts";
import {
  AnkiFailure,
  NotSetUp,
  RuntimeUnavailable,
} from "./contract/failures.ts";
import type { Failure } from "./contract/failures.ts";
import { machine, pythonCommand, readAccount } from "./machine.ts";
import type { AccountRead, Machine } from "./machine.ts";

const RUN = fileURLToPath(new URL("../python/run.py", import.meta.url));
/** The first start may fetch Anki's library (uv), which takes a while on a slow line. */
const READY_MS = 300_000;

export interface Answer {
  readonly result: unknown;
  /** Whether the request changed the collection. */
  readonly wrote: boolean;
}

export class Bridge extends Context.Service<
  Bridge,
  {
    /** Runs one operation of python/bridge/main.py's table. */
    readonly run: (op: string, args: unknown) => Effect.Effect<Answer, Failure>;
    /** The sync account is asked for again before the next request (after a refused sign-in). */
    readonly forgetAccount: Effect.Effect<void>;
  }
>()("anki/Bridge") {}

interface Running {
  readonly child: ChildProcessWithoutNullStreams;
  readonly key: string;
  /** Requests sent and not answered yet, by id. A late answer to an abandoned request is dropped. */
  readonly pending: Map<number, (reply: unknown) => void>;
  next: number;
  exited: string | undefined;
  configured: string | undefined;
}

const decodeFailure = Schema.decodeUnknownEffect(
  Schema.toCodecJson(AnkiFailure)
);

const unavailable = (reason: string) => new RuntimeUnavailable({ reason });

const Ready = Schema.Struct({ ready: Schema.Literal(true) });
const Envelope = Schema.Struct({ id: Schema.Int });
const parse = (line: string): unknown => {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
};

const start = (current: Machine, key: string) =>
  Effect.callback<Running, RuntimeUnavailable>((resume) => {
    const [command, args] = pythonCommand(current.python, ["-I", RUN]);
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    const running: Running = {
      child,
      configured: undefined,
      exited: undefined,
      key,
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
        resume(Effect.fail(unavailable(reason)));
      }
      for (const answer of running.pending.values()) {
        answer(new Error(reason));
      }
      running.pending.clear();
    };
    const timer = setTimeout(() => {
      child.kill();
      end("Anki's library did not start within 5 minutes");
    }, READY_MS);
    // Its own diagnostics go to the worker's output, never onto a wide event: they can quote cards.
    child.stderr.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
    });
    child.stdin.on("error", () => {
      end("the bridge stopped taking requests");
    });
    child.on("error", (problem: NodeJS.ErrnoException) => {
      end(
        problem.code === "ENOENT"
          ? `${command} was not found: install it, or set ANKI_PYTHON in the worker's environment`
          : `the bridge could not start (${problem.code ?? "error"})`
      );
    });
    // close, not exit: an answer still in the pipe when the process ends is read first.
    child.on("close", (code) => {
      end(
        `the bridge stopped (exit ${code ?? "by a signal"}); check that the python setting starts a Python with the anki package`
      );
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      const reply = parse(line);
      if (!ready) {
        if (Schema.is(Ready)(reply)) {
          ready = true;
          clearTimeout(timer);
          resume(Effect.succeed(running));
        } else {
          child.kill();
          end("the bridge did not say it was ready");
        }
        return;
      }
      if (Schema.is(Envelope)(reply)) {
        const answer = running.pending.get(reply.id);
        running.pending.delete(reply.id);
        answer?.(reply);
      } else {
        // Something that is not an answer: the protocol is broken, and a request would wait forever.
        child.kill();
        end("the bridge answered with something other than an answer");
      }
    });
    // Interrupted while starting: nothing else will ever stop this process.
    return Effect.sync(() => {
      clearTimeout(timer);
      if (!ready) {
        child.kill();
      }
    });
  });

const send = (running: Running, op: string, args: unknown) =>
  Effect.callback<unknown, RuntimeUnavailable>((resume) => {
    if (running.exited !== undefined) {
      resume(Effect.fail(unavailable(running.exited)));
      return Effect.void;
    }
    const id = running.next;
    running.next += 1;
    running.pending.set(id, (reply) => {
      resume(
        reply instanceof Error
          ? Effect.fail(unavailable(reply.message))
          : Effect.succeed(reply)
      );
    });
    running.child.stdin.write(`${JSON.stringify({ args, id, op })}\n`);
    // Interrupted: forget the request, so its answer is dropped instead of reaching the next one.
    return Effect.sync(() => {
      running.pending.delete(id);
    });
  });

const interpret = (reply: unknown): Effect.Effect<Answer, Failure> => {
  const answer = (reply ?? {}) as {
    ok?: boolean;
    result?: unknown;
    failure?: { _tag?: unknown };
    defect?: string;
    wrote?: boolean;
  };
  if (answer.ok === true) {
    return Effect.succeed({
      result: answer.result,
      wrote: answer.wrote === true,
    });
  }
  if (answer.failure !== undefined) {
    const tag = String(answer.failure._tag);
    return decodeFailure(answer.failure).pipe(
      Effect.catch(() =>
        Effect.die(
          new Error(`anki bridge: a failure the contracts lack (${tag})`)
        )
      ),
      Effect.flatMap((failure) => Effect.fail(failure))
    );
  }
  return Effect.die(new Error(`anki bridge: ${answer.defect ?? "no answer"}`));
};

/** Ends the process and waits for it to go, so a new one never opens the collection beside it. */
const stop = (running: Running) =>
  Effect.callback<undefined>((resume) => {
    const { child } = running;
    if (
      running.exited !== undefined ||
      child.exitCode !== null ||
      child.signalCode !== null
    ) {
      resume(Effect.succeed(undefined));
      return;
    }
    const killer = setTimeout(() => {
      running.child.kill();
    }, 10_000);
    running.child.once("exit", () => {
      clearTimeout(killer);
      resume(Effect.succeed(undefined));
    });
    running.child.stdin.end();
  });

/** The sync account as the bridge's configure takes it; the password goes no further. */
const accountArgs = (wanted: boolean, read: AccountRead) => {
  if (read.kind === "account") {
    const { endpoint, password, username } = read.account;
    return { endpoint, password, username, wanted };
  }
  return {
    endpoint: "",
    password: "",
    problem: read.kind === "problem" ? read.problem : null,
    username: "",
    wanted,
  };
};

/** How long a read of the account is used before the secret store is asked again. */
const ACCOUNT_MS = 60_000;

export const bridgeLive = Layer.effect(
  Bridge,
  Effect.gen(function* bridge() {
    const context = yield* Effect.context<IIIWorker>();
    const activity = yield* Activity;
    const lock = yield* Semaphore.make(1);
    let running: Running | undefined;

    yield* Effect.addFinalizer(() =>
      running === undefined ? Effect.void : stop(running)
    );

    let account:
      | { readonly at: number; readonly read: AccountRead }
      | undefined;

    const ready = Effect.gen(function* ready() {
      const current = machine();
      if (current.folder === "") {
        return yield* new NotSetUp({
          setting: "ANKI_FOLDER (the worker's environment)",
        });
      }
      const key = JSON.stringify([current.python, current.folder]);
      if (
        running !== undefined &&
        (running.exited !== undefined || running.key !== key)
      ) {
        yield* stop(running);
        running = undefined;
      }
      running ??= yield* start(current, key);
      // The account is read again every minute, so a changed secret (a new password, a server
      // that moved) reaches the next sync without a restart.
      if (account === undefined || Date.now() - account.at > ACCOUNT_MS) {
        account = { at: Date.now(), read: yield* readAccount(current.account) };
      }
      const { read } = account;
      const wanted = JSON.stringify([
        current.account,
        read.kind,
        read.kind === "account" ? read.account.fingerprint : null,
        read.kind === "problem" ? read.problem : null,
      ]);
      if (running.configured !== wanted) {
        const reply = yield* send(running, "configure", {
          folder: current.folder,
          sync: accountArgs(current.account !== "", read),
        });
        yield* interpret(reply);
        running.configured = wanted;
      }
      return running;
    });

    return {
      forgetAccount: Effect.sync(() => {
        account = undefined;
      }),
      run: (op, args) =>
        lock
          .withPermits(1)(
            Effect.gen(function* request() {
              const bridgeProcess = yield* ready;
              const reply = yield* send(bridgeProcess, op, args);
              // A write counts for the sync after writes even when the call then failed.
              if (
                typeof reply === "object" &&
                reply !== null &&
                "wrote" in reply &&
                reply.wrote === true
              ) {
                yield* activity.stamp("wrote");
              }
              return yield* interpret(reply);
            })
          )
          .pipe(Effect.provideContext(context)),
    };
  })
);
