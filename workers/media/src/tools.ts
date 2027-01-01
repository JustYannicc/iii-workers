import { guardGoneMessage, makeRunner } from "container-job/podman";
import type { Executor, Reach, Session } from "container-job/podman";
import { Context, Effect, Layer } from "effect";
import type { Scope } from "effect";

import { guardFiles } from "./argv.ts";
import { checkHostGuard } from "./guard-check.ts";
import { Host } from "./host.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { Trouble } from "./trouble.ts";

export type { Reach, Session } from "container-job/podman";

export const GUARD_GONE = guardGoneMessage("media");

export class Tools extends Context.Service<
  Tools,
  {
    /**
     * Start a job's containers; they are removed when the scope closes. Waits for a free slot
     * first. The tools' container has no network: every program in it reaches out only through
     * a guard on the host or in a job container, or reaches nothing where `reach` is "nothing"
     * (then there is no guard).
     */
    readonly session: (
      reach: Reach
    ) => Effect.Effect<Session, Trouble, Scope.Scope>;
    /** Done once what a worker that died left has been removed, or found not to be removable. */
    readonly swept: Effect.Effect<void>;
    /** Whether the container program, image and link guard are ready. */
    readonly check: Effect.Effect<{
      readonly ready: boolean;
      readonly note: string;
    }>;
  }
>()("media/Tools") {}

const makeTools = (run?: Executor) =>
  Effect.gen(function* buildTools() {
    const host = yield* Host;
    const services = yield* Effect.context<CurrentSettings>();
    const runner = yield* makeRunner(
      {
        worker: "media",
        containerCommand: host.containerCommand,
        image: host.mediaImage,
        concurrency: host.concurrency,
        dataDir: host.dataDir,
        guard:
          host.guardSocketDir === ""
            ? { ...guardFiles, network: host.containerArgs }
            : {
                ...guardFiles,
                socketDir: host.guardSocketDir,
                check: checkHostGuard(host.guardSocketDir),
              },
        limits: Effect.provide(settings.get, services).pipe(
          Effect.map(({ cpus, memoryGb, timeoutMinutes }) => ({
            cpus,
            memoryGb,
            seconds: Math.ceil(timeoutMinutes * 60),
          }))
        ),
      },
      run
    );
    return {
      ...runner,
      session: (reach: Reach) =>
        runner
          .session(reach)
          .pipe(
            Effect.mapError(
              (message) => new Trouble({ message, reason: "unavailable" })
            )
          ),
    };
  });

export const toolsLive = Layer.effect(Tools, makeTools());

/** The tools on a stand-in executor, for tests of what the worker asks the container program. */
export const toolsWith = (run: Executor) => Layer.effect(Tools, makeTools(run));
