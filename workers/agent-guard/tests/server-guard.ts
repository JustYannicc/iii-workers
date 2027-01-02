// One guard at a time against the same stored gate entry and state, as across a restart.
import { Effect, Layer, Ref, Schema, Semaphore } from "effect";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";

import { makeClasses, SCOPE, store } from "../src/classes.ts";
import { holdServer, releaseServer } from "../src/contracts.ts";
import type { Registry } from "../src/decide.ts";
import { preCallLive, statusLive } from "../src/guard.ts";
import { holdServerLive, releaseServerLive } from "../src/held-servers.ts";
import { following } from "../src/registry.ts";
import { settings } from "../src/settings.ts";
import { classifyLive, functionsLive } from "../src/surface.ts";
import { settingsOf } from "./gate-entry.ts";
import { gateWorker, standingGate, workersList } from "./gate-hook.ts";

export const server = "notes-work";
export const pattern = `mcp::${server}::*`;
export const tool = `mcp::${server}::save`;
export const hold = call(holdServer, { server });
export const release = call(releaseServer, { server });
export const defaults = Schema.decodeUnknownSync(settings.schema)({});

export const registered = (
  function_id: string,
  worker_name = "mcp-client",
  namespace = "default"
) => ({ function_id, namespace, worker_name });

const engineList = (functions: readonly ReturnType<typeof registered>[]) =>
  implement(
    defineFunction({
      description: "The engine's list of functions.",
      id: "engine::functions::list",
      input: Schema.Struct({ include_internal: Schema.Boolean }),
      output: Schema.Struct({ functions: Schema.Array(Schema.Json) }),
    }),
    () => Effect.succeed({ functions })
  );

const probe = (allowed: boolean) =>
  implement(
    defineFunction({
      description: "A gate that asks for approval.",
      id: "approval::evaluate",
      input: Schema.Struct({
        function_id: Schema.String,
        session_id: Schema.String,
      }),
      output: Schema.Struct({ verdict: Schema.String }),
    }),
    () => Effect.succeed({ verdict: allowed ? "allow" : "needs_approval" })
  );

const granted = implement(
  defineFunction({
    description: "The person approved this tool for the chat.",
    id: "approval::get-settings",
    input: Schema.Struct({ session_id: Schema.String }),
    output: Schema.Json,
  }),
  () =>
    Effect.succeed({
      settings: {
        approved_always: [{ function_id: tool, namespace: "default" }],
      },
    })
);

const pinned = implement(
  defineFunction({
    description: "The gate's pinned floor.",
    id: "approval::pinned",
    input: Schema.Struct({}),
    output: Schema.Json,
  }),
  () => Effect.succeed({ always_ask: [pattern], never: [], pinned: true })
);

interface Options {
  readonly definition?: Partial<typeof defaults>;
  readonly functions?: readonly ReturnType<typeof registered>[];
  readonly caller?: TestLayerOptions["caller"] | null;
  readonly fail?: string;
  readonly loseAnswer?: string;
  readonly allowed?: boolean;
  readonly afterGate?: (operation: "read" | "write") => Effect.Effect<void>;
}

const empty: Schema.Json = { always_ask: [], rules: [] };

export const guard = (initial: Schema.Json = empty) => {
  const state = memoryState();
  const entry = Ref.makeUnsafe(initial);
  const calls: string[] = [];
  const unlocked: string[] = [];
  const run = async <A, E>(
    effect: Effect.Effect<A, E, IIIWorker>,
    options: Options = {}
  ) => {
    const registry = Ref.makeUnsafe<Registry | undefined>(undefined);
    const classes = makeClasses();
    const lock = Semaphore.makeUnsafe(1);
    const worker = following(registry, classes, lock).pipe(
      Layer.provideMerge(
        serve(
          preCallLive(registry, classes),
          statusLive(Ref.makeUnsafe(true), registry, classes),
          functionsLive(registry, classes),
          classifyLive(registry, classes, lock),
          holdServerLive(classes, lock),
          releaseServerLive(classes, lock),
          engineList(options.functions ?? [registered(tool)]),
          workersList([gateWorker()]),
          standingGate(),
          probe(options.allowed ?? false),
          granted,
          pinned,
          ...settingsOf(entry)
        )
      ),
      Layer.provide(
        settings.of({
          ...defaults,
          mode: "default_deny",
          ...options.definition,
        })
      ),
      Layer.provide(store),
      Layer.provideMerge(
        testLayer({
          name: "agent-guard",
          state,
          ...(options.caller !== null && {
            caller: options.caller ?? { worker: "connect" },
          }),
          intercept: ({ functionId }, invoke) => {
            const after = options.afterGate;
            const proceed =
              after &&
              (functionId === "configuration::get" ||
                functionId === "configuration::set")
                ? invoke.pipe(
                    Effect.tap(() =>
                      after(
                        functionId === "configuration::get" ? "read" : "write"
                      )
                    )
                  )
                : invoke;
            calls.push(functionId);
            if (
              functionId !== options.fail &&
              functionId !== options.loseAnswer
            ) {
              if (
                [
                  "configuration::get",
                  "configuration::set",
                  "state::set",
                  "state::delete",
                ].includes(functionId)
              ) {
                return lock
                  .withPermitsIfAvailable(1)(
                    Effect.sync(() => unlocked.push(functionId))
                  )
                  .pipe(Effect.andThen(proceed));
              }
              return proceed;
            }
            const failure = Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId,
                message: "No answer",
              })
            );
            return functionId === options.loseAnswer
              ? proceed.pipe(Effect.andThen(failure))
              : failure;
          },
        })
      )
    );
    return await Effect.runPromise(effect.pipe(Effect.provide(worker)));
  };
  return {
    calls,
    unlocked,
    entry,
    read: () =>
      state("state::get", { scope: SCOPE, key: `server/${server}` })?.value,
    run,
    state,
    stored: () => Effect.runSync(Ref.get(entry)),
    writes: () =>
      calls.filter((id) =>
        ["state::set", "state::delete", "configuration::set"].includes(id)
      ),
  };
};
