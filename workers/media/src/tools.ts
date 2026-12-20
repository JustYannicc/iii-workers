// The media tools (yt-dlp, ffmpeg, whisper.cpp) as programs in a container: one container per
// job, with no network, beside a container of the job's own guard when the job opens a link, both
// started for it and removed with it, with nothing of the host mounted. The worker passes arguments in and reads text
// out; a file crosses only by `podman cp`, one at a time, into or out of the container's /work.
// Written for Podman's command line; argv.ts has every argument list.
import { randomUUID } from "node:crypto";

import { Context, Deferred, Effect, Layer, Semaphore } from "effect";
import type { Scope } from "effect";

import {
  execArgv,
  forwardArgv,
  guardArgv,
  guardName,
  guardRunArgv,
  probeArgv,
  removeArgv,
  runArgv,
  START_SECONDS,
} from "./argv.ts";
import { execute, overTime } from "./execute.ts";
import type { Executor, Ran, RunOptions } from "./execute.ts";
import { Host } from "./host.ts";
import { leftoversIn } from "./leftovers.ts";
import { guardNetwork } from "./network.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { Trouble } from "./trouble.ts";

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

/**
 * What a job's tools may reach: through a guard of the job's own, which refuses private addresses
 * unless `allowPrivate` (the host allows them, and the job is not strict); or nothing at all, for a
 * job whose file is copied in.
 */
export type Reach = { readonly allowPrivate: boolean } | "nothing";

/** Said of a tool that failed because the way out had stopped answering. */
export const GUARD_GONE =
  "the media tools' link guard stopped answering during the job";

export class Tools extends Context.Service<
  Tools,
  {
    /**
     * Start a job's containers; they are removed when the scope closes. Waits for a free slot
     * first. The tools' container has no network: every program in it reaches out only through
     * the job's guard, in a container of its own, or reaches nothing where `reach` is "nothing"
     * (then there is no guard).
     */
    readonly session: (
      reach: Reach
    ) => Effect.Effect<Session, Trouble, Scope.Scope>;
    /** Done once what a worker that died left has been removed, or found not to be removable. */
    readonly swept: Effect.Effect<void>;
    /** Whether the container program and the image are there. */
    readonly check: Effect.Effect<{
      readonly ready: boolean;
      readonly note: string;
    }>;
  }
>()("media/Tools") {}

const STOPPING =
  "it was cut short because the media worker is being stopped. Call again: the job starts over";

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
    const leftovers = leftoversIn(host.dataDir);
    const removeBoth = (name: string) =>
      Effect.gen(function* removeJob() {
        // The tools' container first: it holds the guard's volume until it goes.
        const tools = yield* run(command, removeArgv(name), { seconds: 30 });
        const guard = yield* run(command, removeArgv(guardName(name)), {
          seconds: 30,
        });
        if (tools.ok && guard.ok) {
          yield* leftovers.drop(name);
        }
        return tools.ok && guard.ok;
      });
    // What a worker that died left, removed as it starts, beside whatever comes next. The notes
    // are read now, before any job of this worker can write one, so no live job is taken for a
    // dead one's; only the removals run on beside the jobs.
    const left = yield* leftovers.left;
    const swept = yield* Deferred.make<undefined>();
    yield* Effect.forkScoped(
      Effect.gen(function* sweep() {
        for (const name of left) {
          const gone = yield* removeBoth(name);
          if (!gone) {
            yield* Effect.logWarning(
              `media: what job ${name} left could not be removed; it is tried again at the next start`
            );
          }
        }
        yield* Deferred.succeed(swept, undefined);
      })
    );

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

    // The container program and the image, which every job needs.
    const programReady = Effect.gen(function* checkProgram() {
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
    // And MEDIA_CONTAINER_ARGS, which every job that opens a link needs for its guard.
    const check = Effect.gen(function* checkTools() {
      const network = guardNetwork(host.containerArgs);
      return network.ok
        ? yield* programReady
        : { note: network.why, ready: false };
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
          const done = yield* run(command, step, {
            seconds: START_SECONDS.step,
          });
          if (!done.ok) {
            return done;
          }
        }
        return { ...steps, ok: true as const };
      });

    // A container that did not start: the container program or the image is missing (or, for a
    // guarded job, MEDIA_CONTAINER_ARGS is refused), or it says why.
    const failed = (what: string, says: string, guarded = true) =>
      Effect.gen(function* notStarted() {
        const state = yield* guarded ? check : programReady;
        return yield* unavailable(
          state.ready ? `${what} did not start: ${says}` : state.note
        );
      });

    const session = (reach: Reach) =>
      Effect.gen(function* startSession() {
        const network = guardNetwork(host.containerArgs);
        const guarded = reach !== "nothing";
        if (guarded && !network.ok) {
          return yield* unavailable(network.why);
        }
        // Waiting for a slot can be interrupted: a job that runs out of time while queued ends.
        yield* Semaphore.takeScoped(slots, 1);
        const current = yield* currentSettings;
        const name = `media-${randomUUID().slice(0, 12)}`;
        const plan = {
          cpus: current.cpus,
          guardNetwork: network.ok ? network.value : [],
          image: host.mediaImage,
          memoryGb: current.memoryGb,
          name,
          seconds: Math.ceil(current.timeoutMinutes * 60),
        };
        // Noted before any container exists, and registered for removal before each starts, so
        // one that started as the job was interrupted is removed too, the tools' first, then the
        // guard's with its volume; a worker that dies first leaves the note for its next start.
        yield* leftovers.note(name).pipe(Effect.mapError(unavailable));
        yield* Effect.addFinalizer(() => removeBoth(name));
        if (guarded) {
          const guardStarted = yield* run(command, guardRunArgv(plan), {
            seconds: START_SECONDS.run,
          });
          if (!guardStarted.ok) {
            return yield* failed(
              "The media tools' link guard container",
              guardStarted.says
            );
          }
          // The guard first, then the tools' container and its forwarder: no tool runs until the
          // way out answers, and the tools' container has no other.
          const guardUp = yield* bringUp(guardArgv(name, reach.allowPrivate));
          if (!guardUp.ok) {
            return yield* unavailable(
              `The media tools' link guard did not start: ${guardUp.says}`
            );
          }
        }
        const started = yield* run(command, runArgv(plan, guarded), {
          seconds: START_SECONDS.run,
        });
        if (!started.ok) {
          return yield* failed(
            "The media tools' container",
            started.says,
            guarded
          );
        }
        if (guarded) {
          const forwarded = yield* bringUp(forwardArgv(name));
          if (!forwarded.ok) {
            return yield* unavailable(
              `The media tools' way to their link guard did not start: ${forwarded.says}`
            );
          }
        }
        // A tool that failed is told apart from a way out that stopped answering under it.
        const guardGone = (ran: Ran) =>
          guarded && !ran.ok && !ran.timedOut && !stopping
            ? run(command, probeArgv(name), { seconds: 20 }).pipe(
                Effect.map((probe) =>
                  probe.ok ? ran : { ...ran, says: GUARD_GONE }
                )
              )
            : Effect.succeed(ran);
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
              }),
              Effect.flatMap(guardGone)
            ),
        };
        return inside;
      });

    return { check, session, swept: Deferred.await(swept) };
  });

export const toolsLive = Layer.effect(Tools, makeTools(execute));

/** The tools on a stand-in executor, for tests of what the worker asks the container program. */
export const toolsWith = (run: Executor) => Layer.effect(Tools, makeTools(run));
