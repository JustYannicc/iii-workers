// The media tools (yt-dlp, ffmpeg, whisper.cpp) as programs in a container: one container per
// job, with no network, beside a container of the job's own guard, both started for it and
// removed with it, with nothing of the host mounted. The worker passes arguments in and reads text
// out; a file crosses only by `podman cp`, one at a time, into or out of the container's /work.
// Written for Podman's command line; argv.ts has every argument list.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

import { Context, Effect, Layer, Semaphore } from "effect";
import type { Scope } from "effect";

import {
  execArgv,
  forwardArgv,
  guardArgv,
  guardName,
  guardRunArgv,
  removeArgv,
  runArgv,
} from "./argv.ts";
import { Host } from "./host.ts";
import { guardNetwork } from "./network.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { Trouble } from "./trouble.ts";

/** How one program ended. `ok` is exit code 0 within its time. */
export interface Ran {
  readonly ok: boolean;
  readonly stdout: string;
  /** Its exit code; null when it was ended by a signal or never started. */
  readonly code: number | null;
  /** True when it was ended for running past its time. */
  readonly timedOut: boolean;
  /** The last line it wrote to standard error, or how it was ended. */
  readonly says: string;
  readonly ms: number;
}

export interface RunOptions {
  readonly seconds: number;
  /** Standard output beyond this many bytes is dropped. Default 64 MiB. */
  readonly maxBytes?: number;
}

/** One container for the length of a scope. */
export interface Session {
  readonly run: (
    program: string,
    args: readonly string[],
    options: RunOptions
  ) => Effect.Effect<Ran>;
  /** Copy a file of the host into the container, or out of it; `inside` is a path in it. */
  readonly copy: (
    direction: "in" | "out",
    hostPath: string,
    inside: string,
    seconds: number
  ) => Effect.Effect<Ran>;
}

export class Tools extends Context.Service<
  Tools,
  {
    /**
     * Start a job's two containers; both are removed when the scope closes. Waits for a free slot
     * first. The tools' container has no network: every program in it reaches out only through
     * the job's guard, which refuses private addresses unless `allowPrivate` (the host allows
     * them, and the job is not strict).
     */
    readonly session: (
      allowPrivate: boolean
    ) => Effect.Effect<Session, Trouble, Scope.Scope>;
    /** Whether the container program and the image are there. */
    readonly check: Effect.Effect<{
      readonly ready: boolean;
      readonly note: string;
    }>;
  }
>()("media/Tools") {}

const STOPPING =
  "it was cut short because the media worker is being stopped. Call again: the job starts over";

const overTime = (seconds: number) =>
  `It did not finish within ${seconds} seconds.`;

const lastLine = (text: string) =>
  (text.trim().split("\n").pop() ?? "")
    .replace(/^ERROR:\s*/u, "")
    .slice(0, 400);

/** Run one host program to its end. Interrupting the Effect kills it. */
export const execute = (
  command: string,
  args: readonly string[],
  options: RunOptions
): Effect.Effect<Ran> =>
  Effect.callback<Ran>((resume) => {
    const started = Date.now();
    const limit = options.maxBytes ?? 64 * 1024 * 1024;
    const out: Buffer[] = [];
    let size = 0;
    let err = "";
    let ended = false;
    const child = spawn(command, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const finish = (
      ok: boolean,
      says: string,
      code: number | null = null,
      timedOut = false
    ) => {
      if (ended) {
        return;
      }
      ended = true;
      clearTimeout(timer);
      resume(
        Effect.succeed({
          code,
          ms: Date.now() - started,
          ok,
          says,
          stdout: Buffer.concat(out).toString("utf-8"),
          timedOut,
        })
      );
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(false, overTime(options.seconds), null, true);
    }, options.seconds * 1000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (size < limit) {
        out.push(chunk);
        size += chunk.length;
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      // Only the end of it is ever read.
      err = (err + chunk.toString("utf-8")).slice(-4000);
    });
    child.on("error", (error) => {
      finish(false, error.message);
    });
    child.on("close", (code) => {
      finish(
        code === 0,
        code === 0 ? "" : lastLine(err) || `exit code ${code}`,
        code
      );
    });
    return Effect.sync(() => {
      ended = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
    });
  });

/** What runs one host program: `execute`, or a test's stand-in. */
export type Executor = (
  command: string,
  args: readonly string[],
  options: RunOptions
) => Effect.Effect<Ran>;

// `timeout --signal=KILL` ends a program with this exit code.
const KILLED = 137;

const unavailable = (message: string) =>
  new Trouble({ message, reason: "unavailable" });

/** The tools, running each host program through `run`. */
const makeTools = (run: Executor) =>
  Effect.gen(function* buildTools() {
    const host = yield* Host;
    const services = yield* Effect.context<CurrentSettings>();
    const currentSettings = Effect.provide(settings.get, services);
    // Each job may use `cpus` cores for minutes; more at once only slows all of them.
    const slots = yield* Semaphore.make(host.concurrency);
    const command = host.containerCommand;

    // Whoever stops the worker stops the programs it started, in the same moment: a program
    // that fails from then on failed because of the stop, whatever it printed last.
    let stopping = false;
    const onStop = () => {
      stopping = true;
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        process.on("SIGTERM", onStop);
        process.on("SIGINT", onStop);
      }),
      () =>
        Effect.sync(() => {
          process.off("SIGTERM", onStop);
          process.off("SIGINT", onStop);
        })
    );

    const check = Effect.gen(function* checkTools() {
      const network = guardNetwork(host.containerArgs);
      if (!network.ok) {
        return { note: network.why, ready: false };
      }
      const version = yield* run(command, ["--version"], { seconds: 15 });
      if (!version.ok) {
        return {
          note: `The container program "${command}" does not run on the media worker's host (MEDIA_CONTAINER_COMMAND): ${version.says}`,
          ready: false,
        };
      }
      const image = yield* run(
        command,
        ["image", "inspect", "--format", "{{.Id}}", host.mediaImage],
        { seconds: 15 }
      );
      return image.ok
        ? {
            note: `${version.stdout.trim()}, image ${host.mediaImage}`,
            ready: true,
          }
        : {
            note: `The image ${host.mediaImage} is not built on the media worker's host. Build it from the container folder the worker ships with: ${command} build -t ${host.mediaImage} <the worker's folder>/container.`,
            ready: false,
          };
    });

    // Runs a program's three steps (copy it in, start it, wait until it says it listens), stopping
    // at the first that fails.
    const bringUp = (steps: {
      readonly copy: readonly string[];
      readonly start: readonly string[];
      readonly wait: readonly string[];
    }) =>
      Effect.gen(function* upTo() {
        for (const step of [steps.copy, steps.start, steps.wait]) {
          const done = yield* run(command, step, { seconds: 30 });
          if (!done.ok) {
            return done;
          }
        }
        return { ...steps, ok: true as const };
      });

    // A container that did not start: the container program or the image is missing, or it says why.
    const failed = (what: string, says: string) =>
      Effect.gen(function* notStarted() {
        const state = yield* check;
        return yield* unavailable(
          state.ready ? `${what} did not start: ${says}` : state.note
        );
      });

    const session = (allowPrivate: boolean) =>
      Effect.gen(function* startSession() {
        const network = guardNetwork(host.containerArgs);
        if (!network.ok) {
          return yield* unavailable(network.why);
        }
        // Waiting for a slot can be interrupted: a job that runs out of time while queued ends.
        yield* Semaphore.takeScoped(slots, 1);
        const current = yield* currentSettings;
        const name = `media-${randomUUID().slice(0, 12)}`;
        const plan = {
          cpus: current.cpus,
          guardNetwork: network.value,
          image: host.mediaImage,
          memoryGb: current.memoryGb,
          name,
          seconds: Math.ceil(current.timeoutMinutes * 60),
        };
        // Registered before each container starts, so one that started as the job was interrupted
        // is removed too, the tools' first (finalizers run last to first), then the guard's with
        // its volume. Removing a container that is not there does nothing.
        yield* Effect.addFinalizer(() =>
          run(command, removeArgv(guardName(name)), { seconds: 30 })
        );
        yield* Effect.addFinalizer(() =>
          run(command, removeArgv(name), { seconds: 30 })
        );
        const guardStarted = yield* run(command, guardRunArgv(plan), {
          seconds: 120,
        });
        if (!guardStarted.ok) {
          return yield* failed(
            "The media tools' link guard container",
            guardStarted.says
          );
        }
        // The guard first, then the tools' container and its forwarder: no tool runs until the
        // way out answers, and the tools' container has no other.
        const guarded = yield* bringUp(guardArgv(name, allowPrivate));
        if (!guarded.ok) {
          return yield* unavailable(
            `The media tools' link guard did not start: ${guarded.says}`
          );
        }
        const started = yield* run(command, runArgv(plan), { seconds: 120 });
        if (!started.ok) {
          return yield* failed("The media tools' container", started.says);
        }
        const forwarded = yield* bringUp(forwardArgv(name));
        if (!forwarded.ok) {
          return yield* unavailable(
            `The media tools' way to their link guard did not start: ${forwarded.says}`
          );
        }
        const inside: Session = {
          copy: (direction, hostPath, path, limit) =>
            run(
              command,
              direction === "in"
                ? ["cp", hostPath, `${name}:${path}`]
                : ["cp", `${name}:${path}`, hostPath],
              { seconds: limit }
            ).pipe(
              Effect.map((ran) =>
                !ran.ok && stopping ? { ...ran, says: STOPPING } : ran
              )
            ),
          // The time limit is enforced inside the container as well: ending `podman exec` out
          // here would leave the program running in there.
          run: (program, args, options) =>
            run(command, execArgv(name, program, args, options.seconds), {
              ...options,
              seconds: options.seconds + 15,
            }).pipe(
              Effect.map((ran) => {
                if (!ran.ok && stopping) {
                  return { ...ran, says: STOPPING };
                }
                return ran.code === KILLED
                  ? { ...ran, says: overTime(options.seconds), timedOut: true }
                  : ran;
              })
            ),
        };
        return inside;
      });

    return { check, session };
  });

export const toolsLive = Layer.effect(Tools, makeTools(execute));

/** The tools on a stand-in executor, for tests of what the worker asks the container program. */
export const toolsWith = (run: Executor) => Layer.effect(Tools, makeTools(run));
