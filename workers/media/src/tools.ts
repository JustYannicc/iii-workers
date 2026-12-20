// The media tools (yt-dlp, ffmpeg, whisper.cpp) as programs in a container: one container per
// job, started for it and removed with it, with nothing of the host mounted. The worker passes
// arguments in and reads text out; a file crosses only by `podman cp`, one at a time, into or
// out of the container's /work. Written for Podman's command line.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { Context, Effect, Layer, Semaphore } from "effect";
import type { Scope } from "effect";

import { PROXY_URL } from "../container/guard/proxy.ts";
import { Host } from "./host.ts";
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
     * Start a container; it is removed when the scope closes. Waits for a free slot first. Every
     * program in it reaches the network only through the guarded proxy, which refuses private
     * addresses unless `allowPrivate` (the host allows them, and the job is not strict).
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

// The guard's files ship beside the code: `container/guard`, from `dist/` in the bundle and from
// `src/` in this repository.
const GUARD = fileURLToPath(new URL("../container/guard", import.meta.url));
const INSIDE_GUARD = "/tmp/guard";
// Outside the folder copied in, so no file that came with it can say the guard listens.
const GUARD_READY = "/tmp/guard-ready";

// Every program in the container is told to go out through the guard; yt-dlp is also told so on
// its command line (programs.ts). No address is let past it: `no_proxy` is emptied, whatever the
// container was given, since ffmpeg and others obey it.
const PROXY_ENV = [
  ...[
    "http_proxy",
    "https_proxy",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
  ].map((variable) => `${variable}=${PROXY_URL}`),
  "no_proxy=",
  "NO_PROXY=",
].flatMap((assignment) => ["--env", assignment]);

/** What starts a job's container. */
export interface RunPlan {
  readonly name: string;
  readonly image: string;
  readonly memoryGb: number;
  readonly cpus: number;
  /** After this long the container ends by itself. */
  readonly seconds: number;
  /** MEDIA_CONTAINER_ARGS: the network, its DNS. */
  readonly containerArgs: readonly string[];
}

/** `podman run`'s arguments for a job's container. */
export const runArgv = (plan: RunPlan): string[] => [
  "run",
  "--detach",
  // The image is built on this host: a missing one fails here, never pulled from a registry
  // under that name.
  "--pull=never",
  "--rm",
  "--init",
  "--name",
  plan.name,
  "--label",
  "signalbox.media=job",
  "--cap-drop",
  "all",
  "--security-opt",
  "no-new-privileges",
  "--memory",
  `${plan.memoryGb}g`,
  "--cpus",
  String(plan.cpus),
  "--pids-limit",
  "512",
  // The worker's own proxy settings, `no_proxy` among them, stay out of the container.
  "--http-proxy=false",
  // The container ends by itself, so a worker that dies leaves nothing running for long.
  "--timeout",
  String(plan.seconds + 60),
  ...plan.containerArgs,
  plan.image,
  "sleep",
  "infinity",
];

/**
 * `podman exec`'s arguments for one program, with the guard in its environment. The time limit
 * is enforced inside the container: ending `podman exec` out here would leave it running in there.
 */
export const execArgv = (
  name: string,
  program: string,
  args: readonly string[],
  seconds: number
): string[] => [
  "exec",
  ...PROXY_ENV,
  name,
  "timeout",
  "--signal=KILL",
  String(seconds),
  program,
  ...args,
];

/** The three steps that start the guard in a container: copy it in, start it, wait for it. */
export const guardArgv = (name: string, allowPrivate: boolean) => ({
  copy: ["cp", GUARD, `${name}:${INSIDE_GUARD}`],
  start: [
    "exec",
    "--detach",
    name,
    "node",
    `${INSIDE_GUARD}/serve.ts`,
    "--ready",
    GUARD_READY,
    ...(allowPrivate ? ["--allow-private"] : []),
  ],
  // A hundred looks a tenth of a second apart: it listens in well under one.
  wait: [
    "exec",
    name,
    "sh",
    "-c",
    `i=0; until [ -e ${GUARD_READY} ]; do i=$((i+1)); [ "$i" -gt 100 ] && exit 1; sleep 0.1; done`,
  ],
});

/** What runs one host program: `execute`, or a test's stand-in. */
export type Executor = (
  command: string,
  args: readonly string[],
  options: RunOptions
) => Effect.Effect<Ran>;

// `timeout --signal=KILL` ends a program with this exit code.
const KILLED = 137;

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

    // Copies the guard into the container, starts it, and waits until it says it listens.
    const startGuard = (name: string, allowPrivate: boolean) =>
      Effect.gen(function* guard() {
        const steps = guardArgv(name, allowPrivate);
        const copied = yield* run(command, steps.copy, { seconds: 30 });
        if (!copied.ok) {
          return copied;
        }
        const begun = yield* run(command, steps.start, { seconds: 30 });
        if (!begun.ok) {
          return begun;
        }
        return yield* run(command, steps.wait, { seconds: 30 });
      });

    const session = (allowPrivate: boolean) =>
      Effect.gen(function* startSession() {
        // Waiting for a slot can be interrupted: a job that runs out of time while queued ends.
        yield* Semaphore.takeScoped(slots, 1);
        const current = yield* currentSettings;
        const name = `media-${randomUUID().slice(0, 12)}`;
        const seconds = Math.ceil(current.timeoutMinutes * 60);
        // Registered before the container starts, so one that started as the job was interrupted
        // is removed too. Removing a container that is not there does nothing.
        yield* Effect.addFinalizer(() =>
          run(command, ["rm", "--force", "--time", "0", name], {
            seconds: 30,
          })
        );
        const started = yield* run(
          command,
          runArgv({
            containerArgs: host.containerArgs,
            cpus: current.cpus,
            image: host.mediaImage,
            memoryGb: current.memoryGb,
            name,
            seconds,
          }),
          { seconds: 120 }
        );
        if (!started.ok) {
          const state = yield* check;
          return yield* new Trouble({
            message: state.ready
              ? `The media tools' container did not start: ${started.says}`
              : state.note,
            reason: "unavailable",
          });
        }
        // The guarded proxy first: no tool runs until it listens, and a tool that cannot reach it
        // reaches nothing.
        const guarded = yield* startGuard(name, allowPrivate);
        if (!guarded.ok) {
          return yield* new Trouble({
            message: `The media tools' link guard did not start: ${guarded.says}`,
            reason: "unavailable",
          });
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
