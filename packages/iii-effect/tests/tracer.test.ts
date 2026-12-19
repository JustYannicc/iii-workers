/* oxlint-disable max-classes-per-file -- tagged errors and nothing else. */
// What the worker's spans record of a failure: for every span, a handler's own included, an
// expected failure's tag and message without a stack, a defect's stack without host paths.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import * as OtelTracer from "@effect/opentelemetry/OtelTracer";
import { TraceFlags, trace } from "@opentelemetry/api";
import type { Span, Tracer as OtelTracerApi } from "@opentelemetry/api";
import { Cause, Effect, Exit, Layer, Option, Schema } from "effect";
import type { WideEvent } from "evlog";
import { test } from "vitest";

import {
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import { cleanExit, cleanTracer } from "../src/tracer.ts";

class Shy extends Schema.TaggedError<Shy>()("Shy", { name: Schema.String }) {}

interface Recorded {
  readonly name: string;
  readonly exceptions: Record<string, unknown>[];
  status: { code: number; message?: string } | undefined;
  readonly attributes: Record<string, unknown>;
}

/** An OpenTelemetry tracer that keeps what each span records. */
const recording = () => {
  const spans: Recorded[] = [];
  const tracer: OtelTracerApi = {
    startActiveSpan: () => {
      throw new Error("not used");
    },
    startSpan: (name, _options, parent) => {
      const parentContext =
        parent === undefined ? undefined : trace.getSpanContext(parent);
      const context = {
        spanId: randomBytes(8).toString("hex"),
        traceFlags: TraceFlags.SAMPLED,
        traceId: parentContext?.traceId ?? randomBytes(16).toString("hex"),
      };
      const recorded: Recorded = {
        attributes: {},
        exceptions: [],
        name,
        status: undefined,
      };
      spans.push(recorded);
      const span: Span = {
        addEvent: () => span,
        addLink: () => span,
        addLinks: () => span,
        end: () => {},
        isRecording: () => true,
        recordException: (exception) => {
          const error =
            exception instanceof Error
              ? exception
              : new Error(
                  typeof exception === "string" ? exception : "exception"
                );
          recorded.exceptions.push({
            message: error.message,
            name: error.name,
            stack: error.stack,
          });
        },
        setAttribute: (key, value) => {
          recorded.attributes[key] = value;
          return span;
        },
        setAttributes: (attributes) => {
          Object.assign(recorded.attributes, attributes);
          return span;
        },
        setStatus: (status) => {
          recorded.status = status;
          return span;
        },
        spanContext: () => context,
        updateName: () => span,
      };
      return span;
    },
  };
  return { spans, tracer };
};

test("SQL text and parameter attributes never reach OpenTelemetry", async () => {
  const { spans, tracer } = recording();
  const live = cleanTracer.pipe(
    Layer.provide(Layer.succeed(OtelTracer.OtelTracer, tracer))
  );
  await Effect.runPromise(
    Effect.annotateCurrentSpan({
      "db.operation.name": "SELECT",
      "db.operation.parameter.user": "private",
      "db.query.parameter.1": "private",
      "db.query.parameters": ["private"],
      "db.query.text": "SELECT 'private'",
      "db.statement": "SELECT 'private'",
      "db.system.name": "sqlite",
    }).pipe(Effect.withSpan("database"), Effect.provide(live))
  );
  assert.deepEqual(spans[0]?.attributes, {
    "db.operation.name": "SELECT",
    "db.system.name": "sqlite",
  });
});

const Name = Schema.Struct({ name: Schema.String });
const greet = defineFunction({
  description: "Greets.",
  error: Shy,
  id: "test::greet",
  input: Name,
  output: Schema.Struct({ message: Schema.String }),
});
// The handler opens spans of its own around its failures.
const greetLive = implement(greet, ({ name }) =>
  (name === "boom"
    ? Effect.die(new Error(`boom at ${process.cwd()}/src/x.ts`))
    : Effect.fail(new Shy({ name }))
  ).pipe(Effect.withSpan("handler's own span"))
);

const run = async (name: string) => {
  const { spans, tracer } = recording();
  const worker = serve(greetLive).pipe(
    Layer.provideMerge(testLayer()),
    Layer.provideMerge(cleanTracer),
    Layer.provide(Layer.succeed(OtelTracer.OtelTracer, tracer))
  );
  await Effect.runPromise(
    Effect.result(call(greet, { name })).pipe(Effect.provide(worker))
  );
  return spans;
};

test("an expected failure is recorded on every span by its tag alone, without its fields or a stack", async () => {
  const spans = await run("Ada");
  const own = spans.find((span) => span.name === "handler's own span");
  assert.ok(own !== undefined);
  assert.equal(own.status?.code, 2);
  const failed = spans.filter((span) => span.exceptions.length > 0);
  assert.ok(failed.length >= 1);
  for (const span of failed) {
    for (const exception of span.exceptions) {
      assert.equal(exception.name, "Shy");
      // Its fields may hold a person's words or what a service answered: only the tag is kept.
      assert.equal(exception.message, "Shy");
      assert.doesNotMatch(String(exception.stack), /Ada/u);
    }
  }
});

test("a failure keeps its tag when code and name are not strings", async () => {
  class NumericCode extends Schema.TaggedError<NumericCode>()("NumericCode", {
    code: Schema.Int,
  }) {}
  const failure = new NumericCode({ code: 404 });
  Object.defineProperty(failure, "name", { value: 42 });
  const probe = defineFunction({
    description: "Fails with a numeric code and malformed name property.",
    error: NumericCode,
    id: "test::numeric-code",
    input: Schema.Struct({}),
    output: Schema.Void,
  });
  const live = implement(probe, () => Effect.fail(failure));
  const { spans, tracer } = recording();
  const events: WideEvent[] = [];
  const worker = serve(live).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    ),
    Layer.provideMerge(cleanTracer),
    Layer.provide(Layer.succeed(OtelTracer.OtelTracer, tracer))
  );
  await Effect.runPromise(
    Effect.result(call(probe, {})).pipe(Effect.provide(worker))
  );

  assert.equal(events[0]?.failure, "NumericCode");
  const failed = spans.filter((span) => span.exceptions.length > 0);
  assert.ok(failed.length > 0);
  for (const span of failed) {
    for (const exception of span.exceptions) {
      assert.equal(exception.name, "NumericCode");
      assert.equal(exception.message, "NumericCode");
    }
    assert.equal(span.attributes["error.type"], "NumericCode");
    assert.equal(span.attributes["error.code"], "NumericCode");
  }
});

test("a defect is recorded with its stack, without this host's paths", async () => {
  const spans = await run("boom");
  const own = spans.find((span) => span.name === "handler's own span");
  const [recorded] = own?.exceptions ?? [];
  assert.ok(recorded !== undefined);
  assert.match(String(recorded.message), /^boom at src\/x\.ts$/u);
  assert.match(String(recorded.stack), /tests\/tracer\.test\.ts/u);
  assert.ok(!String(recorded.stack).includes(process.cwd()));
});

class Lost extends Schema.TaggedError<Lost>()("Lost", {
  message: Schema.String,
}) {}

/** The failure a span records for `exit`. */
const recorded = (exit: Exit.Exit<unknown, unknown>) => {
  const cleaned = cleanExit(exit);
  assert.ok(cleaned._tag === "Failure");
  const failure = Cause.findErrorOption(cleaned.cause);
  assert.ok(Option.isSome(failure) && failure.value instanceof Error);
  return failure.value;
};

test("an expected failure's message is never recorded, a plain string's words neither", () => {
  const lost = recorded(
    Exit.fail(new Lost({ message: `no file at ${process.cwd()}/data/x.json` }))
  );
  assert.equal(lost.name, "Lost");
  assert.equal(lost.message, "Lost");
  assert.equal(lost.stack, undefined);
  const plain = recorded(Exit.fail("quota spent"));
  assert.equal(plain.name, "Failure");
  assert.equal(plain.message, "Failure");
});
