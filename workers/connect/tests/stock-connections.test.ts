import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { listConnectionsLive } from "../src/connections-list.ts";
import { listConnections } from "../src/contracts.ts";
import { lastAnswersLayer } from "../src/last-answers.ts";
import { operatorLayer } from "../src/operator.ts";
import { sharedAnswersLayer } from "../src/shared-answers.ts";
import { stockConnectionsLayer } from "../src/stock-connections.ts";

const provider = "judge-typesafe";
const models = "judge-typesafe::models::list";
const entry = (id: string) => ({ id, metadata: { ui_form: provider } });
const catalog = {
  status: "ok",
  models: [
    { name: "jev-example", description: "Example", release_date: "2026-09-19" },
  ],
  stats: { requests: 1 },
};
const missing = {
  status: "error",
  code: "missing_key",
  provider_error: { message: "PROVIDER_TEXT" },
};

type Reply = string | { readonly status: string };

const world = (
  answer: () => Reply,
  configurations: readonly unknown[] = [entry(provider)],
  status = "connected"
) => {
  const calls: string[] = [];
  const inputs: unknown[] = [];
  const engine = testLayer({
    caller: { worker: "connect" },
    name: "connect",
    intercept: ({ functionId, payload }, proceed) => {
      calls.push(functionId);
      if (functionId === "engine::workers::list") {
        return Effect.succeed({ workers: [{ name: provider, status }] });
      }
      if (functionId === "configuration::list") {
        return Effect.succeed({ configurations });
      }
      if (functionId !== models) {
        return proceed;
      }
      inputs.push(payload);
      const result = answer();
      if (result === "absent") {
        return proceed;
      }
      if (result === "timeout") {
        return Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId,
            message: "PROVIDER_TEXT",
          })
        );
      }
      return Effect.succeed(result);
    },
  });
  const layer = serve(listConnectionsLive).pipe(
    Layer.provide([
      stockConnectionsLayer,
      sharedAnswersLayer,
      lastAnswersLayer,
      operatorLayer({}),
    ]),
    Layer.provideMerge(engine)
  );
  return { calls, inputs, layer };
};

const list = call(listConnections, {});
const read = async (fixture: ReturnType<typeof world>) =>
  await Effect.runPromise(list.pipe(Effect.provide(fixture.layer)));

test("a stopped TypeSafe worker has no row and triggers no checks", async () => {
  const fixture = world(() => catalog, [], "disconnected");
  assert.deepEqual(await read(fixture), { workers: [] });
  assert.deepEqual(fixture.calls, [
    listConnections.id,
    "engine::workers::list",
  ]);
});

test.each([provider, "demo-judge-typesafe", "custom-provider"])(
  "a running provider uses its registered form %s and never runs inference",
  async (id) => {
    const fixture = world(
      () => catalog,
      [
        { id: "other-judge-typesafe", metadata: { ui_form: "another" } },
        entry(id),
      ]
    );
    assert.deepEqual(await read(fixture), {
      workers: [
        {
          name: "TypeSafe (Jev)",
          worker: provider,
          needs: [{ key: { setting: "api_key" } }],
          settings: { configuration_id: id, field: "api_key" },
          status: {
            state: "working",
            said: "TypeSafe returned its list of models.",
          },
        },
      ],
    });
    assert.deepEqual(fixture.inputs, [{ timeout_ms: 2500 }]);
    assert.deepEqual(fixture.calls.toSorted(), [
      "configuration::list",
      listConnections.id,
      "engine::workers::list",
      models,
    ]);
  }
);

test.each([
  missing,
  { code: "http", http_status: 401 },
  { code: "http", http_status: 403 },
])(
  "a missing or refused key only shows connect's explanation (%j)",
  async (refusal) => {
    const { workers } = await read(world(() => ({ ...missing, ...refusal })));
    assert.deepEqual(workers[0]?.status, {
      state: "needs_attention",
      said: "Set the API key in TypeSafe's settings.",
    });
  }
);

test.each([
  "timeout",
  "absent",
  { status: "ok", models: [] },
  { status: "error", code: "http", http_status: 429 },
  { status: "error", code: "unknown", message: "missing_key" },
  { status: "unknown", models: catalog.models },
])("an inconclusive check keeps the settings link (%j)", async (answer) => {
  const { workers } = await read(world(() => answer));
  assert.deepEqual(workers[0]?.status, {
    state: "cant_check",
    said: "Could not check TypeSafe. Try again later.",
  });
  assert.equal(workers[0]?.settings?.configuration_id, provider);
});

test.each([
  { entries: [] },
  { entries: [{ id: provider }] },
  { entries: [entry(provider), entry("other")] },
  { entries: [entry(" ")] },
])("no settings link without one identified form (%j)", async ({ entries }) => {
  const { workers } = await read(world(() => catalog, entries));
  assert.equal(workers[0]?.status?.state, "working");
  assert.ok(!Object.hasOwn(workers[0] ?? {}, "settings"));
});

test("only the state is cached for 30 seconds", async () => {
  let answered = false;
  const fixture = world(() => (answered ? missing : catalog));
  const states = await Effect.runPromise(
    Effect.gen(function* reads() {
      const first = yield* list;
      answered = true;
      yield* TestClock.adjust("29 seconds");
      const second = yield* list;
      yield* TestClock.adjust("2 seconds");
      const third = yield* list;
      return [first, second, third].map(
        ({ workers }) => workers[0]?.status?.state
      );
    }).pipe(
      Effect.provide(fixture.layer.pipe(Layer.provideMerge(TestClock.layer())))
    )
  );
  assert.deepEqual(states, ["working", "working", "needs_attention"]);
  assert.equal(fixture.inputs.length, 2);
  assert.equal(
    fixture.calls.filter((id) => id === "configuration::list").length,
    3
  );
});
