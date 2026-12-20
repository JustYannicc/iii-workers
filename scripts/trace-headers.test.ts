import assert from "node:assert/strict";

import { test } from "vitest";

import { traceHeaderProblems } from "./trace-headers.ts";

const file = (text: string) => ({ path: "src/api.ts", text });

test("a worker that sends requests with the client its layer provides passes", () => {
  assert.deepEqual(
    traceHeaderProblems([
      file(
        'const client = yield* HttpClient.HttpClient;\nyield* client.get("https://example.com/");'
      ),
    ]),
    []
  );
});

test("forwarding baggage or turning propagation back on is refused", () => {
  const problems = traceHeaderProblems([
    file(
      "const client = (yield* HttpClient.HttpClient).pipe(HttpClient.withBaggage);"
    ),
    {
      path: "src/index.ts",
      text: "Layer.succeed(HttpClient.TracerPropagationEnabled, true)",
    },
  ]);
  assert.equal(problems.length, 2);
  assert.match(problems[0] ?? "", /^src\/api\.ts:1 names `withBaggage`/u);
  assert.match(
    problems[1] ?? "",
    /^src\/index\.ts:1 names `TracerPropagationEnabled`/u
  );
});

test("setting up the SDK's telemetry or connecting outside layer() is refused", () => {
  const problems = traceHeaderProblems([
    file(
      'import { registerWorker } from "iii-sdk";\nregisterWorker(url, { otel: { fetchInstrumentationEnabled: true } });'
    ),
  ]);
  assert.deepEqual(
    problems.map((problem) => problem.split(",")[0]),
    [
      "src/api.ts:1 names `registerWorker`",
      "src/api.ts:2 names `registerWorker`",
    ]
  );
});

test("a name in a comment is not counted", () => {
  assert.deepEqual(
    traceHeaderProblems([
      file(
        "// layer() turns TracerPropagationEnabled off.\nconst a = 1; // not withBaggage"
      ),
    ]),
    []
  );
});

test("writing a trace header by hand, or Effect's trace context module, is refused", () => {
  const problems = traceHeaderProblems([
    file(
      'HttpClientRequest.setHeader(request, "traceparent", value);\nconst headers = { Baggage: bag };\nimport { HttpTraceContext } from "effect/http";'
    ),
  ]);
  assert.deepEqual(
    problems.map((problem) => problem.split(",")[0]),
    [
      'src/api.ts:1 names `"traceparent"`',
      "src/api.ts:3 names `HttpTraceContext`",
    ]
  );
});
