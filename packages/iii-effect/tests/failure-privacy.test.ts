/* oxlint-disable max-classes-per-file -- one error schema for each wire test path. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import * as OtelTracer from "@effect/opentelemetry/OtelTracer";
import { redactAndTruncate } from "@iii-dev/helpers/observability";
import { TraceFlags, trace } from "@opentelemetry/api";
import type { Span, Tracer as OtelTracerApi } from "@opentelemetry/api";
import {
  Cause,
  Context,
  Effect,
  ErrorReporter,
  Exit,
  Layer,
  Schema,
  Scope,
} from "effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { test } from "vitest";

import { publicInRedactedFailure } from "../src/contract-entry.ts";
import type { FunctionSpec } from "../src/contract.ts";
import { failureDetail } from "../src/failure-detail-contract.ts";
import {
  FAILURE_DETAIL_MAX_BYTES,
  FAILURE_DETAIL_MAX_ENTRIES,
  FAILURE_DETAIL_TTL_MS,
  failureCallerOf,
  makeFailureDetailStore,
} from "../src/failure-details.ts";
import type { FailureCaller } from "../src/failure-details.ts";
import {
  FAILURE_DETAIL_TIMEOUT_MS,
  HARNESS_SESSION_METADATA_KEY,
  isSafeFailureId,
} from "../src/failure-identifiers.ts";
import {
  currentFailureWireMode,
  setFailureWireModeForTests,
} from "../src/failure-wire-mode.ts";
import {
  CallFailed,
  call,
  CurrentInvocation,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import { IIIWorker } from "../src/service.ts";
import { eventText } from "../src/test-layer.ts";
import { cleanTracer } from "../src/tracer.ts";
import { callFailure } from "../src/wire-call.ts";
import {
  Denied,
  CallerUnanswered,
  Held,
  InvalidInput,
  RulesUnavailable,
  wireError,
} from "../src/wire.ts";
import { callFailure as mainCallFailure } from "./fixtures/main-wire-call.ts";

const SENTINEL = "SENTINEL-PRIVATE-9483";
const PRIVATE_ACCOUNT_ID = "accounts::private-9483";

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json);
type JsonRecord = Record<string, Schema.Json>;

const recordOf = (value: Schema.Json | undefined): JsonRecord | undefined =>
  value === undefined
    ? undefined
    : Option.getOrUndefined(
        Schema.decodeUnknownOption(JsonRecordSchema)(value)
      );

const recordFromJson = (source: string): JsonRecord | undefined =>
  Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.fromJsonString(JsonRecordSchema))(source)
  );

const makeStore = () => Effect.runSync(makeFailureDetailStore());

const neverResolve = (
  _reference: string
): Effect.Effect<Schema.Json, CallFailed> => Effect.never;

class PrivateAnswer extends Schema.TaggedError<PrivateAnswer>()(
  "PrivateAnswer",
  {
    account_id: Schema.String,
    invalid_id: publicInRedactedFailure(Schema.String),
    amount: Schema.Finite,
    free: Schema.String,
    free_opted_in: publicInRedactedFailure(Schema.String),
    mode: Schema.Literals(["retry", "stop"]),
    attempts: publicInRedactedFailure(Schema.Int),
    paid: Schema.Boolean,
    retryable: publicInRedactedFailure(Schema.Boolean),
    item_id: publicInRedactedFailure(Schema.String),
    nested: Schema.Struct({
      account_id: Schema.String,
      free: Schema.String,
      state: Schema.Literals(["open", "closed"]),
      service_id: publicInRedactedFailure(Schema.String),
    }),
  }
) {
  override get message() {
    return `remote service rejected ${this.free}`;
  }
}

const privateAnswer = () =>
  new PrivateAnswer({
    account_id: PRIVATE_ACCOUNT_ID,
    invalid_id: SENTINEL,
    amount: 87.65,
    attempts: 3,
    free: SENTINEL,
    free_opted_in: SENTINEL,
    item_id: "items::one",
    mode: "stop",
    paid: true,
    nested: {
      account_id: PRIVATE_ACCOUNT_ID,
      free: SENTINEL,
      service_id: "third-party-service",
      state: "closed",
    },
    retryable: true,
  });

class CompleteFailure extends Schema.TaggedError<CompleteFailure>()(
  "CompleteFailure",
  {
    id: publicInRedactedFailure(Schema.String),
    status: Schema.Literals(["ready", "stopped"]),
  }
) {}

class DefaultedSiblingFailure extends Schema.Class<DefaultedSiblingFailure>(
  "DefaultedSiblingFailure"
)({
  _tag: Schema.Literal("DefaultedSiblingFailure"),
  reason: Schema.optionalKey(Schema.String),
  retry_after: Schema.optionalKey(Schema.Finite).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(0))
  ),
}) {}

class OptionalFieldFailure extends Schema.TaggedError<OptionalFieldFailure>()(
  "OptionalFieldFailure",
  {
    reason: Schema.optionalKey(Schema.String),
    status: Schema.Literal("ready"),
  }
) {}

class NestedOptionalFailure extends Schema.TaggedError<NestedOptionalFailure>()(
  "NestedOptionalFailure",
  {
    nested: Schema.Struct({
      reason: Schema.optionalKey(Schema.String),
      status: Schema.Literal("ready"),
    }),
  }
) {}

class DynamicTagFailure extends Schema.Class<DynamicTagFailure>(
  "DynamicTagFailure"
)({
  _tag: Schema.String,
  reason: Schema.String,
}) {}

class ArrayFailure extends Schema.TaggedError<ArrayFailure>()("ArrayFailure", {
  items: publicInRedactedFailure(Schema.Array(Schema.String)),
}) {}

class NestedCallFailed extends Schema.TaggedError<NestedCallFailed>()(
  "NestedCallFailed",
  {
    nested: Schema.Struct({
      _tag: Schema.Literal("CallFailed"),
      code: Schema.String,
    }),
  }
) {}

const inner = defineFunction({
  description: "Fails with a structured service answer.",
  error: PrivateAnswer,
  id: "privacy::inner",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const complete = defineFunction({
  description: "Has only public identifiers and literal fields.",
  error: CompleteFailure,
  id: "privacy::complete",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const completeUnion = defineFunction({
  description: "Declares a union that includes the complete public failure.",
  error: Schema.Union([PrivateAnswer, CompleteFailure]),
  id: "privacy::complete-union",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const defaultedSibling = defineFunction({
  description: "Has a decoding default beside a withheld field.",
  error: DefaultedSiblingFailure,
  id: "privacy::defaulted-sibling",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const optionalField = defineFunction({
  description: "Has an optional field that may be withheld.",
  error: OptionalFieldFailure,
  id: "privacy::optional-field",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const optionalUnion = defineFunction({
  description: "Has one complete branch and one branch with a withheld field.",
  error: Schema.Union([CompleteFailure, OptionalFieldFailure]),
  id: "privacy::optional-union",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const nestedOptional = defineFunction({
  description: "Has a nested optional field that may be withheld.",
  error: NestedOptionalFailure,
  id: "privacy::nested-optional",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const dynamicTag = defineFunction({
  description: "Has a free-string failure tag that must not become a code.",
  error: DynamicTagFailure,
  id: "privacy::dynamic-tag",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const arrayFailureSpec = defineFunction({
  description: "Has an array field that must remain withheld.",
  error: ArrayFailure,
  id: "privacy::array-failure",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const nestedCodeSpec = defineFunction({
  description: "Contains a nested CallFailed-shaped object.",
  error: NestedCallFailed,
  id: "privacy::nested-code",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const keeper = defineFunction({
  description: "Starts the worker's first serve scope.",
  id: "privacy::keeper",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const keeperLive = implement(keeper, () => Effect.succeed({ ok: true }));

const outer = defineFunction({
  description: "Calls the failing function and passes on its typed failure.",
  error: Schema.Union([PrivateAnswer, CallFailed]),
  id: "privacy::outer",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const caller = defineFunction({
  description:
    "Calls a failing function from an invocation with a harness session.",
  error: Schema.Union([PrivateAnswer, CallFailed]),
  id: "privacy::caller",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const detailFlood = defineFunction({
  description:
    "Checks that failed detail reads do not displace stored details.",
  error: CallFailed,
  id: "privacy::detail-flood",
  input: Schema.Struct({}),
  output: Schema.Boolean,
});

const interruptionProbe = defineFunction({
  description: "Checks that canceling a detail read interrupts its caller.",
  id: "privacy::interruption-probe",
  input: Schema.Struct({}),
  output: Schema.Boolean,
});

const metadataProbe = defineFunction({
  description: "Checks whether scalar metadata exposes a detail-bound failure.",
  id: "privacy::metadata-probe",
  input: Schema.Struct({ metadata: Schema.Json }),
  output: Schema.Boolean,
});

test("the generated detail route is internal, not read-only and unobservable", () => {
  const route = failureDetail("privacy");
  const internalKey: keyof typeof route = "internal";
  assert.equal(route.id, "privacy::failure-detail");
  assert.equal(route[internalKey], true);
  assert.equal(route.readOnly, undefined);
  assert.equal(route.onBehalf, "nobody_else");
  assert.equal(route.observable, false);
  assert.notEqual(route.private, true);
  assert.notEqual(route.callers, "app");
});

test("a worker cannot register any function ending in the reserved failure-detail suffix", async () => {
  const shadow = defineFunction({
    description: "Attempts to register another worker's failure-detail id.",
    id: "another-worker::failure-detail",
    input: Schema.Struct({}),
    output: Schema.Struct({ secret: Schema.String }),
  });
  const worker = serve(
    implement(shadow, () => Effect.succeed({ secret: SENTINEL }))
  ).pipe(Layer.provideMerge(testLayer({ name: "privacy" })));
  const result = await Effect.runPromiseExit(
    Effect.scoped(Layer.build(worker))
  );
  assert.ok(Exit.isFailure(result));
  assert.match(String(Cause.squash(result.cause)), /reserved.*failure-detail/u);
});

test("a second serve after an early close registers a live detail store", async () => {
  const restore = setFailureWireModeForTests("redacted");
  try {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* reServe() {
          const context = yield* Layer.build(
            testLayer({
              caller: {
                function: "privacy::caller",
                invocation: "caller-1",
                worker: "harness",
              },
              name: "privacy",
            })
          );
          const service = Context.get(context, IIIWorker);
          const provideWorker = <R>(
            layer: Layer.Layer<never, never, R | IIIWorker>
          ) => layer.pipe(Layer.provide(Layer.succeed(IIIWorker, service)));

          const firstScope = yield* Scope.make();
          yield* Layer.buildWithScope(
            serve(keeperLive).pipe(provideWorker),
            firstScope
          );
          yield* Scope.close(firstScope, Exit.void);

          const secondScope = yield* Scope.make();
          yield* Layer.buildWithScope(
            serve(innerLive).pipe(provideWorker),
            secondScope
          );
          const outcome = yield* Effect.result(
            call(inner, {}).pipe(Effect.provideContext(context))
          );
          yield* Scope.close(secondScope, Exit.void);
          return outcome;
        })
      )
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof PrivateAnswer
    );
    assert.equal(result.failure.free, SENTINEL);
  } finally {
    restore();
  }
});

test("a failure in the generated detail route is not recorded as another detail", async () => {
  const restore = setFailureWireModeForTests("redacted");
  const route = failureDetail("privacy");
  const floodLive = implement(detailFlood, () =>
    Effect.gen(function* detailFloodHandler() {
      const client = yield* IIIWorker;
      const invoke = (functionId: string, payload: Schema.Json) =>
        client.invoke({
          dispatch: undefined,
          functionId,
          metadata: undefined,
          namespace: undefined,
          payload,
          timeout: undefined,
        });
      const failed = yield* Effect.exit(invoke(inner.id, {}));
      if (!Exit.isFailure(failed)) {
        return false;
      }
      const failure = Cause.findErrorOption(failed.cause);
      if (failure._tag !== "Some" || !(failure.value instanceof CallFailed)) {
        return false;
      }
      const body = recordFromJson(failure.value.message);
      const reference = Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.String)(body?.reference)
      );
      assert.ok(
        reference !== undefined,
        "the inner failure needs a detail reference"
      );
      for (let index = 0; index < FAILURE_DETAIL_MAX_ENTRIES; index += 1) {
        yield* Effect.exit(
          invoke(route.id, { reference: index.toString(16).padStart(32, "0") })
        );
      }
      const detail = yield* Effect.exit(invoke(route.id, { reference }));
      return Exit.isSuccess(detail);
    })
  );
  const worker = serve(innerLive, floodLive).pipe(
    Layer.provideMerge(
      testLayer({
        caller: {
          function: "harness::tool",
          invocation: "harness-invocation",
          worker: "harness",
        },
        name: "privacy",
      })
    )
  );
  try {
    const retained = await Effect.runPromise(
      call(detailFlood, {}).pipe(Effect.provide(worker))
    );
    assert.equal(retained, true);
  } finally {
    restore();
  }
});

test("a nested call with scalar or array metadata does not resolve details for present session markers", async () => {
  const restore = setFailureWireModeForTests("redacted");
  let detailReads = 0;
  const metadataSeen: Schema.Json[] = [];
  const innerWithMetadata = implement(inner, () =>
    Effect.gen(function* captureMetadata() {
      const invocation = yield* CurrentInvocation;
      const metadata = Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.Json)(invocation?.metadata)
      );
      if (metadata !== undefined) {
        metadataSeen.push(metadata);
      }
      return yield* Effect.fail(privateAnswer());
    })
  );
  const probeLive = implement(metadataProbe, ({ metadata }) =>
    call(inner, {}, { metadata }).pipe(
      Effect.match({
        onFailure: (failure) =>
          failure instanceof PrivateAnswer && failure.free === SENTINEL,
        onSuccess: () => false,
      })
    )
  );
  const worker = serve(innerWithMetadata, probeLive).pipe(
    Layer.provideMerge(
      testLayer({
        caller: {
          function: "harness::tool",
          invocation: "harness-invocation",
          worker: "harness",
        },
        intercept: ({ functionId }, proceed) =>
          functionId === failureDetail("privacy").id
            ? Effect.sync(() => {
                detailReads += 1;
              }).pipe(Effect.andThen(proceed))
            : proceed,
        name: "privacy",
      })
    )
  );
  try {
    const cases = [
      { metadata: "opaque", session: "session-scalar" },
      { metadata: ["opaque"], session: "session-scalar" },
      { metadata: "opaque", session: 12 },
      { metadata: ["opaque"], session: 12 },
    ] satisfies { metadata: Schema.Json; session: Schema.Json }[];
    const exposed = await Promise.all(
      cases.map(
        async ({ metadata, session }) =>
          await Effect.runPromise(
            call(
              metadataProbe,
              { metadata },
              { metadata: { __harness_session: session } }
            ).pipe(Effect.provide(worker))
          )
      )
    );
    assert.deepEqual(exposed, [false, false, false, false]);
    assert.equal(metadataSeen.length, 4);
    assert.equal(metadataSeen.includes("opaque"), true);
    assert.equal(
      metadataSeen.some(
        (metadata) => Array.isArray(metadata) && metadata[0] === "opaque"
      ),
      true
    );
    assert.equal(detailReads, 0);
  } finally {
    restore();
  }
});

const innerLive = implement(inner, () => Effect.fail(privateAnswer()));
const outerLive = implement(outer, () =>
  call(inner, {}).pipe(Effect.as({ ok: true }))
);
const failureWireModeWorker = (messages: string[]) =>
  serve(innerLive).pipe(
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId }, proceed) =>
          proceed.pipe(
            Effect.tapError((failure) =>
              Effect.sync(() => {
                if (functionId === inner.id) {
                  messages.push(failure.message);
                }
              })
            )
          ),
        name: "privacy",
      })
    )
  );

interface RecordedSpan {
  readonly attributes: Record<string, Parameters<Span["setAttribute"]>[1]>;
  readonly exceptions: {
    message: string;
    name: string;
    stack: string | undefined;
  }[];
  readonly name: string;
  status: { code: number; message?: string } | undefined;
}

const recording = () => {
  const spans: RecordedSpan[] = [];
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
      const record: RecordedSpan = {
        attributes: {},
        exceptions: [],
        name,
        status: undefined,
      };
      spans.push(record);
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
                  Schema.is(Schema.String)(exception) ? exception : "exception"
                );
          record.exceptions.push({
            message: error.message,
            name: error.name,
            stack: error.stack,
          });
        },
        setAttribute: (key, value) => {
          record.attributes[key] = value;
          return span;
        },
        setAttributes: (attributes) => {
          Object.assign(record.attributes, attributes);
          return span;
        },
        setStatus: (status) => {
          record.status = status;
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

const reporterFor = (
  reports: { code: string; message: string; name: string }[]
) =>
  ErrorReporter.make(({ error }) => {
    const code = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }))(error)
    )?.code;
    reports.push({
      code: code ?? "",
      message: error.message,
      name: error.name,
    });
  });

const callFailureFromMessage = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  message: string
) =>
  Effect.runSyncExit(
    callFailure(
      spec,
      new CallFailed({
        code: "invocation_failed",
        functionId: spec.id,
        message,
      })
    )
  );

test("the transition default stays legacy for old callers and the new caller decodes it", () => {
  assert.equal(currentFailureWireMode(), "legacy");
  const restore = setFailureWireModeForTests("legacy");
  try {
    const thrown = wireError(inner, Cause.fail(privateAnswer()));
    const body = recordFromJson(thrown.message);
    assert.ok(body);
    assert.equal(body.redacted, undefined);
    const fields = recordOf(body.failure);
    assert.ok(fields);
    assert.equal(fields.free, SENTINEL);
    const failed = new CallFailed({
      code: "invocation_failed",
      functionId: inner.id,
      message: thrown.message,
    });
    const exit = Effect.runSyncExit(callFailure(inner, failed));
    assert.ok(Exit.isFailure(exit));
    const received = Cause.findErrorOption(exit.cause);
    assert.ok(
      received._tag === "Some" && received.value instanceof PrivateAnswer
    );
    assert.equal(received.value.free, SENTINEL);
  } finally {
    restore();
  }
});

test("a redacted failure with required fields withheld is not rebuilt with invented values", () => {
  const thrown = wireError(inner, Cause.fail(privateAnswer()), {
    format: "redacted",
  });
  assert.equal(thrown.message.includes(PRIVATE_ACCOUNT_ID), false);
  const failed = new CallFailed({
    code: "invocation_failed",
    functionId: inner.id,
    message: thrown.message,
  });
  const exit = Effect.runSyncExit(callFailure(inner, failed));
  assert.ok(Exit.isFailure(exit));
  const received = Cause.findErrorOption(exit.cause);
  assert.ok(
    received._tag === "Some" && received.value instanceof CallFailed,
    received._tag === "Some"
      ? String(received.value)
      : "caller received no failure"
  );
  assert.equal(received.value.code, "redacted_failure");
  assert.match(received.value.message, /PrivateAnswer.*PrivateAnswer/u);
  assert.doesNotMatch(received.value.message, new RegExp(SENTINEL, "u"));
  assert.doesNotMatch(received.value.message, /paid.*false|amount.*0/u);
});

test("only a complete redacted form is decoded into a typed failure", () => {
  const defaultedValue = new DefaultedSiblingFailure({
    _tag: "DefaultedSiblingFailure",
    reason: SENTINEL,
    retry_after: 30,
  });
  const defaultedThrown = wireError(
    defaultedSibling,
    Cause.fail(defaultedValue),
    { format: "redacted" }
  );
  const defaultedBody = recordFromJson(defaultedThrown.message);
  assert.ok(defaultedBody);
  const defaultedExit = callFailureFromMessage(
    defaultedSibling,
    defaultedThrown.message
  );
  assert.ok(Exit.isFailure(defaultedExit));
  const defaulted = Cause.findErrorOption(defaultedExit.cause);
  assert.ok(
    defaulted._tag === "Some" && defaulted.value instanceof CallFailed,
    defaulted._tag === "Some"
      ? `caller received ${JSON.stringify(defaulted.value)}`
      : "caller received no failure"
  );
  assert.equal(defaulted.value.code, "redacted_failure");
  assert.equal(defaultedBody.complete, false);

  const optionalSet = new OptionalFieldFailure({
    reason: SENTINEL,
    status: "ready",
  });
  const optionalSetThrown = wireError(optionalField, Cause.fail(optionalSet), {
    format: "redacted",
  });
  const optionalSetExit = callFailureFromMessage(
    optionalField,
    optionalSetThrown.message
  );
  assert.ok(Exit.isFailure(optionalSetExit));
  const optionalSetFailure = Cause.findErrorOption(optionalSetExit.cause);
  assert.ok(
    optionalSetFailure._tag === "Some" &&
      optionalSetFailure.value instanceof CallFailed
  );
  assert.equal(optionalSetFailure.value.code, "redacted_failure");

  const optionalAbsent = new OptionalFieldFailure({ status: "ready" });
  const optionalAbsentEncoded =
    Schema.encodeUnknownSync(OptionalFieldFailure)(optionalAbsent);
  const optionalAbsentThrown = wireError(
    optionalField,
    Cause.fail(optionalAbsent),
    { format: "redacted" }
  );
  const optionalAbsentBody = recordFromJson(optionalAbsentThrown.message);
  assert.ok(optionalAbsentBody);
  const optionalAbsentFields = recordOf(optionalAbsentBody.failure);
  assert.ok(optionalAbsentFields);
  assert.deepEqual(
    Object.keys(optionalAbsentFields).toSorted(),
    Object.keys(optionalAbsentEncoded).toSorted()
  );
  const optionalAbsentExit = callFailureFromMessage(
    optionalField,
    optionalAbsentThrown.message
  );
  assert.ok(Exit.isFailure(optionalAbsentExit));
  const optionalAbsentFailure = Cause.findErrorOption(optionalAbsentExit.cause);
  assert.ok(
    optionalAbsentFailure._tag === "Some" &&
      optionalAbsentFailure.value instanceof OptionalFieldFailure
  );
  assert.equal(Object.hasOwn(optionalAbsentFailure.value, "reason"), false);
  assert.equal(optionalAbsentBody.complete, true);

  const nestedValue = new NestedOptionalFailure({
    nested: { reason: SENTINEL, status: "ready" },
  });
  const nestedThrown = wireError(nestedOptional, Cause.fail(nestedValue), {
    format: "redacted",
  });
  const nestedExit = callFailureFromMessage(
    nestedOptional,
    nestedThrown.message
  );
  assert.ok(Exit.isFailure(nestedExit));
  const nestedFailure = Cause.findErrorOption(nestedExit.cause);
  assert.ok(
    nestedFailure._tag === "Some" && nestedFailure.value instanceof CallFailed
  );
  assert.equal(nestedFailure.value.code, "redacted_failure");

  const unionCompleteValue = new CompleteFailure({
    id: "safe-id",
    status: "ready",
  });
  const unionCompleteThrown = wireError(
    optionalUnion,
    Cause.fail(unionCompleteValue),
    { format: "redacted" }
  );
  const unionCompleteBody = recordFromJson(unionCompleteThrown.message);
  assert.ok(unionCompleteBody);
  const unionCompleteFields = recordOf(unionCompleteBody.failure);
  assert.ok(unionCompleteFields);
  const unionCompleteEncoded =
    Schema.encodeUnknownSync(CompleteFailure)(unionCompleteValue);
  assert.deepEqual(
    Object.keys(unionCompleteFields).toSorted(),
    Object.keys(unionCompleteEncoded).toSorted()
  );
  const unionCompleteExit = callFailureFromMessage(
    optionalUnion,
    unionCompleteThrown.message
  );
  assert.ok(Exit.isFailure(unionCompleteExit));
  const unionCompleteFailure = Cause.findErrorOption(unionCompleteExit.cause);
  assert.ok(
    unionCompleteFailure._tag === "Some" &&
      unionCompleteFailure.value instanceof CompleteFailure
  );
  assert.equal(unionCompleteBody.complete, true);

  const unionWithheldThrown = wireError(
    optionalUnion,
    Cause.fail(optionalSet),
    { format: "redacted" }
  );
  const unionWithheldBody = recordFromJson(unionWithheldThrown.message);
  assert.ok(unionWithheldBody);
  const unionWithheldExit = callFailureFromMessage(
    optionalUnion,
    unionWithheldThrown.message
  );
  assert.ok(Exit.isFailure(unionWithheldExit));
  const unionWithheldFailure = Cause.findErrorOption(unionWithheldExit.cause);
  assert.ok(
    unionWithheldFailure._tag === "Some" &&
      unionWithheldFailure.value instanceof CallFailed
  );
  assert.equal(unionWithheldFailure.value.code, "redacted_failure");
  assert.equal(unionWithheldBody.complete, false);

  const missingStatement = { ...unionCompleteBody };
  Reflect.deleteProperty(missingStatement, "complete");
  const missingStatementExit = callFailureFromMessage(
    optionalUnion,
    JSON.stringify(missingStatement)
  );
  assert.ok(Exit.isFailure(missingStatementExit));
  const missingStatementFailure = Cause.findErrorOption(
    missingStatementExit.cause
  );
  assert.ok(
    missingStatementFailure._tag === "Some" &&
      missingStatementFailure.value instanceof CallFailed
  );
  assert.equal(missingStatementFailure.value.code, "redacted_failure");
});

test("complete public literals, unions and safe identifiers keep their real values", () => {
  const ids = [
    "a".repeat(64),
    "550e8400-e29b-41d4-a716-446655440000",
    "14155552671",
    "lowercase-name-2",
    "a".repeat(128),
  ];
  for (const id of ids) {
    assert.equal(isSafeFailureId(id), true, id);
    for (const spec of [complete, completeUnion]) {
      const thrown = wireError(
        spec,
        Cause.fail(new CompleteFailure({ id, status: "stopped" })),
        { format: "redacted" }
      );
      const body = recordFromJson(thrown.message);
      assert.ok(body);
      assert.equal(body.complete, true);
      const fields = recordOf(body.failure);
      assert.ok(fields);
      assert.equal(fields.id, id);
      assert.equal(fields.status, "stopped");
      const failed = new CallFailed({
        code: "invocation_failed",
        functionId: spec.id,
        message: thrown.message,
      });
      const exit = Effect.runSyncExit(callFailure(spec, failed));
      assert.ok(Exit.isFailure(exit));
      const received = Cause.findErrorOption(exit.cause);
      assert.ok(
        received._tag === "Some" && received.value instanceof CompleteFailure
      );
      assert.equal(received.value.id, id);
      assert.equal(received.value.status, "stopped");
    }
  }
  assert.equal(isSafeFailureId("a".repeat(256)), true);
  assert.equal(isSafeFailureId("a".repeat(257)), false);
  assert.equal(isSafeFailureId("UPPERCASE"), false);
});

test("an older caller ignores the completeness field in a redacted envelope", () => {
  const thrown = wireError(
    complete,
    Cause.fail(new CompleteFailure({ id: "safe-id", status: "ready" })),
    { format: "redacted" }
  );
  const body = recordFromJson(thrown.message);
  assert.ok(body);
  const withCompleteness = { ...body, complete: true };
  const exit = Effect.runSyncExit(
    mainCallFailure(
      complete,
      new CallFailed({
        code: "invocation_failed",
        functionId: complete.id,
        message: JSON.stringify(withCompleteness),
      })
    )
  );
  assert.ok(Exit.isFailure(exit));
  const failure = Cause.findErrorOption(exit.cause);
  assert.ok(
    failure._tag === "Some" && failure.value instanceof CompleteFailure
  );
  assert.equal(failure.value.id, "safe-id");
});

test("a nonliteral failure tag is never used as a code, message or span value", async () => {
  const thrown = wireError(
    dynamicTag,
    Cause.fail(
      new DynamicTagFailure({
        _tag: SENTINEL,
        reason: SENTINEL,
      })
    ),
    { format: "redacted" }
  );
  const body = recordFromJson(thrown.message);
  assert.ok(body);
  assert.equal(body.code, "Failure");
  assert.doesNotMatch(thrown.message, new RegExp(SENTINEL, "u"));

  const { spans, tracer } = recording();
  const tracerLayer = cleanTracer.pipe(
    Layer.provide(Layer.succeed(OtelTracer.OtelTracer, tracer))
  );
  await Effect.runPromiseExit(
    Effect.sync(() => {
      throw thrown;
    }).pipe(
      Effect.withSpan("sdk invocation failure"),
      Effect.provide(tracerLayer)
    )
  );
  assert.ok(spans.length > 0);
  assert.doesNotMatch(JSON.stringify(spans), new RegExp(SENTINEL, "u"));
});

test("arrays remain withheld and a nested CallFailed tag cannot make its code public", () => {
  const arrayThrown = wireError(
    arrayFailureSpec,
    Cause.fail(new ArrayFailure({ items: [SENTINEL] })),
    { format: "redacted" }
  );
  const arrayBody = recordFromJson(arrayThrown.message);
  assert.ok(arrayBody);
  const arrayFields = recordOf(arrayBody.failure);
  assert.ok(arrayFields);
  assert.equal(arrayFields.items, undefined);
  assert.doesNotMatch(arrayThrown.message, new RegExp(SENTINEL, "u"));
  const arrayExit = Effect.runSyncExit(
    callFailure(
      arrayFailureSpec,
      new CallFailed({
        code: "invocation_failed",
        functionId: arrayFailureSpec.id,
        message: arrayThrown.message,
      })
    )
  );
  assert.ok(Exit.isFailure(arrayExit));
  const arrayFailure = Cause.findErrorOption(arrayExit.cause);
  assert.ok(
    arrayFailure._tag === "Some" && arrayFailure.value instanceof CallFailed
  );
  assert.equal(arrayFailure.value.code, "redacted_failure");

  const nestedThrown = wireError(
    nestedCodeSpec,
    Cause.fail(
      new NestedCallFailed({
        nested: { _tag: "CallFailed", code: SENTINEL },
      })
    ),
    { format: "redacted" }
  );
  assert.doesNotMatch(nestedThrown.message, new RegExp(SENTINEL, "u"));
  const nestedBody = recordFromJson(nestedThrown.message);
  assert.ok(nestedBody);
  const nestedFields = recordOf(nestedBody.failure);
  assert.ok(nestedFields);
  const nested = recordOf(nestedFields.nested);
  assert.ok(nested);
  assert.equal(nested.code, undefined);
});

test("redacted built-in failures require the tag's stable code", () => {
  const builtIns = [
    ["CallerUnanswered", "caller_unanswered"],
    ["Denied", "denied"],
    ["FailureDetailUnavailable", "FailureDetailUnavailable"],
    ["Held", "held"],
    ["Interrupted", "interrupted"],
    ["InvalidInput", "invalid_input"],
    ["RulesUnavailable", "rules_unavailable"],
  ] as const;
  for (const [tag, code] of builtIns) {
    const makeFailure = (envelopeCode: string) =>
      new CallFailed({
        code: "invocation_failed",
        functionId: inner.id,
        message: JSON.stringify({
          "iii-effect": 1,
          code: envelopeCode,
          failure: { _tag: tag },
          origin: inner.id,
          redacted: true,
        }),
      });
    const valid = Effect.runSyncExit(callFailure(inner, makeFailure(code)));
    assert.ok(Exit.isFailure(valid));
    const validFailure = Cause.findErrorOption(valid.cause);
    assert.ok(
      validFailure._tag === "Some" && validFailure.value instanceof CallFailed
    );
    assert.equal(validFailure.value.code, code);

    const mismatched = Effect.runSyncExit(
      callFailure(inner, makeFailure(code === "denied" ? "held" : "denied"))
    );
    assert.ok(Exit.isFailure(mismatched));
    const mismatchedFailure = Cause.findErrorOption(mismatched.cause);
    assert.ok(
      mismatchedFailure._tag === "Some" &&
        mismatchedFailure.value instanceof CallFailed
    );
    assert.equal(mismatchedFailure.value.code, "undecodable_failure");
  }
});

test("the main caller still reads built-in refusals while the writer uses redacted mode", () => {
  const cases = [
    [new CallerUnanswered({ message: SENTINEL }), "caller_unanswered"],
    [new Denied({ message: SENTINEL }), "denied"],
    [new Held({ message: SENTINEL }), "held"],
    [new InvalidInput({ message: SENTINEL }), "invalid_input"],
    [new RulesUnavailable({ message: SENTINEL }), "rules_unavailable"],
  ] as const;
  const failures = [
    ...cases.map(([failure, code]) => [failure, code] as const),
    [undefined, "interrupted"] as const,
  ];
  for (const [failure, code] of failures) {
    const thrown = wireError(
      inner,
      failure === undefined ? Cause.interrupt() : Cause.fail(failure),
      { format: "redacted" }
    );
    const body = recordFromJson(thrown.message);
    assert.ok(body);
    const own = recordOf(body.error);
    assert.ok(own);
    assert.equal(own.code, code);
    assert.equal(body.redacted, undefined);
    const result = Effect.runSyncExit(
      mainCallFailure(
        inner,
        new CallFailed({
          code: "invocation_failed",
          functionId: inner.id,
          message: thrown.message,
        })
      )
    );
    assert.ok(Exit.isFailure(result));
    const received = Cause.findErrorOption(result.cause);
    assert.ok(received._tag === "Some" && received.value instanceof CallFailed);
    assert.equal(received.value.code, code);
    assert.ok(received.value.message.length > 0);
    assert.doesNotMatch(received.value.message, new RegExp(SENTINEL, "u"));
  }
});

test("a redacted CallFailed fallback retains its stable code", () => {
  const code = "TIMEOUT";
  const failure = new CallFailed({
    code,
    functionId: inner.id,
    message: SENTINEL,
  });
  const thrown = wireError(outer, Cause.fail(failure), {
    format: "redacted",
    reference: "0123456789abcdef0123456789abcdef",
  });
  const body = recordFromJson(thrown.message);
  assert.ok(body);
  assert.equal(body.code, code);
  const fields = recordOf(body.failure);
  assert.ok(fields);
  assert.equal(fields.code, code);
  assert.doesNotMatch(thrown.message, new RegExp(SENTINEL, "u"));

  const fallback = Effect.runSyncExit(
    callFailure(
      outer,
      new CallFailed({
        code: "invocation_failed",
        functionId: outer.id,
        message: thrown.message,
      })
    )
  );
  assert.ok(Exit.isFailure(fallback));
  const received = Cause.findErrorOption(fallback.cause);
  assert.ok(received._tag === "Some" && received.value instanceof CallFailed);
  assert.equal(received.value.code, "redacted_failure");
  assert.match(received.value.message, /CallFailed \(code TIMEOUT\)/u);
  assert.doesNotMatch(received.value.message, new RegExp(SENTINEL, "u"));

  const forged = recordFromJson(thrown.message);
  assert.ok(forged);
  const mismatched = Effect.runSyncExit(
    callFailure(
      outer,
      new CallFailed({
        code: "invocation_failed",
        functionId: outer.id,
        message: JSON.stringify({ ...forged, code: "FORBIDDEN" }),
      })
    )
  );
  assert.ok(Exit.isFailure(mismatched));
  const rejected = Cause.findErrorOption(mismatched.cause);
  assert.ok(rejected._tag === "Some" && rejected.value instanceof CallFailed);
  assert.equal(rejected.value.code, "undecodable_failure");
});

test("redacted mode does not expose unencodable failures or defects", () => {
  const causes = [
    Cause.fail(
      new CallFailed({
        code: "TIMEOUT",
        functionId: inner.id,
        message: SENTINEL,
      })
    ),
    Cause.die(new Error(SENTINEL)),
  ];
  for (const cause of causes) {
    const thrown = wireError(inner, cause, { format: "redacted" });
    assert.match(thrown.message, /^\{"iii-effect":/u);
    assert.doesNotMatch(thrown.message, new RegExp(SENTINEL, "u"));
    assert.doesNotMatch(thrown.stack ?? "", new RegExp(SENTINEL, "u"));
    const body = recordFromJson(thrown.message);
    assert.ok(body);
    assert.equal(body.origin, inner.id);
    assert.deepEqual(recordOf(body.error), {
      code: "invocation_failed",
      message: "[redacted]",
    });
    const surfaced = Effect.runSyncExit(
      callFailure(
        inner,
        new CallFailed({
          code: "invocation_failed",
          functionId: inner.id,
          message: thrown.message,
        })
      )
    );
    assert.ok(Exit.isFailure(surfaced));
    const received = Cause.findErrorOption(surfaced.cause);
    assert.ok(received._tag === "Some" && received.value instanceof CallFailed);
    assert.equal(received.value.code, "invocation_failed");
    assert.equal(received.value.message, "[redacted]");
  }
});

test("the redacted caller gets the full failure through its one-shot reference without exporting its message", async () => {
  const restore = setFailureWireModeForTests("redacted");
  const { spans, tracer } = recording();
  const events: WideEvent[] = [];
  const sdkMessages: string[] = [];
  const detailPayloadTraces: string[] = [];
  const reports: { code: string; message: string; name: string }[] = [];
  const received: unknown[] = [];
  const explicitSessionMetadata = { __harness_session: "session-1" };
  const outerWithSession = implement(outer, () =>
    call(inner, {}, { metadata: explicitSessionMetadata }).pipe(
      Effect.as({ ok: true })
    )
  );
  const callerLive = implement(caller, () =>
    call(outer, {}, { metadata: explicitSessionMetadata }).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          received.push(failure);
        })
      )
    )
  );

  const worker = serve(innerLive, outerWithSession, callerLive).pipe(
    Layer.provide(ErrorReporter.layer([reporterFor(reports)])),
    Layer.provideMerge(
      testLayer({
        caller: {
          function: "harness::tool",
          invocation: "harness-invocation",
          worker: "harness",
        },
        intercept: ({ functionId }, proceed) =>
          proceed.pipe(
            Effect.tap((output) =>
              functionId === failureDetail("privacy").id
                ? Effect.sync(() => {
                    detailPayloadTraces.push(redactAndTruncate(output).json);
                  })
                : Effect.void
            ),
            Effect.tapError((failed) =>
              Effect.sync(() => {
                if (
                  functionId === inner.id ||
                  functionId === outer.id ||
                  functionId === caller.id
                ) {
                  sdkMessages.push(failed.message);
                }
              })
            )
          ),
        name: "privacy",
        onEvent: (event) => {
          events.push(event);
        },
      })
    ),
    Layer.provideMerge(cleanTracer),
    Layer.provide(Layer.succeed(OtelTracer.OtelTracer, tracer))
  );
  try {
    const result = await Effect.runPromiseExit(
      call(caller, {}, { metadata: { __harness_session: "session-1" } }).pipe(
        Effect.provide(worker)
      )
    );
    assert.ok(Exit.isFailure(result));
    assert.equal(received.length, 1);
    const [full] = received;
    assert.ok(full instanceof PrivateAnswer, JSON.stringify(full));
    assert.equal(full.free, SENTINEL);
    assert.equal(full.free_opted_in, SENTINEL);
    assert.equal(full.message, `remote service rejected ${SENTINEL}`);
    assert.equal(full.mode, "stop");
    assert.equal(full.attempts, 3);
    assert.equal(full.retryable, true);
    assert.equal(full.item_id, "items::one");
    assert.equal(full.amount, 87.65);
    assert.equal(full.paid, true);
    assert.equal(full.account_id, PRIVATE_ACCOUNT_ID);
    assert.equal(full.invalid_id, SENTINEL);
    assert.equal(full.nested.account_id, PRIVATE_ACCOUNT_ID);
    assert.equal(detailPayloadTraces.length, 3);
    assert.deepEqual(detailPayloadTraces, [
      '{"secret":"[REDACTED]"}',
      '{"secret":"[REDACTED]"}',
      '{"secret":"[REDACTED]"}',
    ]);
    assert.ok(
      detailPayloadTraces.every((payload) => !payload.includes(SENTINEL))
    );
    assert.deepEqual(full.nested, {
      account_id: PRIVATE_ACCOUNT_ID,
      free: SENTINEL,
      service_id: "third-party-service",
      state: "closed",
    });
    assert.equal(sdkMessages.length, 3);
    for (const message of sdkMessages) {
      assert.doesNotMatch(message, new RegExp(SENTINEL, "u"));
      const body = recordFromJson(message);
      assert.ok(body);
      assert.equal(body.redacted, true);
      assert.ok(body.reference !== undefined, JSON.stringify(body));
      const fields = recordOf(body.failure);
      assert.ok(fields);
      assert.equal(fields.free, undefined);
      const nested = recordOf(fields.nested);
      assert.ok(nested);
      assert.equal(nested.free, undefined);
    }
    assert.equal(reports.length, 3);
    assert.ok(
      reports.every(
        ({ code, message, name }) =>
          code === "PrivateAnswer" &&
          message === "PrivateAnswer" &&
          name === "PrivateAnswer"
      )
    );
    const wide = eventText(events);
    assert.doesNotMatch(wide, new RegExp(SENTINEL, "u"));
    assert.match(wide, /"failure":"PrivateAnswer"/u);
    assert.doesNotMatch(wide, /"code":"PrivateAnswer"/u);
    const traced = JSON.stringify(spans);
    assert.doesNotMatch(traced, new RegExp(SENTINEL, "u"));
    const failedSpans = spans.filter((span) => span.exceptions.length > 0);
    assert.ok(failedSpans.length > 0);
    for (const span of failedSpans) {
      for (const exception of span.exceptions) {
        assert.equal(exception.name, "PrivateAnswer");
        assert.equal(exception.message, "PrivateAnswer");
        assert.doesNotMatch(String(exception.stack), new RegExp(SENTINEL, "u"));
      }
      assert.equal(span.attributes["error.type"], "PrivateAnswer");
      assert.equal(span.attributes["error.code"], "PrivateAnswer");
      assert.doesNotMatch(
        String(span.status?.message),
        new RegExp(SENTINEL, "u")
      );
    }
    const thrownAtSdk = wireError(inner, Cause.fail(privateAnswer()), {
      format: "redacted",
    });
    assert.doesNotMatch(thrownAtSdk.message, new RegExp(SENTINEL, "u"));
  } finally {
    restore();
  }
});

test("legacy mode makes no generated detail call", async () => {
  const restore = setFailureWireModeForTests("legacy");
  const detailReads: string[] = [];
  const worker = serve(innerLive).pipe(
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId }, proceed) => {
          if (functionId === failureDetail("privacy").id) {
            detailReads.push(functionId);
          }
          return proceed;
        },
        name: "privacy",
      })
    )
  );
  try {
    const result = await Effect.runPromise(
      Effect.result(call(inner, {}).pipe(Effect.provide(worker)))
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof PrivateAnswer
    );
    assert.deepEqual(detailReads, []);
  } finally {
    restore();
  }
});

test("wire mode is captured per worker from the environment when serve starts", async () => {
  const envKey = "III_EFFECT_FAILURE_WIRE_MODE";
  const original = process.env[envKey];
  const redactedMessages: string[] = [];
  const legacyMessages: string[] = [];
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* separateModes() {
          const redactedScope = yield* Scope.make();
          process.env[envKey] = "redacted";
          const redactedContext = yield* Layer.buildWithScope(
            failureWireModeWorker(redactedMessages),
            redactedScope
          );
          const legacyScope = yield* Scope.make();
          process.env[envKey] = "legacy";
          const legacyContext = yield* Layer.buildWithScope(
            failureWireModeWorker(legacyMessages),
            legacyScope
          );
          // Changing this process setting after startup cannot switch the first worker.
          process.env[envKey] = "legacy";
          yield* Effect.exit(
            call(inner, {}).pipe(Effect.provideContext(redactedContext))
          );
          yield* Effect.exit(
            call(inner, {}).pipe(Effect.provideContext(legacyContext))
          );
          yield* Scope.close(legacyScope, Exit.void);
          yield* Scope.close(redactedScope, Exit.void);
        })
      )
    );
  } finally {
    if (original === undefined) {
      Reflect.deleteProperty(process.env, envKey);
    } else {
      process.env[envKey] = original;
    }
  }
  assert.equal(redactedMessages.length, 1);
  assert.equal(legacyMessages.length, 1);
  const redacted = recordFromJson(redactedMessages[0] ?? "");
  const legacy = recordFromJson(legacyMessages[0] ?? "");
  assert.ok(redacted);
  assert.ok(legacy);
  assert.equal(redacted.redacted, true);
  assert.equal(legacy.redacted, undefined);
  assert.match(JSON.stringify(legacy.failure), new RegExp(SENTINEL, "u"));
  assert.doesNotMatch(JSON.stringify(redacted), new RegExp(SENTINEL, "u"));
});

test("a hub does not store its redacted_failure fallback as detail", async () => {
  const restore = setFailureWireModeForTests("redacted");
  let detailReads = 0;
  let outerWireMessage = "";
  const worker = serve(innerLive, outerLive).pipe(
    Layer.provideMerge(
      testLayer({
        caller: {
          function: "harness::tool",
          invocation: "harness-invocation",
          worker: "harness",
        },
        intercept: ({ functionId }, proceed) => {
          if (functionId === failureDetail("privacy").id) {
            detailReads += 1;
            return Effect.fail(
              new CallFailed({
                code: "FORBIDDEN",
                functionId,
                message: "detail read refused",
              })
            );
          }
          return proceed.pipe(
            Effect.tapError((failure) =>
              Effect.sync(() => {
                if (functionId === outer.id) {
                  outerWireMessage = failure.message;
                }
              })
            )
          );
        },
        name: "privacy",
      })
    )
  );
  try {
    const result = await Effect.runPromiseExit(
      call(outer, {}).pipe(Effect.provide(worker))
    );
    assert.ok(Exit.isFailure(result));
    assert.equal(
      detailReads,
      1,
      "only the original failure's detail is requested"
    );
    const body = recordFromJson(outerWireMessage);
    assert.ok(body);
    assert.equal(body.reference, undefined);
  } finally {
    restore();
  }
});

test("an oversized failure cannot be stored but still stays redacted", async () => {
  const restore = setFailureWireModeForTests("redacted");
  const store = makeStore();
  const callerBinding: FailureCaller = {
    function: outer.id,
    invocation: "invoke-1",
    session: undefined,
    worker: "privacy",
  };
  const tooLarge = Schema.decodeUnknownSync(Schema.Json)({
    _tag: "TooLarge",
    text: "x".repeat(1_100_000),
  });
  try {
    const stored = await Effect.runPromise(
      Effect.gen(function* fillStore() {
        const firstFailure = Schema.decodeUnknownSync(Schema.Json)({
          _tag: "StoredFailure",
          index: 0,
        });
        const firstReference = yield* store.record(firstFailure, callerBinding);
        assert.ok(firstReference !== undefined);
        for (let index = 1; index < FAILURE_DETAIL_MAX_ENTRIES; index += 1) {
          const reference = yield* store.record(
            Schema.decodeUnknownSync(Schema.Json)({
              _tag: "StoredFailure",
              index,
            }),
            callerBinding
          );
          assert.ok(reference !== undefined);
        }
        const oversizedReference = yield* store.record(tooLarge, callerBinding);
        const first = yield* store.take(firstReference, callerBinding);
        return { first, firstFailure, oversizedReference };
      }).pipe(Effect.provide(TestClock.layer()))
    );
    assert.equal(stored.oversizedReference, undefined);
    assert.deepEqual(stored.first, stored.firstFailure);
    const thrown = wireError(inner, Cause.fail(privateAnswer()), {
      format: "redacted",
    });
    assert.doesNotMatch(thrown.message, new RegExp(SENTINEL, "u"));
    const body = recordFromJson(thrown.message);
    assert.ok(body);
    assert.equal(body.reference, undefined);
  } finally {
    restore();
  }
});

test("an evicted reference returns redacted_failure when required fields were withheld", async () => {
  const store = makeStore();
  const binding: FailureCaller = {
    function: inner.id,
    invocation: "invoke-1",
    session: undefined,
    worker: "privacy",
  };
  const result = await Effect.runPromise(
    Effect.gen(function* result() {
      const references: string[] = [];
      for (let index = 0; index <= FAILURE_DETAIL_MAX_ENTRIES; index += 1) {
        const ref = yield* store.record(
          Schema.decodeUnknownSync(Schema.Json)({
            _tag: "PrivacyFailure",
            index,
          }),
          binding
        );
        assert.ok(ref !== undefined);
        references.push(ref);
      }
      const [reference] = references;
      assert.ok(reference !== undefined);
      const thrown = wireError(inner, Cause.fail(privateAnswer()), {
        format: "redacted",
        reference,
      });
      const failed = new CallFailed({
        code: "invocation_failed",
        functionId: inner.id,
        message: thrown.message,
      });
      const fallback = callFailure(inner, failed, (detailReference) =>
        store.take(detailReference, binding).pipe(
          Effect.flatMap((detail) =>
            detail === undefined
              ? Effect.fail(
                  new CallFailed({
                    code: "failure_detail_unavailable",
                    functionId: inner.id,
                    message: "failure detail is unavailable",
                  })
                )
              : Effect.succeed(detail)
          )
        )
      );
      return yield* Effect.exit(fallback);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isFailure(result));
  const failure = Cause.findErrorOption(result.cause);
  assert.ok(failure._tag === "Some" && failure.value instanceof CallFailed);
  assert.equal(failure.value.code, "redacted_failure");
  assert.match(failure.value.message, /PrivateAnswer.*PrivateAnswer/u);
  assert.doesNotMatch(failure.value.message, new RegExp(SENTINEL, "u"));
});

test("detail references bind to the full caller and matching harness session, then disappear on fetch", async () => {
  const detail = Schema.decodeUnknownSync(Schema.Json)({
    _tag: "PrivateAnswer",
    free: SENTINEL,
  });
  const callerBinding: FailureCaller = {
    function: "privacy::caller",
    invocation: "invoke-1",
    session: "session-1",
    worker: "privacy",
  };
  const wrongCallers: readonly FailureCaller[] = [
    { ...callerBinding, worker: "another-worker" },
    { ...callerBinding, function: "privacy::other" },
    { ...callerBinding, invocation: "invoke-2" },
    { ...callerBinding, session: "session-2" },
    { ...callerBinding, session: undefined },
  ];
  const store = makeStore();
  const result = await Effect.runPromise(
    Effect.gen(function* result() {
      const reference = yield* store.record(detail, callerBinding);
      assert.ok(reference !== undefined);
      assert.match(reference, /^[0-9a-f]{32}$/u);
      const wrongReads: (Schema.Json | undefined)[] = [];
      const rightfulReads: (Schema.Json | undefined)[] = [];
      for (const wrong of wrongCallers) {
        const each = makeStore();
        const eachReference = yield* each.record(detail, callerBinding);
        assert.ok(eachReference !== undefined);
        wrongReads.push(yield* each.take(eachReference, wrong));
        rightfulReads.push(yield* each.take(eachReference, callerBinding));
      }
      return {
        first: yield* store.take(reference, callerBinding),
        replay: yield* store.take(reference, callerBinding),
        rightfulReads,
        wrongReads,
      };
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(result.first, detail);
  assert.equal(result.replay, undefined);
  assert.ok(result.wrongReads.every((value) => value === undefined));
  assert.ok(
    result.rightfulReads.every(
      (value) => JSON.stringify(value) === JSON.stringify(detail)
    )
  );
});

test("two concurrent detail reads consume one reference once", async () => {
  const detail = Schema.decodeUnknownSync(Schema.Json)({
    _tag: "PrivateAnswer",
    free: SENTINEL,
  });
  const binding: FailureCaller = {
    function: "privacy::caller",
    invocation: "invoke-1",
    session: undefined,
    worker: "privacy",
  };
  const store = makeStore();
  const reads = await Effect.runPromise(
    Effect.gen(function* concurrentReads() {
      const reference = yield* store.record(detail, binding);
      assert.ok(reference !== undefined);
      return yield* Effect.all(
        [store.take(reference, binding), store.take(reference, binding)],
        { concurrency: "unbounded" }
      );
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(reads.filter((value) => value !== undefined).length, 1);
  assert.ok(
    reads.some((value) => JSON.stringify(value) === JSON.stringify(detail))
  );
});

test("an agent session marker present on only one side fails closed", async () => {
  const detail = Schema.decodeUnknownSync(Schema.Json)({
    _tag: "PrivateAnswer",
  });
  const base: Omit<FailureCaller, "session"> = {
    function: "privacy::caller",
    invocation: "invoke-1",
    worker: "privacy",
  };
  const store = makeStore();
  const missingMarker = await Effect.runPromise(
    Effect.gen(function* missingMarker() {
      const reference = yield* store.record(detail, {
        ...base,
        session: undefined,
      });
      assert.ok(reference !== undefined);
      return yield* store.take(reference, { ...base, session: "session-1" });
    }).pipe(Effect.provide(TestClock.layer()))
  );
  const onlyOnRecord = await Effect.runPromise(
    Effect.gen(function* onlyOnRecord() {
      const reference = yield* store.record(detail, {
        ...base,
        session: "session-1",
      });
      assert.ok(reference !== undefined);
      return yield* store.take(reference, { ...base, session: undefined });
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(missingMarker, undefined);
  assert.equal(onlyOnRecord, undefined);
});

test("the binding takes its caller and harness marker from CurrentInvocation metadata", () => {
  const callerBinding = failureCallerOf({
    caller: {
      function: "privacy::caller",
      invocation: "invoke-1",
      worker: "privacy",
    },
    functionId: inner.id,
    invocationId: "callee-invoke",
    metadata: { [HARNESS_SESSION_METADATA_KEY]: "session-1", ignored: "value" },
    within: undefined,
  });
  assert.deepEqual(callerBinding, {
    function: "privacy::caller",
    invocation: "invoke-1",
    session: "session-1",
    worker: "privacy",
  });
  assert.equal(
    failureCallerOf({
      caller: {
        function: "privacy::caller",
        invocation: "invoke-1",
        worker: "privacy",
      },
      functionId: inner.id,
      invocationId: "callee-invoke",
      metadata: { [HARNESS_SESSION_METADATA_KEY]: 12 },
      within: undefined,
    }),
    undefined
  );
});

test("references expire, are cleared on shutdown, and are absent after a worker restart", async () => {
  const detail = Schema.decodeUnknownSync(Schema.Json)({
    _tag: "PrivateAnswer",
  });
  const binding: FailureCaller = {
    function: "privacy::caller",
    invocation: "invoke-1",
    session: undefined,
    worker: "privacy",
  };
  const expired = makeStore();
  const restarted = makeStore();
  const expiredRead = await Effect.runPromise(
    Effect.gen(function* expiredRead() {
      const reference = yield* expired.record(detail, binding);
      assert.ok(reference !== undefined);
      yield* TestClock.adjust(FAILURE_DETAIL_TTL_MS);
      yield* expired.prune;
      return yield* expired.take(reference, binding);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  const restartRead = await Effect.runPromise(
    Effect.gen(function* restartRead() {
      const reference = yield* expired.record(detail, binding);
      assert.ok(reference !== undefined);
      return yield* restarted.take(reference, binding);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  const clearedRead = await Effect.runPromise(
    Effect.gen(function* clearedRead() {
      const reference = yield* restarted.record(detail, binding);
      assert.ok(reference !== undefined);
      yield* restarted.clear;
      return yield* restarted.take(reference, binding);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(expiredRead, undefined);
  assert.equal(restartRead, undefined);
  assert.equal(clearedRead, undefined);
});

test("the byte cap evicts the oldest detail while retaining the new failure", async () => {
  const binding: FailureCaller = {
    function: "privacy::caller",
    invocation: "invoke-1",
    session: undefined,
    worker: "privacy",
  };
  const first = Schema.decodeUnknownSync(Schema.Json)({
    _tag: "LargeFailure",
    value: "a".repeat(Math.floor(FAILURE_DETAIL_MAX_BYTES / 2) + 1024),
  });
  const second = Schema.decodeUnknownSync(Schema.Json)({
    _tag: "LargeFailure",
    value: "b".repeat(Math.floor(FAILURE_DETAIL_MAX_BYTES / 2) + 1024),
  });
  const store = makeStore();
  const result = await Effect.runPromise(
    Effect.gen(function* result() {
      const old = yield* store.record(first, binding);
      assert.ok(old !== undefined);
      const fresh = yield* store.record(second, binding);
      assert.ok(fresh !== undefined);
      return {
        fresh: yield* store.take(fresh, binding),
        old: yield* store.take(old, binding),
      };
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.equal(result.old, undefined);
  assert.deepEqual(result.fresh, second);
});

test("a slow detail read returns the complete redacted failure at its deadline", async () => {
  const completeFailure = new CompleteFailure({
    id: "a".repeat(64),
    status: "ready",
  });
  const thrown = wireError(complete, Cause.fail(completeFailure), {
    format: "redacted",
    reference: "0123456789abcdef0123456789abcdef",
  });
  const failed = new CallFailed({
    code: "invocation_failed",
    functionId: complete.id,
    message: thrown.message,
  });
  const result = await Effect.runPromise(
    Effect.gen(function* result() {
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          callFailure<CompleteFailure>(complete, failed, neverResolve)
        )
      );
      yield* TestClock.adjust(FAILURE_DETAIL_TIMEOUT_MS);
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isFailure(result));
  const failure = Cause.findErrorOption(result.cause);
  assert.ok(
    failure._tag === "Some" && failure.value instanceof CompleteFailure
  );
  assert.equal(failure.value.id, "a".repeat(64));
  assert.equal(failure.value.status, "ready");
});

test("the detail read uses only the caller timeout remaining after the initial failure", async () => {
  const restore = setFailureWireModeForTests("redacted");
  const slowFailure = implement(complete, () =>
    Effect.sleep("1 second").pipe(
      Effect.andThen(
        Effect.fail(
          new CompleteFailure({
            id: "a".repeat(64),
            status: "ready",
          })
        )
      )
    )
  );
  const worker = serve(slowFailure).pipe(
    Layer.provideMerge(
      testLayer({
        caller: {
          function: "harness::tool",
          invocation: "harness-invocation",
          worker: "harness",
        },
        intercept: ({ functionId }, proceed) =>
          functionId === failureDetail("privacy").id
            ? Effect.sleep("1500 millis").pipe(Effect.andThen(proceed))
            : proceed,
        name: "privacy",
      })
    )
  );
  try {
    const callExit = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* callerDeadline() {
          const fiber = yield* Effect.forkChild(
            Effect.exit(
              call(complete, {}, { timeout: "2 seconds" }).pipe(
                Effect.provide(worker)
              )
            )
          );
          yield* TestClock.adjust("2 seconds");
          const completed = yield* Effect.race(
            Fiber.await(fiber).pipe(Effect.map(Option.some)),
            Effect.sleep("1 millis").pipe(Effect.as(Option.none()))
          );
          assert.ok(
            Option.isSome(completed),
            "call must finish by its own deadline"
          );
          const awaited = Option.getOrThrow(completed);
          assert.ok(Exit.isSuccess(awaited));
          return awaited.value;
        }).pipe(Effect.provide(TestClock.layer()))
      )
    );
    assert.ok(Exit.isFailure(callExit));
    const failure = Cause.findErrorOption(callExit.cause);
    assert.ok(
      failure._tag === "Some" && failure.value instanceof CompleteFailure
    );
    assert.equal(failure.value.id, "a".repeat(64));
    assert.equal(failure.value.status, "ready");
  } finally {
    restore();
  }
});

test("callFailure preserves interruption while resolving a redacted reference", () => {
  const completeFailure = new CompleteFailure({
    id: "a".repeat(64),
    status: "ready",
  });
  const thrown = wireError(complete, Cause.fail(completeFailure), {
    format: "redacted",
    reference: "0123456789abcdef0123456789abcdef",
  });
  const failed = new CallFailed({
    code: "invocation_failed",
    functionId: complete.id,
    message: thrown.message,
  });
  const result = Effect.runSyncExit(
    callFailure(complete, failed, () => Effect.failCause(Cause.interrupt()))
  );
  assert.ok(Exit.isFailure(result));
  assert.equal(Cause.hasInterruptsOnly(result.cause), true);
});

test("call preserves interruption while its generated detail call is pending", async () => {
  const restore = setFailureWireModeForTests("redacted");
  const routeId = failureDetail("privacy").id;
  const completeLive = implement(complete, () =>
    Effect.fail(
      new CompleteFailure({
        id: "a".repeat(64),
        status: "ready",
      })
    )
  );
  const probeLive = implement(interruptionProbe, () =>
    Effect.gen(function* probeInterruption() {
      const result = yield* Effect.exit(call(complete, {}));
      return Exit.isFailure(result) && Cause.hasInterruptsOnly(result.cause);
    })
  );
  const worker = serve(completeLive, probeLive).pipe(
    Layer.provideMerge(
      testLayer({
        caller: { function: "harness::tool", worker: "harness" },
        intercept: ({ functionId }, proceed) =>
          functionId === routeId
            ? Effect.failCause(Cause.interrupt())
            : proceed,
        name: "privacy",
      })
    )
  );
  try {
    const preserved = await Effect.runPromise(
      call(interruptionProbe, {}).pipe(Effect.provide(worker))
    );
    assert.equal(preserved, true);
  } finally {
    restore();
  }
});

test("a rejected input redacts the SDK error, span and wide event", async () => {
  const restore = setFailureWireModeForTests("redacted");
  const { spans, tracer } = recording();
  const events: WideEvent[] = [];
  const reports: { code: string; message: string; name: string }[] = [];
  const reject = defineFunction({
    description: "Rejects a sentinel input.",
    id: "privacy::reject",
    input: Schema.String.check(
      Schema.makeFilter((value) =>
        value === "accepted" ? true : `rejected ${value}`
      )
    ),
    output: Schema.Struct({ accepted: Schema.Boolean }),
  });
  const rejectLive = implement(reject, () =>
    Effect.succeed({ accepted: true })
  );
  const worker = serve(rejectLive).pipe(
    Layer.provide(ErrorReporter.layer([reporterFor(reports)])),
    Layer.provideMerge(
      testLayer({
        caller: { function: "harness::tool", worker: "harness" },
        name: "privacy",
        onEvent: (event) => {
          events.push(event);
        },
      })
    ),
    Layer.provideMerge(cleanTracer),
    Layer.provide(Layer.succeed(OtelTracer.OtelTracer, tracer))
  );
  try {
    const outcome = await Effect.runPromise(
      Effect.exit(
        Effect.gen(function* outcome() {
          const client = yield* IIIWorker;
          return yield* client.invoke({
            dispatch: undefined,
            functionId: reject.id,
            metadata: { __harness_session: "session-2" },
            namespace: undefined,
            payload: SENTINEL,
            timeout: undefined,
          });
        }).pipe(Effect.withSpan("rejected input"))
      ).pipe(Effect.provide(worker))
    );
    assert.ok(Exit.isFailure(outcome));
    const failed = Cause.findErrorOption(outcome.cause);
    assert.ok(failed._tag === "Some" && failed.value instanceof CallFailed);
    const body = recordFromJson(failed.value.message);
    assert.ok(body);
    assert.equal(body.redacted, undefined);
    const own = recordOf(body.error);
    assert.ok(own);
    assert.equal(own.code, "invalid_input");
    assert.equal(own.message, "The function rejected the input.");
    assert.doesNotMatch(failed.value.message, new RegExp(SENTINEL, "u"));
    assert.equal(reports.length, 0);
    assert.doesNotMatch(eventText(events), new RegExp(SENTINEL, "u"));
    assert.doesNotMatch(JSON.stringify(spans), new RegExp(SENTINEL, "u"));
    const spanExceptions = spans.flatMap((span) => span.exceptions);
    assert.ok(
      spanExceptions.some((exception) => exception.name === "CallFailed")
    );
    assert.ok(
      spanExceptions.every((exception) => exception.message === "CallFailed")
    );
  } finally {
    restore();
  }
});

class SpokenWrong extends Schema.TaggedError<SpokenWrong>()("SpokenWrong", {
  free: Schema.String,
}) {}

const providerSpeak = defineFunction({
  description:
    "A model provider's function, under llm-router's provider::<id>:: prefix.",
  error: SpokenWrong,
  id: "provider::x::speak",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

const providerCaller = defineFunction({
  description: "Calls the provider's function and passes its failure on.",
  error: Schema.Union([SpokenWrong, CallFailed]),
  id: "provider-x::try",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

test("a provider::<id>:: function's full failure is read from provider-<id>'s detail route", async () => {
  const restore = setFailureWireModeForTests("redacted");
  const called: string[] = [];
  const received: unknown[] = [];
  const worker = serve(
    implement(providerSpeak, () =>
      Effect.fail(new SpokenWrong({ free: SENTINEL }))
    ),
    implement(providerCaller, () =>
      call(providerSpeak, {}).pipe(
        Effect.tapError((failure) =>
          Effect.sync(() => {
            received.push(failure);
          })
        )
      )
    )
  ).pipe(
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId }, proceed) => {
          called.push(functionId);
          return proceed;
        },
        name: "provider-x",
      })
    )
  );
  try {
    await Effect.runPromiseExit(
      call(providerCaller, {}).pipe(Effect.provide(worker))
    );
    assert.ok(
      called.includes(failureDetail("provider-x").id),
      called.join(", ")
    );
    assert.ok(!called.includes(failureDetail("provider").id));
    const [full] = received;
    assert.ok(full instanceof SpokenWrong, JSON.stringify(full));
    assert.equal(full.free, SENTINEL);
  } finally {
    restore();
  }
});
