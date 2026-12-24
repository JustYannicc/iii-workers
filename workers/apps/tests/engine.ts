// The parts of iii a run goes through, standing in, shaped after harness 1.27.2 and llm-router 1.7.5
// as they answered on a scratch engine: the harness keeps a conversation and asks the worker, as the
// router would, for its next message, then makes the call it names.
import { Effect, Layer, Schema } from "effect";
import type { Scope } from "effect";
import {
  call,
  defineFunction,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker, MemoryState, ObserveSource } from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";

import { onTrigger } from "../src/automations/contracts.ts";
import {
  automationFunctions,
  functionsInfo,
} from "../src/automations/functions.ts";
import { harnessSend, harnessStatus } from "../src/automations/harness.ts";
import { routerProviders } from "../src/automations/model.ts";
import { storeLayer } from "../src/automations/store.ts";
import type { Store } from "../src/automations/store.ts";
import { triggering, triggersLayer } from "../src/automations/triggers.ts";
import type { Triggers } from "../src/automations/triggers.ts";
import { settings } from "../src/settings.ts";

const Hooks = Schema.Struct({ function_id: Schema.String });

export interface World {
  /** Conversations the harness was asked to start, in order. */
  readonly sent: (typeof harnessSend.input.Type)[];
  readonly observed: { source: ObserveSource; id: string }[];
  /** What `harness::status` says of every conversation. */
  status: { open_asks?: number; result_error?: string; status: string };
  /** The model accounts that are set up. */
  providers: (typeof routerProviders.output.Type)["providers"];
  /** How often the harness is away before it takes a conversation. */
  away: number;
  readonly state: MemoryState;
}

export const makeWorld = (state = withJournalScopes(memoryState())): World => ({
  away: 0,
  observed: [],
  providers: [],
  sent: [],
  state,
  status: { status: "running" },
});

const FUNCTIONS = new Map<string, object>([
  [
    "mail::on-received",
    {
      private: true,
      request_schema: {
        properties: { event_id: {}, message_id: {}, place: {} },
        required: ["event_id"],
      },
    },
  ],
  [
    "mail::read",
    {
      request_schema: {
        additionalProperties: false,
        properties: { id: {} },
        required: ["id"],
      },
    },
  ],
]);

const standIns = (world: World) =>
  serve(
    implement(functionsInfo, ({ function_ids }) =>
      Effect.succeed({
        functions: function_ids.map((function_id) => {
          const known = FUNCTIONS.get(function_id);
          return known === undefined
            ? { error: "not_found", function_id }
            : { function_id, ...known };
        }),
      })
    ),
    implement(routerProviders, () =>
      Effect.sync(() => ({ providers: world.providers }))
    ),
    // No pre-call hook runs here: nothing is held and nothing refused.
    implement(
      defineFunction({
        description: "List observers.",
        id: "engine::observers::list",
        input: Hooks,
        output: Schema.Struct({ observers: Schema.Array(Hooks) }),
      }),
      () => Effect.succeed({ observers: [] })
    ),
    implement(harnessSend, (input) =>
      Effect.sync(() => {
        if (world.away > 0) {
          world.away -= 1;
          throw new Error("the harness is away");
        }
        world.sent.push(input);
        return { accepted: true };
      })
    ),
    implement(harnessStatus, () => Effect.sync(() => world.status))
  );

export const SETTINGS = { keepDays: 30, model: "", mostRunsPerHour: 3 };

type Services = IIIWorker | Scope.Scope | Store | Triggers;

/** The worker's automations on that world. Two of these on one `state` are a restart. */
export const onWorld = async <A, E>(
  world: World,
  use: Effect.Effect<A, E, Services>
): Promise<A> => {
  const worker = Layer.mergeAll(automationFunctions, triggering).pipe(
    Layer.provideMerge(triggersLayer),
    Layer.provideMerge(storeLayer),
    Layer.provide(settings.of(SETTINGS)),
    Layer.provideMerge(standIns(world)),
    Layer.provideMerge(
      testLayer({
        name: "apps",
        onObserve: ({ options, source }) => {
          world.observed.push({ id: options.id ?? "", source });
        },
        state: world.state,
      })
    )
  );
  return await Effect.runPromise(
    Effect.scoped(use.pipe(Effect.provide(worker)))
  );
};

/** What the engine does when something an automation watches happens. */
export const deliver = (observer: string, input: Schema.Json) =>
  call(onTrigger, { input }, { metadata: { __test_observer: observer } });
