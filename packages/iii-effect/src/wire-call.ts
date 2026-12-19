import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
// The caller's half of how failures cross the engine (wire.ts has the worker's half and says
// why): reading the envelope a callee's failure arrives in, and encoding input and decoding output
// with the callee's contract. It needs no Node, so a page in a browser calls functions with it.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  KEY_NOT_READABLE,
  keysGuarded,
  payloadJson,
  unreadableBy,
} from "./backslash-keys.ts";
import type { FunctionSpec } from "./contract.ts";
import {
  FAILURE_DETAIL_TIMEOUT_MS,
  isSafeFailureCode,
} from "./failure-identifiers.ts";
import {
  fillRedactedFailure,
  redactedFailureFields,
} from "./failure-redaction.ts";
import { CallFailed } from "./failures.ts";
import { isRecord } from "./is-record.ts";

// `{"iii-effect": FORMAT, "origin": <function id>, "failure": <typed failure>}` or
// `{"iii-effect": FORMAT, "origin": <function id>, "error": {code, message}}`.
export const FORMAT = 1;
export const ENVELOPE_KEY = "iii-effect";
// Every envelope starts with this, and no other message this package sends does.
export const ENVELOPE_START = `{"${ENVELOPE_KEY}":`;

const FailureEnvelopeSchema = Schema.Struct({
  [ENVELOPE_KEY]: Schema.Json,
  code: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Json),
  failure: Schema.optionalKey(Schema.Json),
  origin: Schema.optionalKey(Schema.Json),
  redacted: Schema.optionalKey(Schema.Json),
  reference: Schema.optionalKey(Schema.Json),
});
type FailureEnvelope = typeof FailureEnvelopeSchema.Type;

const parseEnvelope = (message: string): FailureEnvelope | undefined => {
  if (!message.startsWith(ENVELOPE_START)) {
    return undefined;
  }
  try {
    return Option.getOrUndefined(
      Schema.decodeUnknownOption(FailureEnvelopeSchema)(JSON.parse(message))
    );
  } catch {
    return undefined;
  }
};

const JsonRecord = Schema.Record(Schema.String, Schema.Json);
const tagOfJson = (value: Schema.Json | undefined): string => {
  const record = Option.getOrUndefined(
    Schema.decodeUnknownOption(JsonRecord)(value)
  );
  const tag = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.String)(record?._tag)
  );
  return tag ?? "unknown";
};

const SAFE_REFERENCE = /^[0-9a-f]{32}$/u;
const REDACTED = "[redacted]";

const cleanRedacted = <E>(
  spec: FunctionSpec<unknown, unknown, E>,
  raw: Schema.Json | undefined
): Effect.Effect<E, CallFailed> => {
  if (raw === undefined || spec.json.error === undefined || !isRecord(raw)) {
    return Effect.fail(
      new CallFailed({
        code: "undecodable_failure",
        functionId: spec.id,
        message: `${spec.id} failed with a redacted failure this contract cannot decode`,
      })
    );
  }
  const errorSchema = spec.json.error;
  return Schema.decodeUnknownEffect(Schema.Json)(raw).pipe(
    Effect.flatMap((encoded) => {
      const safe = redactedFailureFields(spec, encoded);
      const filled = fillRedactedFailure(errorSchema.ast, safe);
      return Schema.decodeUnknownEffect(errorSchema, { disableChecks: true })(
        filled
      );
    }),
    Effect.mapError(
      () =>
        new CallFailed({
          code: "undecodable_failure",
          functionId: spec.id,
          message: `${spec.id} failed with a redacted failure this contract cannot decode`,
        })
    )
  );
};

const redactedBuiltInCodes = new Map<string, string>([
  ["Denied", "denied"],
  ["FailureDetailUnavailable", "FailureDetailUnavailable"],
  ["Held", "held"],
  ["Interrupted", "interrupted"],
  ["InvalidInput", "invalid_input"],
  ["RulesUnavailable", "rules_unavailable"],
]);

export type FailureDetailResolver<R> = (
  reference: string
) => Effect.Effect<Schema.Json, CallFailed, R>;

/** What an envelope says happened, in words, for a caller that may not decode it. */
const summary = (body: FailureEnvelope) => {
  const own = Option.getOrUndefined(
    Schema.decodeUnknownOption(JsonRecord)(body.error)
  );
  const failure = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.Json)(body.failure)
  );
  const code = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.String)(own?.code)
  );
  const message = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.String)(own?.message)
  );
  return code === undefined
    ? `failed with ${tagOfJson(failure)}`
    : `${code}: ${message ?? ""}`;
};

const redactedCallFailure = <E, R>(
  spec: FunctionSpec<unknown, unknown, E>,
  body: FailureEnvelope,
  resolveDetail: FailureDetailResolver<R> | undefined
): Effect.Effect<never, E | CallFailed, R> => {
  const fail = (code: string, message: string) =>
    Effect.fail(
      new CallFailed({
        code,
        functionId: spec.id,
        message,
      })
    );
  const raw = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.Json)(body.failure)
  );
  const code = isSafeFailureCode(body.code) ? body.code : "undecodable_failure";
  const tag = tagOfJson(raw);
  if (
    raw === undefined ||
    !isRecord(raw) ||
    tag === "unknown" ||
    !isSafeFailureCode(tag)
  ) {
    return fail(
      "undecodable_failure",
      `${spec.id} failed with a malformed redacted failure`
    );
  }
  const builtInCode = redactedBuiltInCodes.get(tag);
  if (builtInCode !== undefined) {
    if (code !== builtInCode) {
      return fail(
        "undecodable_failure",
        `${spec.id} failed with a mismatched redacted failure code`
      );
    }
    return fail(code, REDACTED);
  }
  const errorSchema = spec.json.error;
  if (errorSchema === undefined) {
    return fail(
      "undecodable_failure",
      `${spec.id} failed with a redacted failure this contract cannot decode`
    );
  }
  if (tag === "CallFailed") {
    const rawRecord = Option.getOrUndefined(
      Schema.decodeUnknownOption(JsonRecord)(raw)
    );
    const failureCode = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.String)(rawRecord?.code)
    );
    if (!isSafeFailureCode(failureCode) || code !== failureCode) {
      return fail(
        "undecodable_failure",
        `${spec.id} failed with a mismatched redacted failure code`
      );
    }
  } else if (code !== tag) {
    return fail(
      "undecodable_failure",
      `${spec.id} failed with a mismatched redacted failure code`
    );
  }
  const redacted = cleanRedacted(spec, raw);
  const reference = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.String)(body.reference)
  );
  if (
    resolveDetail === undefined ||
    reference === undefined ||
    !SAFE_REFERENCE.test(reference)
  ) {
    return redacted.pipe(
      Effect.flatMap((redactedFailure) => Effect.fail(redactedFailure))
    );
  }
  const detailRead: Effect.Effect<
    Option.Option<Schema.Json>,
    never,
    R
  > = Effect.suspend(() => resolveDetail(reference)).pipe(
    Effect.timeoutOption(Duration.millis(FAILURE_DETAIL_TIMEOUT_MS)),
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.succeed(Option.none<Schema.Json>())
    )
  );
  return redacted.pipe(
    Effect.matchEffect({
      onFailure: (redactedFailure) => Effect.fail(redactedFailure),
      onSuccess: (redactedFailure) =>
        detailRead.pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(redactedFailure),
              onSome: (detail) =>
                Schema.decodeUnknownEffect(errorSchema)(detail).pipe(
                  Effect.map(Option.some),
                  Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                      ? Effect.interrupt
                      : Effect.succeed(Option.none<E>())
                  ),
                  Effect.flatMap(
                    Option.match({
                      onNone: () => Effect.fail(redactedFailure),
                      onSome: (fullFailure) => {
                        const encoded = Option.getOrUndefined(
                          Schema.encodeUnknownOption(errorSchema)(fullFailure)
                        );
                        const encodedJson = Option.getOrUndefined(
                          Schema.decodeUnknownOption(Schema.Json)(encoded)
                        );
                        return encodedJson !== undefined &&
                          tagOfJson(encodedJson) === tag
                          ? Effect.fail(fullFailure)
                          : Effect.fail(redactedFailure);
                      },
                    })
                  )
                ),
            })
          )
        ),
    })
  );
};

/**
 * The failure a call surfaces. A message that is not an envelope is iii's own failure, kept as it
 * came. An envelope from the function called is decoded: its typed failure when this contract
 * decodes it, this package's own code otherwise. An envelope from any other function (passed on
 * by a callee that does not declare it) is a `CallFailed` naming its `origin`, never a typed
 * failure of the function called.
 */
export const callFailure = <E, R = never>(
  spec: FunctionSpec<unknown, unknown, E>,
  failed: CallFailed,
  resolveDetail?: FailureDetailResolver<R>
): Effect.Effect<never, E | CallFailed, R> => {
  const body = parseEnvelope(failed.message);
  if (body === undefined) {
    return Effect.fail(failed);
  }
  const fail = (code: string, message: string, origin?: string) =>
    Effect.fail(
      new CallFailed({
        code,
        functionId: spec.id,
        message,
        ...(origin === undefined ? {} : { origin }),
      })
    );
  if (body[ENVELOPE_KEY] !== FORMAT) {
    return fail(
      "undecodable_failure",
      `${spec.id} failed in failure format ${JSON.stringify(body[ENVELOPE_KEY]) ?? "undefined"}, which this caller does not know`
    );
  }
  const origin =
    Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.String)(body.origin)
    ) ?? "unknown";
  if (origin !== spec.id) {
    return fail(
      "invocation_failed",
      `${origin} ${summary(body)}; ${spec.id} passed it on`,
      origin
    );
  }
  if (body.redacted === true) {
    return redactedCallFailure(spec, body, resolveDetail);
  }
  const own = Option.getOrUndefined(
    Schema.decodeUnknownOption(JsonRecord)(body.error)
  );
  if (body.error !== undefined) {
    const code = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.String)(own?.code)
    );
    const message = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.String)(own?.message)
    );
    return code !== undefined && message !== undefined
      ? fail(code, message)
      : fail("undecodable_failure", `${spec.id} failed with a malformed error`);
  }
  const raw = body.failure;
  // The raw body is never passed on: a caller with an outdated contract gets a failure it cannot
  // mistake for a typed one, and neither can the callers above it.
  const undecodable = (reason: string) => {
    const jsonFailure = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.Json)(body.failure)
    );
    return fail(
      "undecodable_failure",
      `${spec.id} failed with ${tagOfJson(jsonFailure)}, which this caller's contract cannot decode: ${reason}`
    );
  };
  if (spec.json.error === undefined) {
    return undecodable("the contract declares no failures");
  }
  return Schema.decodeUnknownEffect(spec.json.error)(raw).pipe(
    Effect.matchEffect({
      onFailure: (issue) => undecodable(issue.message),
      onSuccess: (typed) => Effect.fail(typed),
    })
  );
};

export const invalidInput = (id: string, issue: { readonly message: string }) =>
  `invalid input for ${id}: ${issue.message}`;

/** Encode a caller's input; input the schema refuses fails the call before it is sent. */
export const encodeInput = <I>(
  spec: FunctionSpec<I, unknown, unknown>,
  value: I
) =>
  Schema.encodeEffect(spec.json.input)(value).pipe(
    Effect.mapError(
      (issue) =>
        new CallFailed({
          code: "invalid_input",
          functionId: spec.id,
          message: invalidInput(spec.id, issue),
        })
    )
  );

/**
 * Decode a call's result; a result that breaks the callee's output schema fails the call, as does
 * one whose object key cannot be read reliably on this runtime (backslash-keys.ts).
 */
export const decodeOutput = <O>(
  spec: FunctionSpec<unknown, O, unknown>,
  value: unknown
): Effect.Effect<O, CallFailed> =>
  Schema.decodeUnknownEffect(spec.json.output)(value).pipe(
    Effect.mapError(
      (issue) =>
        new CallFailed({
          code: "invalid_output",
          functionId: spec.id,
          message: issue.message,
        })
    ),
    Effect.flatMap((decoded) =>
      Option.match(
        keysGuarded()
          ? unreadableBy(spec.keyGuard, payloadJson(value), () =>
              Option.flatMap(
                Schema.encodeUnknownOption(spec.json.output)(decoded),
                payloadJson
              )
            )
          : Option.none(),
        {
          onNone: () => Effect.succeed(decoded),
          onSome: (at) =>
            Effect.fail(
              new CallFailed({
                code: "invalid_output",
                functionId: spec.id,
                message: `${spec.id} result at ${at}: ${KEY_NOT_READABLE}`,
              })
            ),
        }
      )
    )
  );
