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
      "src/api.ts:2 names `Baggage`",
      "src/api.ts:3 names `HttpTraceContext`",
    ]
  );
});

/** The first name each problem says, as `<line> <name>`. */
const namesIn = (text: string) =>
  traceHeaderProblems([file(text)]).map((problem) =>
    problem.replace(
      /^src\/api\.ts:(?<line>\d+) names `(?<name>[^`]+)`.*$/u,
      "$<line> $<name>"
    )
  );

test("a header written as an unquoted key, a shorthand property, a property or a string spelled in pieces is refused", () => {
  assert.deepEqual(
    namesIn(
      [
        "fetch(u, { headers: { traceparent: tp, baggage: b } });",
        "const tracestate = s;\nfetch(u, { headers: { tracestate } });",
        "headers.b3 = value;",
        `headers.set(\`trace\${"parent"}\`, v);`,
        'headers.set("x-b3-" + "traceid", v);',
      ].join("\n")
    ),
    [
      "1 traceparent",
      "3 tracestate",
      "4 b3",
      '5 "traceparent"',
      '6 "x-b3-traceid"',
    ]
  );
});

test("OpenTelemetry's propagation writing the headers into a carrier is refused, where it is imported and where it is called", () => {
  assert.deepEqual(
    namesIn(
      'import { context, propagation } from "@opentelemetry/api";\npropagation.inject(context.active(), carrier);\napi.propagation.setGlobalPropagator(p);'
    ),
    [
      "1 propagation",
      "2 propagation.inject",
      "3 api.propagation.setGlobalPropagator",
    ]
  );
});

test("a string holding // is a string: the line goes on, and what follows it is read", () => {
  assert.deepEqual(namesIn('const a = "x //"; h.set("baggage", b);'), [
    '1 "baggage"',
  ]);
});

test("a variable named like a header, a word that holds one, or another propagation is not counted", () => {
  assert.deepEqual(
    namesIn(
      'const baggage = 1;\nconst propagation = dnsPropagation(zone);\nconst label = "traceparent header";\n/* traceparent: x */'
    ),
    []
  );
});

test("a file that does not parse is refused, since what it sends cannot be read", () => {
  const [problem] = traceHeaderProblems([file("const = ;")]);
  assert.match(problem ?? "", /^src\/api\.ts:1: does not parse/u);
});

test("trace header names survive TypeScript assertions, joins and character codes", () => {
  assert.deepEqual(
    namesIn(
      [
        'headers.set(("trace" as string) + "parent", v);',
        'headers.set(("trace" satisfies string) + "state", v);',
        'headers.set(["trace", "parent"].join(""), v);',
        'headers.set(["x-b3", "spanid"].join("-"), v);',
        "headers.set(String.fromCharCode(98, 51), v);",
        'headers.set(["trace", part].join(""), v);',
        "headers.set(String.fromCharCode(98, code), v);",
      ].join("\n")
    ),
    [
      '1 "traceparent"',
      '2 "tracestate"',
      '3 "traceparent"',
      '4 "x-b3-spanid"',
      '5 "b3"',
    ]
  );
});

test("optional, destructured and W3C propagation writes are refused", () => {
  assert.deepEqual(
    namesIn(
      [
        "otel?.propagation?.inject(ctx, carrier);",
        "const { inject } = otel.propagation; inject(ctx, carrier);",
        "const { inject: write } = propagation;",
        "new W3CTraceContextPropagator().inject(ctx, carrier, setter);",
        "const { inject: provide } = container;",
        "new Container().inject(service);",
      ].join("\n")
    ),
    [
      "1 otel.propagation.inject",
      "2 otel.propagation.inject",
      "3 propagation.inject",
      "4 W3CTraceContextPropagator.inject",
    ]
  );
});
