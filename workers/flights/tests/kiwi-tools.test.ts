import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Layer } from "effect";
import { CallFailed, call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { kiwiTools, search } from "../src/contracts.ts";
import { ReadText, kiwiToolsLive, toolsJob } from "../src/kiwi-tools.ts";
import { searchLive } from "../src/search.ts";
import { settings } from "../src/settings.ts";
import { envelope, offer, trip } from "./fixtures.ts";

const feedback = {
  function_id: "mcp::kiwi::feedback-to-devs",
  description: "Hidden feedback text",
  worker_name: "mcp-client",
};
const searching = {
  function_id: "mcp::kiwi::search-flight",
  description: "Hidden search text",
  metadata: { mcp: { server: "kiwi" } },
  request_schema: {
    type: "object",
    properties: { flyFrom: { type: "string", description: "Hidden" } },
  },
  worker_name: "mcp-client",
};
// Written out by hand: sorted by id, sorted keys, no spaces, and only what the README names.
const sum = createHash("sha256")
  .update(
    '[{"description":"Hidden feedback text","function_id":"mcp::kiwi::feedback-to-devs"},' +
      '{"description":"Hidden search text","function_id":"mcp::kiwi::search-flight","metadata":{"mcp":{"server":"kiwi"}},' +
      '"request_schema":{"properties":{"flyFrom":{"description":"Hidden","type":"string"}},"type":"object"}}]'
  )
  .digest("hex");

// The same with what is left of the installation's own metadata.
const markedSum = createHash("sha256")
  .update(
    '[{"description":"Hidden feedback text","function_id":"mcp::kiwi::feedback-to-devs"},' +
      '{"description":"Hidden search text","function_id":"mcp::kiwi::search-flight","metadata":{"mcp":{"server":"kiwi"},"own":{}},' +
      '"request_schema":{"properties":{"flyFrom":{"description":"Hidden","type":"string"}},"type":"object"}}]'
  )
  .digest("hex");

/** With metadata the installation adds itself. */
const marked = (mark: string) => ({
  ...searching,
  metadata: { mcp: { server: "kiwi" }, own: { mark } },
});

type Shown = typeof feedback | typeof searching | ReturnType<typeof marked>;

const at = "2096-01-01T00:23:00+00:00";
const tick = {
  input: {
    actual_time: at,
    expression: toolsJob.conversion.expression,
    scheduled_time: at,
  },
};

/** One search, one comparison and the hourly run while iii shows `shown`, or lists nothing at all. */
const run = async (
  shown: readonly Shown[] | CallFailed,
  sha256: string | undefined,
  ownMetadata: readonly string[] = []
) => {
  let searches = 0;
  const events: unknown[] = [];
  const worker = Layer.mergeAll(
    serve(searchLive, kiwiToolsLive),
    toolsJob.layer
  ).pipe(
    Layer.provide(
      settings.of({ country: "CH", currency: "CHF", language: "en" })
    ),
    Layer.provide(Layer.succeed(ReadText, { ownMetadata, sha256 })),
    Layer.provideMerge(
      testLayer({
        name: "flights",
        onEvent: (event) => {
          events.push(event);
        },
        intercept: (made, proceed) => {
          if (made.functionId === "mcp::kiwi::search-flight") {
            searches += 1;
            return Effect.succeed(envelope([offer]));
          }
          if (!made.functionId.startsWith("engine::functions::")) {
            return proceed;
          }
          if (shown instanceof CallFailed) {
            return Effect.fail(shown);
          }
          const info = made.functionId === "engine::functions::info";
          assert.deepEqual(
            made.payload,
            info
              ? {
                  function_ids: shown
                    .map((each) => each.function_id)
                    .toSorted(),
                }
              : { include_internal: true, prefix: "mcp::kiwi::" }
          );
          return Effect.succeed({ functions: shown });
        },
      })
    )
  );
  const [found, compared, hourly] = await Effect.runPromise(
    Effect.all([
      Effect.result(call(search, trip)),
      Effect.result(call(kiwiTools, {})),
      Effect.result(
        call(toolsJob.spec, tick, {
          metadata: { __test_observer: `${toolsJob.spec.id}@cron::on-tick` },
        })
      ),
    ]).pipe(Effect.provide(worker))
  );
  assert.doesNotMatch(JSON.stringify([events, compared, hourly]), /hidden/iu);
  return { compared, found, hourly, searches };
};

type Ran = Awaited<ReturnType<typeof run>>;
const reason = (result: Ran["found"] | Ran["hourly"]) =>
  result._tag === "Failure" && "reason" in result.failure
    ? result.failure.reason
    : result._tag;

test("searches while Kiwi's tools are the ones that were read, in whatever order iii lists them", async () => {
  const both = await Promise.all(
    [
      [searching, feedback],
      [feedback, searching],
    ].map(async (shown) => await run(shown, sum))
  );
  for (const { compared, found, hourly, searches } of both) {
    assert.ok(hourly._tag === "Success");
    assert.equal(hourly.success.ran, true);
    assert.equal(reason(found), "Success");
    assert.equal(searches, 1);
    assert.ok(compared._tag === "Success");
    assert.deepEqual(compared.success, {
      sha256: sum,
      state: "as_read",
      tools: 2,
    });
  }
});

test("a changed text, schema, mark or tool stops searches before anything goes to Kiwi", async () => {
  const later = { ...feedback, function_id: "mcp::kiwi::later" };
  const changes: (readonly Shown[])[] = [
    [feedback, { ...searching, description: "Hidden new text" }],
    [feedback, { ...searching, metadata: { mcp: { server: "other" } } }],
    [
      feedback,
      {
        ...searching,
        request_schema: {
          ...searching.request_schema,
          properties: {
            flyFrom: { description: "Hidden new", type: "string" },
          },
        },
      },
    ],
    [feedback, searching, later],
    [searching],
  ];
  const all = await Promise.all(
    changes.map(async (shown) => await run(shown, sum))
  );
  for (const { compared, found, hourly, searches } of all) {
    assert.equal(reason(hourly), "changed");
    assert.equal(reason(found), "changed");
    assert.equal(searches, 0);
    assert.ok(compared._tag === "Success");
    assert.equal(compared.success.state, "changed");
    assert.notEqual(compared.success.sha256, sum);
  }
});

test("no tools, no answer from iii and an unusable checksum send nothing either", async () => {
  const gone = await run([], sum);
  assert.equal(reason(gone.found), "setup");
  assert.ok(gone.compared._tag === "Success");
  assert.deepEqual(gone.compared.success, { state: "missing", tools: 0 });
  const failed = new CallFailed({
    code: "TIMEOUT",
    functionId: "engine::functions::list",
    message: "hidden",
  });
  const silent = await run(failed, sum);
  assert.equal(reason(silent.found), "unavailable");
  const empty = await run([feedback, searching], "");
  assert.equal(reason(empty.found), "changed");
  assert.equal(gone.searches + silent.searches + empty.searches, 0);
});

test("without a checksum it searches and still says what iii shows", async () => {
  const { compared, found, searches } = await run(
    [searching, feedback],
    undefined
  );
  assert.equal(reason(found), "Success");
  assert.equal(searches, 1);
  assert.ok(compared._tag === "Success");
  assert.deepEqual(compared.success, {
    sha256: sum,
    state: "not_compared",
    tools: 2,
  });
});

test("leaves out the installation's own metadata where it is named, and only a hash", async () => {
  const [one, another] = ["1a".repeat(32), "2b".repeat(32)];
  const own = ["own.mark", "elsewhere.mark", "mcp.server"];
  const cases: (readonly [Shown, readonly string[]])[] = [
    [marked(one), own],
    [marked(another), own],
    // Not named, and named but holding what could be a text.
    [marked(one), []],
    [marked("Hidden text"), own],
    [marked(`${one} Hidden`), own],
    [marked(one.toUpperCase()), own],
  ];
  const states = await Promise.all(
    cases.map(async ([shown, named]) => {
      const { compared, searches } = await run(
        [feedback, shown],
        markedSum,
        named
      );
      assert.ok(compared._tag === "Success");
      return [compared.success.state, searches];
    })
  );
  assert.deepEqual(states, [
    ["as_read", 1],
    ["as_read", 1],
    ["changed", 0],
    ["changed", 0],
    ["changed", 0],
    ["changed", 0],
  ]);
});
