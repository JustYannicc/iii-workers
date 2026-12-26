// The worker with the event for pages: who observes it, and what they were told.
import { Effect, Layer, Schema } from "effect";
import { implement, serve } from "iii-effect";

import { ItemsChanged, itemsChanged } from "../src/contracts.ts";
import type { ChangeArgs } from "../src/contracts/items-change.ts";
import { itemChanges, lookForChangesLive } from "../src/items/on-change.ts";
import { engine } from "./items-engine.ts";
import type { EngineOptions } from "./items-engine.ts";

const eventIn = Schema.decodeUnknownSync(ItemsChanged);

export interface ChangeOptions extends Omit<EngineOptions, "stands"> {
  /** With the event's own clock and queue, not only the functions. */
  readonly isRunning?: boolean;
  readonly observers?: () => readonly ChangeArgs[];
}

export const changeEngine = ({
  isRunning = false,
  more = Layer.empty,
  observers = () => [],
  ...options
}: ChangeOptions) => {
  const raised: (typeof ItemsChanged.Type)[] = [];
  const heard = Promise.withResolvers<typeof ItemsChanged.Type>();
  const event = isRunning
    ? itemChanges
    : serve(implement(itemsChanged, Effect.succeed), lookForChangesLive);
  return {
    ...engine({
      ...options,
      more: Layer.merge(event, more),
      stands: {
        intercept: ({ functionId, payload }, proceed) =>
          functionId === itemsChanged.id
            ? Effect.tap(proceed, () =>
                Effect.sync(() => {
                  const told = eventIn(payload);
                  raised.push(told);
                  heard.resolve(told);
                })
              )
            : proceed,
        observed: (id) => id === itemsChanged.id && observers().length > 0,
        observerArgs: () => observers(),
      },
    }),
    heard: heard.promise,
    raised,
  };
};
