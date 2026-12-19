// Snapshot of main's callFailure from wire-call.ts at 52f1cbde. This remains the old caller in
// the mixed-fleet test while the package's production caller learns the redacted format.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { FunctionSpec } from "../../src/contract.ts";
import { CallFailed } from "../../src/failures.ts";

const ENVELOPE_KEY = "iii-effect";
const ENVELOPE_START = `{"${ENVELOPE_KEY}":`;
const FailureEnvelopeSchema = Schema.Struct({
  [ENVELOPE_KEY]: Schema.Json,
  error: Schema.optionalKey(Schema.Json),
  failure: Schema.optionalKey(Schema.Json),
  origin: Schema.optionalKey(Schema.String),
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
const tagOf = (value: Schema.Json | undefined) => {
  const record = Option.getOrUndefined(
    Schema.decodeUnknownOption(JsonRecord)(value)
  );
  return (
    Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.String)(record?._tag)
    ) ?? "unknown"
  );
};

const summary = (body: FailureEnvelope): string => {
  const own = Option.getOrUndefined(
    Schema.decodeUnknownOption(JsonRecord)(body.error)
  );
  const code = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.String)(own?.code)
  );
  const message = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.String)(own?.message)
  );
  return code === undefined
    ? `failed with ${tagOf(body.failure)}`
    : `${code}: ${message ?? ""}`;
};

/** The caller behavior main had before it learned the redacted failure format. */
export const callFailure = <E>(
  spec: FunctionSpec<unknown, unknown, E>,
  failed: CallFailed
): Effect.Effect<never, E | CallFailed> => {
  const body = parseEnvelope(failed.message);
  if (body === undefined) {
    return Effect.fail(failed);
  }
  const fail = (code: string, message: string, origin?: string) =>
    Effect.fail(
      origin === undefined
        ? new CallFailed({ code, functionId: spec.id, message })
        : new CallFailed({ code, functionId: spec.id, message, origin })
    );
  if (body[ENVELOPE_KEY] !== 1) {
    return fail(
      "undecodable_failure",
      `${spec.id} failed in failure format ${JSON.stringify(body[ENVELOPE_KEY]) ?? "undefined"}, which this caller does not know`
    );
  }
  const origin = body.origin ?? "unknown";
  if (origin !== spec.id) {
    return fail(
      "invocation_failed",
      `${origin} ${summary(body)}; ${spec.id} passed it on`,
      origin
    );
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
  const undecodable = (reason: string) =>
    fail(
      "undecodable_failure",
      `${spec.id} failed with ${tagOf(raw)}, which this caller's contract cannot decode: ${reason}`
    );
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
