// The worker with its event for pages: who observes it, what they were told, and a gate that lets through
// what a person approved.
import { Effect, Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { ItemsChanged } from "item-pages/change";
import type { ChangeArgs } from "item-pages/change";
import { GateStandIn } from "person-approval/testing";

import { itemsChanged } from "../src/contracts.ts";
import { HOME, world } from "./items-world.ts";
import type { WorldOptions } from "./items-world.ts";

export const SHOP = { host: HOME, scope: "SHOP" };
const eventIn = Schema.decodeUnknownSync(ItemsChanged);

interface Observed extends Omit<WorldOptions, "stands"> {
  observers: readonly ChangeArgs[];
}
/** The worker with its event, who observes it, and what they were told. */
export const observed = ({
  more = Layer.empty,
  observers,
  ...options
}: Observed) => {
  const raised: (typeof ItemsChanged.Type)[] = [];
  const now = { observers };
  const gate = new GateStandIn();
  const made = world({
    ...options,
    more: Layer.merge(serve(gate.consume), more),
    stands: {
      intercept: ({ functionId, payload }, proceed) =>
        functionId === itemsChanged.id
          ? Effect.tap(proceed, () =>
              Effect.sync(() => {
                raised.push(eventIn(payload));
              })
            )
          : proceed,
      observed: (id) => id === itemsChanged.id && now.observers.length > 0,
      observerArgs: () => now.observers,
    },
  });
  return {
    ...made,
    /** A call an agent makes, once the person allowed exactly it. */
    approved: async <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) => {
      gate.allow(contract, input, "s_1");
      return await made.run(
        Effect.result(
          call(contract, input, { metadata: { __harness_session: "s_1" } })
        )
      );
    },
    now,
    raised,
    told: () =>
      raised.splice(0).map(({ by, items, places }) => ({ by, items, places })),
  };
};
/** Longer than the time between two looks. */
export const A_ROUND = 125;
