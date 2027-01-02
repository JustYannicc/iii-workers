// iii's state worker standing in, for the tests of a worker that writes down what is changed from a page:
// one private scope, in memory, and it can be away.
import { isDeepStrictEqual } from "node:util";

import { Effect, Layer, Schema } from "effect";
import { CallFailed, implement, serve } from "iii-effect";
import { claimNamespace, privateAccessors } from "iii-effect/private-state";

/**
 * What `worker` keeps, by key. `isAway`: every call of it fails. Its state is kept only under its own name,
 * which a test worker does not have: from here on the test's process says it, as Compose does.
 */
export const stateStandIn = (worker: string) => {
  process.env.III_WORKER_NAME = worker;
  const held = new Map<string, Schema.Json>();
  const control = { isAway: false };
  const { get, list, swap } = privateAccessors(worker, Schema.Json);
  const there = <A>(answer: () => A) =>
    Effect.suspend(() =>
      control.isAway
        ? Effect.die(
            new CallFailed({
              code: "unavailable",
              functionId: get.id,
              message: "the state worker is away",
            })
          )
        : Effect.succeed(answer())
    );
  return Object.assign(control, {
    held,
    served: Layer.mergeAll(
      serve(
        implement(claimNamespace, ({ functions_prefix, scopes }) =>
          there(() => ({
            claimed: true,
            functions: [get.id, list.id, swap.id],
            functions_prefix,
            scopes,
          }))
        )
      ),
      serve(implement(get, ({ key }) => there(() => held.get(key)))),
      serve(implement(list, () => there(() => [...held.values()]))),
      serve(
        implement(swap, ({ expected, key, value }) =>
          there(() => {
            const swapped = isDeepStrictEqual(held.get(key), expected);
            if (swapped && value !== null) {
              held.set(key, value);
            }
            return { durable: true as const, swapped };
          })
        )
      )
    ),
  });
};
