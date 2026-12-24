import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { lookAgain, onChanged } from "../src/contracts.ts";
import { onChangedLive, watching } from "../src/events.ts";

const slot = { key: "packages", scope: "iii-update" };
const report = {
  checkedAt: "2026-06-05T08:00:00+00:00",
  message: "",
  packages: [
    {
      current: "1.0.0",
      latest: "1.1.0",
      name: "sample",
      reason: "Needs review.",
    },
  ],
};

/** The worker with its event observed, unless `observed` says nobody listens. */
const worker = (observed = true) => {
  const observers: object[] = [];
  const raised: unknown[] = [];
  const layer = serve(onChangedLive).pipe(
    Layer.provide(watching),
    Layer.provideMerge(
      testLayer({
        intercept: ({ dispatch, functionId, payload }, proceed) => {
          if (functionId === onChanged.id && dispatch === "remote") {
            raised.push(payload);
          }
          return proceed;
        },
        name: "package-updates",
        observed: (id) => observed && id === onChanged.id,
        onObserve: ({ source, target }) => {
          observers.push({ source, target });
        },
      })
    )
  );
  return { layer, observers, raised };
};

type Stored = Partial<typeof report> | { readonly packages: string } | null;

/** The updater writes `value`, and the state worker tells the observer as `state::on-changed` does. */
const write = (value: Stored) =>
  Effect.gen(function* writeReport() {
    const { new_value, old_value } = yield* call(stateSet, { ...slot, value });
    const event = {
      ...slot,
      event_type: old_value === null ? "state:created" : "state:updated",
      new_value,
      old_value,
      order: 1_797_793_257_148_795,
      type: "state",
    };
    yield* call(lookAgain, { input: event });
  });

test("a changed report raises the event once, the same report again none", async () => {
  const { layer, raised } = worker();
  const counts = await Effect.runPromise(
    Effect.gen(function* writeReports() {
      const seen: number[] = [];
      for (const value of [
        report,
        structuredClone(report),
        { ...report, checkedAt: "2026-06-06T08:00:00+00:00" },
        null,
        { packages: "not a report" },
      ]) {
        yield* write(value);
        seen.push(raised.length);
      }
      return seen;
    }).pipe(Effect.provide(layer))
  );
  assert.deepEqual(counts, [1, 1, 2, 3, 3]);
  assert.deepEqual(
    raised,
    Array.from({ length: 3 }, () => ({ cause: "report" }))
  );
});

test("a change nobody listens for raises nothing", async () => {
  const { layer, raised } = worker(false);
  await Effect.runPromise(write(report).pipe(Effect.provide(layer)));
  assert.deepEqual(raised, []);
});

test("a new observer is told once", async () => {
  const { layer, raised } = worker();
  await Effect.runPromise(call(lookAgain, {}).pipe(Effect.provide(layer)));
  assert.deepEqual(raised, [{ cause: "observer" }]);
});

test("listens only for the report's entry and for observers of its own event", async () => {
  const { layer, observers } = worker();
  await Effect.runPromise(Effect.void.pipe(Effect.provide(layer)));
  assert.deepEqual(observers, [
    {
      source: {
        capture: [],
        filters: {
          "input.function_id": { $eq: "package-updates::on-changed" },
          "input.state": { $eq: "active" },
        },
        function_id: "engine::on-observers-changed",
      },
      target: "package-updates::look-again",
    },
    {
      source: {
        capture: ["input"],
        filters: {
          "input.key": { $eq: "packages" },
          "input.scope": { $eq: "iii-update" },
        },
        function_id: "state::on-changed",
      },
      target: "package-updates::look-again",
    },
  ]);
});
