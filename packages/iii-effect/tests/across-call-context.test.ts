// What of a caller's Effect context reaches its callee. The trace does: the callee's span is a
// child of the caller's `call` span. Nothing else does: log and span annotations, a Reference,
// a service the caller provides; the callee runs in its worker's own context. What a callee must
// know travels in the payload, or beside it as the call's metadata.
import assert from "node:assert/strict";

import {
  Context,
  Effect,
  Layer,
  Option,
  References,
  Schema,
  Tracer,
} from "effect";
import type { WideEvent } from "evlog";
import { test } from "vitest";

import {
  CallFailed,
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import { CurrentInvocation } from "../src/service.ts";

/** A Reference with a default: what a caller sets with `provideService`. */
const Note = Context.Reference<string>("test/Note", {
  defaultValue: () => "default",
});
/** A service the callee needs, provided to `serve` by the worker's layer. */
class Greeting extends Context.Service<Greeting, { readonly word: string }>()(
  "test/Greeting"
) {}

const seen = defineFunction({
  description: "Says what of the caller's context it sees.",
  id: "test::seen",
  input: Schema.Struct({}),
  output: Schema.Struct({
    greeting: Schema.String,
    logAnnotations: Schema.Array(Schema.String),
    metadata: Schema.String,
    note: Schema.String,
    parentSpanId: Schema.String,
    spanAttributes: Schema.Array(Schema.String),
    traceId: Schema.String,
  }),
});

const seenLive = implement(seen, () =>
  Effect.gen(function* seenHandler() {
    const span = yield* Effect.orDie(Effect.currentSpan);
    const annotations = yield* References.CurrentLogAnnotations;
    yield* Effect.log("in the callee");
    const invocation = yield* CurrentInvocation;
    return {
      greeting: (yield* Greeting).word,
      logAnnotations: Object.keys(annotations),
      metadata: JSON.stringify(invocation?.metadata ?? null),
      note: yield* Note,
      parentSpanId: Option.match(span.parent, {
        onNone: () => "none",
        onSome: (parent) => parent.spanId,
      }),
      spanAttributes: [...span.attributes.keys()],
      traceId: span.traceId,
    };
  })
);

test("the callee's span is a child of the caller's call span; the caller's annotations, References and services stay with the caller", async () => {
  const spans: Tracer.Span[] = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const events: WideEvent[] = [];
  const worker = serve(seenLive).pipe(
    Layer.provide(Layer.succeed(Greeting, { word: "from the worker's layer" })),
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const answer = await Effect.runPromise(
    call(seen, {}, { metadata: { note: "beside the payload" } }).pipe(
      Effect.annotateLogs({ fromCaller: "log" }),
      Effect.annotateSpans({ fromCaller: "span" }),
      Effect.provideService(Note, "set by the caller"),
      Effect.provideService(Greeting, { word: "from the caller" }),
      Effect.withSpan("caller"),
      Effect.provide(worker),
      Effect.provideService(Tracer.Tracer, tracer)
    )
  );
  const callSpan = spans.find(({ name }) => name === `call ${seen.id}`);
  assert.ok(callSpan !== undefined);
  // The trace crosses: same trace, parented on the call span.
  assert.equal(answer.traceId, callSpan.traceId);
  assert.equal(answer.parentSpanId, callSpan.spanId);
  // The caller's span annotation is on the caller's span only.
  assert.equal(callSpan.attributes.get("fromCaller"), "span");
  assert.ok(!answer.spanAttributes.includes("fromCaller"));
  // Nothing else of the caller's context does.
  assert.ok(!answer.logAnnotations.includes("fromCaller"));
  assert.equal(answer.note, "default");
  assert.equal(answer.greeting, "from the worker's layer");
  assert.equal(events.length, 1);
  assert.ok(!JSON.stringify(events[0]).includes("fromCaller"));
  // What crosses beside the payload: the call's metadata, read from the invocation.
  assert.equal(answer.metadata, '{"note":"beside the payload"}');
});

test("a nested call sends exactly its own metadata, without inheriting or replacing the caller's session marker", async () => {
  const nested = defineFunction({
    description: "Returns metadata exactly as this call supplied it.",
    id: "test::nested-metadata",
    input: Schema.Struct({}),
    output: Schema.String,
  });
  const outer = defineFunction({
    description: "Calls the metadata reader from a marked invocation.",
    error: CallFailed,
    id: "test::outer-metadata",
    input: Schema.Struct({}),
    output: Schema.Struct({ explicit: Schema.String, absent: Schema.String }),
  });
  const nestedLive = implement(nested, () =>
    Effect.gen(function* readNestedMetadata() {
      const invocation = yield* CurrentInvocation;
      return JSON.stringify(invocation?.metadata ?? null);
    })
  );
  const nestedMetadata = {
    __harness_session: "nested-session",
    note: "nested-value",
  };
  const outerLive = implement(outer, () =>
    Effect.gen(function* callTwice() {
      return {
        explicit: yield* call(nested, {}, { metadata: nestedMetadata }),
        absent: yield* call(nested, {}),
      };
    })
  );
  const worker = serve(nestedLive, outerLive).pipe(
    Layer.provideMerge(testLayer())
  );
  const answer = await Effect.runPromise(
    call(outer, {}, { metadata: { __harness_session: "outer-session" } }).pipe(
      Effect.provide(worker)
    )
  );
  assert.equal(answer.explicit, JSON.stringify(nestedMetadata));
  assert.equal(answer.absent, "null");
});
