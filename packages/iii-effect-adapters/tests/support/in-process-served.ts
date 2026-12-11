// Handlers served on `testLayer` for the in-process tests: run a program against them, keep the
// wide events, and find one invocation's event.
import { Effect, Layer } from "effect";
import type { Exit } from "effect";
import type { WideEvent } from "evlog";
import type { IIIWorker } from "iii-effect";

import { testWorker } from "./test-worker.ts";

export interface Served<A, E> {
  readonly events: WideEvent[];
  readonly exit: Exit.Exit<A, E>;
}

/** Builds `worker` on `testLayer`, runs `program` in it, then closes it (the worker stopping). */
export const runServed = async <A, E, E2>(
  worker: Layer.Layer<never, E2, IIIWorker>,
  program: Effect.Effect<A, E, IIIWorker>
): Promise<Served<A, E | E2>> => {
  const events: WideEvent[] = [];
  const exit = await Effect.runPromise(
    Effect.exit(
      program.pipe(
        Effect.provide(
          worker.pipe(
            Layer.provideMerge(
              testWorker({
                onEvent: (event) => {
                  events.push(event);
                },
              })
            )
          )
        )
      )
    )
  );
  return { events, exit };
};

/** The wide event of the one invocation of `functionId`; throws when there is not exactly one. */
export const eventOf = (
  events: readonly WideEvent[],
  functionId: string
): WideEvent => {
  const found = events.filter(
    (event) => at(event, "iii", "function") === functionId
  );
  const [only] = found;
  if (found.length !== 1 || only === undefined) {
    throw new Error(
      `expected one event of ${functionId}, found ${found.length}`
    );
  }
  return only;
};

/** The value at `path` inside an event (or any value), or undefined. */
export const at = (value: unknown, ...path: readonly string[]): unknown => {
  let current = value;
  for (const key of path) {
    current =
      typeof current === "object" && current !== null
        ? Reflect.get(current, key)
        : undefined;
  }
  return current;
};

/** Whether a process with this id is still running. */
export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
