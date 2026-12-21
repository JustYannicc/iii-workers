// The gateway's team panels against the Watch worker's handler or a stand-in for it: two workers on
// one memory state, the gateway calling watch::status through the engine as it would on a real one, and the
// page calling the gateway under a console tab's name.
import { Context, Effect, Exit, Layer, Schema, Scope } from "effect";
import {
  call,
  CurrentInvocation,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { EvlogLogger, FunctionSpec, Implementation } from "iii-effect";
import { IIIWorker } from "iii-effect/client";
import { onTestFinished } from "vitest";
import { status } from "watch/contracts";

import { teamHealthLive } from "../src/team/panel-health.ts";
import { teamHealth } from "../src/team/panels-contract.ts";
import type { StatusView } from "../src/team/panels-contract.ts";
import { TeamPool } from "../src/team/pending-sources.ts";

const asSent = Schema.toCodecJson(Schema.Unknown);

/** A contract whose answer arrives as it was sent, undecoded, to compare bytes. */
export const undecoded = <I, O, E>(spec: FunctionSpec<I, O, E>) => ({
  ...spec,
  json: { ...spec.json, output: asSent },
});

/** The gateway as managed-mode startup will provide it: configured for a team pool. */
export const configured = Layer.succeed(TeamPool, {
  current: Effect.succeed({ configured: true, ready: true } as const),
});

export const build = async <A>(layer: Layer.Layer<A>) => {
  const scope = await Effect.runPromise(Scope.make());
  onTestFinished(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });
  return await Effect.runPromise(Layer.buildWithScope(layer, scope));
};

export interface World {
  /** What the page gets from gateway::team::health. */
  readonly health: () => Effect.Effect<StatusView, unknown>;
  /** The same, as sent. */
  readonly healthSent: () => Effect.Effect<unknown, unknown>;
  /** What watch::status sends, asked directly. */
  readonly sourceSent: () => Effect.Effect<unknown, unknown>;
  /** Each payload the gateway sent watch::status, as it went over the wire. */
  readonly sourceAsked: readonly string[];
}

/**
 * `source` serves watch::status (or a later version of it) as the Watch worker; `pool` says
 * whether the gateway serves a team pool.
 */
export const worldOf = async <I, O, E>(
  source: Implementation<I, O, E, EvlogLogger>,
  pool: Layer.Layer<TeamPool>,
  // The name the engine gives the gateway at the Watch worker; another worker's, to see a refusal.
  callerName = "gateway"
): Promise<World> => {
  const state = memoryState();
  const watch: Context.Context<IIIWorker> = await build(
    serve(source).pipe(
      Layer.provideMerge(
        testLayer({ caller: { worker: callerName }, name: "watch", state })
      )
    )
  );
  // The engine hands the call to the Watch worker as it was sent, and its answer or failure back
  // as the Watch worker sent it.
  const watchWorker = Context.get(watch, IIIWorker);
  const sourceAsked: string[] = [];
  const gateway: Context.Context<IIIWorker> = await build(
    serve(teamHealthLive).pipe(
      Layer.provide(pool),
      Layer.provideMerge(
        testLayer({
          caller: { worker: "browser:console-1" },
          intercept: ({ functionId, payload }, proceed) =>
            functionId === status.id
              ? Effect.sync(() => {
                  sourceAsked.push(JSON.stringify(payload));
                }).pipe(
                  Effect.andThen(
                    watchWorker.invoke({
                      dispatch: "remote",
                      functionId,
                      metadata: undefined,
                      namespace: undefined,
                      payload,
                      timeout: undefined,
                    })
                  ),
                  // Arriving at the Watch worker from the gateway, as the engine names it.
                  Effect.provideService(CurrentInvocation, undefined)
                )
              : proceed,
          name: "gateway",
          state,
        })
      )
    )
  );
  return {
    health: () => call(teamHealth, {}).pipe(Effect.provide(gateway)),
    healthSent: () =>
      call(undecoded(teamHealth), {}).pipe(Effect.provide(gateway)),
    sourceAsked,
    sourceSent: () => call(undecoded(status), {}).pipe(Effect.provide(watch)),
  };
};
