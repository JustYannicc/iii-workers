// The gateway's team panels against a stand-in for the Watch worker: two workers on one memory
// state, the gateway calling watch::status through the engine as it would on a real one, and the
// page calling the gateway under a console tab's name.
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import type { Context } from "effect";
import {
  call,
  CallFailed,
  CurrentInvocation,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { FunctionSpec, IIIWorker, Implementation } from "iii-effect";
import { onTestFinished } from "vitest";

import { teamHealthLive } from "../src/team/panel-health.ts";
import { teamHealth } from "../src/team/panels-contract.ts";
import type { StatusView } from "../src/team/panels-contract.ts";
import { TeamPool, watchStatus } from "../src/team/pending-sources.ts";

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

const build = async <A>(layer: Layer.Layer<A>) => {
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
  source: Implementation<I, O, E, never>,
  pool: Layer.Layer<TeamPool>
): Promise<World> => {
  const state = memoryState();
  const watch: Context.Context<IIIWorker> = await build(
    serve(source).pipe(
      Layer.provideMerge(
        testLayer({ caller: { worker: "gateway" }, name: "watch", state })
      )
    )
  );
  // The engine hands the call to the Watch worker as it was sent.
  const decodeInput = Schema.decodeUnknownEffect(watchStatus.json.input);
  const sourceAsked: string[] = [];
  const gateway: Context.Context<IIIWorker> = await build(
    serve(teamHealthLive).pipe(
      Layer.provide(pool),
      Layer.provideMerge(
        testLayer({
          caller: { worker: "browser:console-1" },
          intercept: ({ functionId, payload }, proceed) =>
            functionId === watchStatus.id
              ? Effect.sync(() => {
                  sourceAsked.push(JSON.stringify(payload));
                }).pipe(
                  Effect.andThen(decodeInput(payload)),
                  Effect.mapError(
                    (issue) =>
                      new CallFailed({
                        code: "invalid_input",
                        functionId,
                        message: issue.message,
                      })
                  ),
                  Effect.flatMap((input) =>
                    call(undecoded(watchStatus), input)
                  ),
                  // Arriving at the Watch worker from the gateway, as the engine names it.
                  Effect.provideService(CurrentInvocation, undefined),
                  Effect.provide(watch)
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
    sourceSent: () =>
      call(undecoded(watchStatus), {}).pipe(Effect.provide(watch)),
  };
};
