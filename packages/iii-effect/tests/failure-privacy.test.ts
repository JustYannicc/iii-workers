/* oxlint-disable max-classes-per-file -- one error schema for each wire test path. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import * as OtelTracer from "@effect/opentelemetry/OtelTracer";
import { redactAndTruncate } from "@iii-dev/helpers/observability";
import { TraceFlags, trace } from "@opentelemetry/api";
import type { Span, Tracer as OtelTracerApi } from "@opentelemetry/api";
import { Cause, Effect, ErrorReporter, Exit, Layer, Schema } from "effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { test } from "vitest";

import { publicInRedactedFailure } from "../src/contract-entry.ts";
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
import { wireError } from "../src/wire.ts";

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

const inner = defineFunction({
  description: "Fails with a structured service answer.",
  error: PrivateAnswer,
  id: "privacy::inner",
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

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

test("the generated detail route is internal, read-only and unobservable", () => {
  const route = failureDetail("privacy");
  const internalKey: keyof typeof route = "internal";
  assert.equal(route.id, "privacy::failure-detail");
  assert.equal(route[internalKey], true);
  assert.equal(route.readOnly, true);
  assert.equal(route.observable, false);
  assert.notEqual(route.private, true);
  assert.notEqual(route.callers, "app");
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

test("the new caller decodes a redacted failure without a reference", () => {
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
    received._tag === "Some" && received.value instanceof PrivateAnswer,
    received._tag === "Some"
      ? JSON.stringify(received.value)
      : "caller received no failure"
  );
  assert.equal(received.value.free, "[redacted]");
  assert.equal(received.value.free_opted_in, "[redacted]");
  assert.equal(received.value.account_id, "[redacted]");
  assert.equal(received.value.invalid_id, "[redacted]");
  assert.equal(received.value.mode, "stop");
  assert.equal(received.value.amount, 0);
  assert.equal(received.value.attempts, 3);
  assert.equal(received.value.item_id, "items::one");
  assert.equal(received.value.paid, false);
  assert.equal(received.value.retryable, true);
  assert.deepEqual(received.value.nested, {
    account_id: "[redacted]",
    free: "[redacted]",
    service_id: "third-party-service",
    state: "closed",
  });
});

test("redacted built-in failures require the tag's stable code", () => {
  const builtIns = [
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
  assert.equal(received.value.code, code);
  assert.equal(received.value.message, "[redacted]");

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
  const callerLive = implement(caller, () =>
    call(outer, {}).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          received.push(failure);
        })
      )
    )
  );
  const worker = serve(innerLive, outerLive, callerLive).pipe(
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

test("an oversized failure cannot be stored but still stays redacted", async () => {
  const restore = setFailureWireModeForTests("redacted");
  const store = makeFailureDetailStore();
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
    const reference = await Effect.runPromise(
      store
        .record(tooLarge, callerBinding)
        .pipe(Effect.provide(TestClock.layer()))
    );
    assert.ok(reference !== undefined);
    const unavailable = await Effect.runPromise(
      store
        .take(reference, callerBinding)
        .pipe(Effect.provide(TestClock.layer()))
    );
    assert.equal(unavailable, undefined);
    const thrown = wireError(inner, Cause.fail(privateAnswer()), {
      format: "redacted",
      reference,
    });
    assert.doesNotMatch(thrown.message, new RegExp(SENTINEL, "u"));
    const body = recordFromJson(thrown.message);
    assert.ok(body);
    assert.ok(body.reference !== undefined);
  } finally {
    restore();
  }
});

test("an evicted reference falls back to the redacted typed failure", async () => {
  const store = makeFailureDetailStore();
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
  assert.ok(failure._tag === "Some" && failure.value instanceof PrivateAnswer);
  assert.equal(failure.value.free, "[redacted]");
  assert.equal(failure.value.attempts, 3);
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
  const store = makeFailureDetailStore();
  const result = await Effect.runPromise(
    Effect.gen(function* result() {
      const reference = yield* store.record(detail, callerBinding);
      assert.ok(reference !== undefined);
      assert.match(reference, /^[0-9a-f]{32}$/u);
      const wrongReads: (Schema.Json | undefined)[] = [];
      for (const wrong of wrongCallers) {
        const each = makeFailureDetailStore();
        const eachReference = yield* each.record(detail, callerBinding);
        assert.ok(eachReference !== undefined);
        wrongReads.push(yield* each.take(eachReference, wrong));
        assert.equal(yield* each.take(eachReference, callerBinding), undefined);
      }
      return {
        first: yield* store.take(reference, callerBinding),
        replay: yield* store.take(reference, callerBinding),
        wrongReads,
      };
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(result.first, detail);
  assert.equal(result.replay, undefined);
  assert.ok(result.wrongReads.every((value) => value === undefined));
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
  const store = makeFailureDetailStore();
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
  const expired = makeFailureDetailStore();
  const restarted = makeFailureDetailStore();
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
  const store = makeFailureDetailStore();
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

test("a slow detail read returns the already-built redacted failure at the TestClock timeout", async () => {
  const thrown = wireError(inner, Cause.fail(privateAnswer()), {
    format: "redacted",
    reference: "0123456789abcdef0123456789abcdef",
  });
  const failed = new CallFailed({
    code: "invocation_failed",
    functionId: inner.id,
    message: thrown.message,
  });
  const result = await Effect.runPromise(
    Effect.gen(function* result() {
      const fiber = yield* Effect.forkChild(
        Effect.exit(callFailure<PrivateAnswer>(inner, failed, neverResolve))
      );
      yield* TestClock.adjust(FAILURE_DETAIL_TIMEOUT_MS);
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isFailure(result));
  const failure = Cause.findErrorOption(result.cause);
  assert.ok(failure._tag === "Some" && failure.value instanceof PrivateAnswer);
  assert.equal(failure.value.free, "[redacted]");
});

test("callFailure preserves interruption while resolving a redacted reference", () => {
  const thrown = wireError(inner, Cause.fail(privateAnswer()), {
    format: "redacted",
    reference: "0123456789abcdef0123456789abcdef",
  });
  const failed = new CallFailed({
    code: "invocation_failed",
    functionId: inner.id,
    message: thrown.message,
  });
  const result = Effect.runSyncExit(
    callFailure(inner, failed, () => Effect.failCause(Cause.interrupt()))
  );
  assert.ok(Exit.isFailure(result));
  assert.equal(Cause.hasInterruptsOnly(result.cause), true);
});

test("call preserves interruption while its generated detail call is pending", async () => {
  const restore = setFailureWireModeForTests("redacted");
  const routeId = failureDetail("privacy").id;
  const probeLive = implement(interruptionProbe, () =>
    Effect.gen(function* probeInterruption() {
      const result = yield* Effect.exit(call(inner, {}));
      return Exit.isFailure(result) && Cause.hasInterruptsOnly(result.cause);
    })
  );
  const worker = serve(innerLive, probeLive).pipe(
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
    assert.equal(body.redacted, true);
    assert.equal(body.code, "invalid_input");
    assert.deepEqual(body.failure, {
      _tag: "InvalidInput",
    });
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
