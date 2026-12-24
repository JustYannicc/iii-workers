/* oxlint-disable max-classes-per-file -- invalid input and the guard's three refusals, one line each. */
// How failures cross the engine. The Node SDK sends every handler failure to the caller as
// `{ code: "invocation_failed", message, stacktrace }` (`handlerErrorBody`): the code is fixed
// and nothing else is kept, so this package puts its own failures in the message as JSON, an
// envelope that names its format and the function it came from. It is a workaround for the
// error-code item in docs/upstream.md and should go when that lands: this file and wire-call.ts
// (the caller's half, which needs no Node) are the whole of it.
import { Cause, Data, Effect, Option, Schema } from "effect";

import {
  KEY_NOT_READABLE,
  keysGuarded,
  payloadJson,
  unreadableBy,
} from "./backslash-keys.ts";
import type { AnySpec, FunctionSpec } from "./contract.ts";
import { messageOf, nameOf, stackOf } from "./errors.ts";
import { isSafeFailureCode } from "./failure-identifiers.ts";
import {
  redactedFailureFields,
  redactedFailureIsComplete,
} from "./failure-redaction.ts";
import { currentFailureWireMode } from "./failure-wire-mode.ts";
import type { FailureWireMode } from "./failure-wire-mode.ts";
import { cleanPaths } from "./host-paths.ts";
import { payloadsOffTraces } from "./payloads-off.ts";
import { strayOf } from "./stray.ts";
import {
  ENVELOPE_KEY,
  ENVELOPE_START,
  FORMAT,
  invalidInput,
} from "./wire-call.ts";

/** The payload did not decode with the function's input schema. Becomes `CallFailed{code: "invalid_input"}` for the caller. */
export class InvalidInput extends Data.TaggedError("InvalidInput")<{
  readonly message: string;
}> {}

/** The rules, or a contract's `callers`, denied the call. Becomes `CallFailed{code: "denied"}` for the caller. */
export class Denied extends Data.TaggedError("Denied")<{
  readonly message: string;
}> {}

/** The rules held the call for a person. Becomes `CallFailed{code: "held"}` for the caller. */
export class Held extends Data.TaggedError("Held")<{
  readonly message: string;
}> {}

/** The rules could not answer and the function may not run without them. `CallFailed{code: "rules_unavailable"}`. */
export class RulesUnavailable extends Data.TaggedError("RulesUnavailable")<{
  readonly message: string;
}> {}

/** A guard's refusal as the code, message and type it carries to the caller. */
const refusal = (
  value: unknown
):
  | {
      readonly code: "denied";
      readonly message: string;
      readonly tag: "Denied";
    }
  | { readonly code: "held"; readonly message: string; readonly tag: "Held" }
  | {
      readonly code: "rules_unavailable";
      readonly message: string;
      readonly tag: "RulesUnavailable";
    }
  | undefined => {
  if (value instanceof Denied) {
    return { code: "denied", message: value.message, tag: "Denied" };
  }
  if (value instanceof Held) {
    return { code: "held", message: value.message, tag: "Held" };
  }
  return value instanceof RulesUnavailable
    ? {
        code: "rules_unavailable",
        message: value.message,
        tag: "RulesUnavailable",
      }
    : undefined;
};

const redactedBuiltInMessage = (code: string): string => {
  switch (code) {
    case "denied": {
      return "The call was denied.";
    }
    case "held": {
      return "The call is held for approval.";
    }
    case "invalid_input": {
      return "The function rejected the input.";
    }
    case "interrupted": {
      return "The call was interrupted.";
    }
    case "rules_unavailable": {
      return "The rules could not decide whether this call may run.";
    }
    default: {
      return "The call failed.";
    }
  }
};

const stackless = (message: string): Error => {
  const error = new Error(message);
  Reflect.deleteProperty(error, "stack");
  return error;
};

const envelope = (origin: string, body: Record<string, unknown>) =>
  stackless(JSON.stringify({ [ENVELOPE_KEY]: FORMAT, origin, ...body }));

const JsonRecord = Schema.Record(Schema.String, Schema.Json);
const tagOfJson = (value: Schema.Json | undefined): string => {
  const record = Option.getOrUndefined(
    Schema.decodeUnknownOption(JsonRecord)(value)
  );
  const tag = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.String)(record?._tag)
  );
  return tag ?? "Failure";
};

const redactedCodeOf = (failure: Schema.JsonObject): string => {
  const tag = tagOfJson(failure);
  if (tag === "CallFailed") {
    const code = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.String)(failure.code)
    );
    return isSafeFailureCode(code) ? code : tag;
  }
  return isSafeFailureCode(tag) ? tag : "Failure";
};

const redactedEnvelope = (
  origin: string,
  code: string,
  failure: Schema.JsonObject,
  complete: boolean,
  reference?: string
): Error => {
  const body = {
    code: isSafeFailureCode(code) ? code : "unknown",
    complete,
    failure,
    redacted: true,
  } satisfies Record<string, Schema.Json>;
  return reference === undefined
    ? envelope(origin, body)
    : envelope(origin, { ...body, reference });
};

const WITHHELD = "[redacted]";

const redactedUnknownFailure = (origin: string): Error =>
  envelope(origin, {
    error: { code: "invocation_failed", message: WITHHELD },
  });

/** The declared failure as JSON, when the contract can encode it. */
export const encodedDeclaredFailure = (
  spec: AnySpec,
  cause: Cause.Cause<unknown>
): Schema.Json | undefined => {
  const failure = Cause.findErrorOption(cause);
  if (
    Option.isNone(failure) ||
    failure.value instanceof InvalidInput ||
    refusal(failure.value) !== undefined ||
    spec.json.error === undefined
  ) {
    return undefined;
  }
  const encoded = Schema.encodeUnknownOption(spec.json.error)(failure.value);
  if (Option.isNone(encoded)) {
    return undefined;
  }
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.Json)(encoded.value)
  );
};

/** The event, span and legacy wire share this boundary. With payloads off, read no fields. */
export const defectOf = (defect: unknown): Error => {
  if (payloadsOffTraces()) {
    return stackless(WITHHELD);
  }
  const error = new Error(messageOf(defect));
  error.name = nameOf(defect);
  const stack = stackOf(defect);
  if (stack === undefined) {
    Reflect.deleteProperty(error, "stack");
  } else {
    error.stack = stack;
  }
  return error;
};

// A defect's message never starts like an envelope, so no caller can take it for one.
const neutral = (message: string) =>
  message.startsWith(ENVELOPE_START) ? `defect: ${message}` : message;

/** A defect for the wire: this host's paths taken out, and never shaped like an envelope. */
const wireDefect = (defect: unknown): Error => {
  const raw = defectOf(defect);
  const error = new Error(neutral(cleanPaths(raw.message)));
  error.name = raw.name;
  if (raw.stack === undefined) {
    Reflect.deleteProperty(error, "stack");
  } else {
    error.stack = cleanPaths(raw.stack);
  }
  return error;
};

export interface WireErrorOptions {
  encodedFailure?: Schema.Json;
  format?: FailureWireMode;
  reference?: string;
}

/**
 * The Error a handler throws for the SDK. A declared failure is encoded with the contract's error
 * schema; invalid input, the guard's refusals and interruption become this package's own codes;
 * anything else is a defect. This is the only place an envelope is made.
 */
export const wireError = (
  spec: AnySpec,
  cause: Cause.Cause<unknown>,
  options: WireErrorOptions = {}
): Error => {
  const format = options.format ?? currentFailureWireMode();
  const failure = Cause.findErrorOption(cause);
  if (Option.isSome(failure)) {
    const { value } = failure;
    if (value instanceof InvalidInput) {
      if (format === "redacted") {
        return envelope(spec.id, {
          error: {
            code: "invalid_input",
            message: redactedBuiltInMessage("invalid_input"),
          },
        });
      }
      return envelope(spec.id, {
        error: { code: "invalid_input", message: value.message },
      });
    }
    const refused = refusal(value);
    if (refused !== undefined) {
      if (format === "redacted") {
        return envelope(spec.id, {
          error: {
            code: refused.code,
            message: redactedBuiltInMessage(refused.code),
          },
        });
      }
      return envelope(spec.id, {
        error: { code: refused.code, message: refused.message },
      });
    }
    const encoded =
      options.encodedFailure === undefined
        ? encodedDeclaredFailure(spec, cause)
        : options.encodedFailure;
    if (encoded !== undefined) {
      if (format === "redacted") {
        const fields = redactedFailureFields(spec, encoded);
        return redactedEnvelope(
          spec.id,
          redactedCodeOf(fields),
          fields,
          redactedFailureIsComplete(encoded, fields),
          options.reference
        );
      }
      return envelope(spec.id, { failure: encoded });
    }
    if (format === "redacted") {
      return redactedUnknownFailure(spec.id);
    }
  }
  if (Cause.hasInterruptsOnly(cause)) {
    if (format === "redacted") {
      return envelope(spec.id, {
        error: {
          code: "interrupted",
          message: redactedBuiltInMessage("interrupted"),
        },
      });
    }
    return envelope(spec.id, {
      error: { code: "interrupted", message: `${spec.id} was interrupted` },
    });
  }
  if (format === "redacted") {
    return redactedUnknownFailure(spec.id);
  }
  return wireDefect(Cause.squash(cause));
};

/**
 * Decode a payload as the spec's input, failing with `InvalidInput`, also for a field a write does not
 * take. A payload whose object key
 * cannot be read reliably on this runtime fails too, before its schema is read (backslash-keys.ts).
 */
export const decodeInput = <I>(
  spec: FunctionSpec<I, unknown, unknown>,
  payload: unknown
): Effect.Effect<I, InvalidInput> =>
  Schema.decodeUnknownEffect(spec.json.input)(payload).pipe(
    Effect.mapError(
      (issue) => new InvalidInput({ message: invalidInput(spec.id, issue) })
    ),
    Effect.tap(() => {
      const message = strayOf(spec)(payload);
      return message === undefined
        ? Effect.void
        : Effect.fail(
            new InvalidInput({ message: invalidInput(spec.id, { message }) })
          );
    }),
    Effect.flatMap((value) =>
      Option.match(
        keysGuarded()
          ? unreadableBy(spec.keyGuard, payloadJson(payload), () =>
              Option.flatMap(
                Schema.encodeUnknownOption(spec.json.input)(value),
                payloadJson
              )
            )
          : Option.none(),
        {
          onNone: () => Effect.succeed(value),
          onSome: (at) =>
            Effect.fail(
              new InvalidInput({
                message: `${spec.id} input at ${at}: ${KEY_NOT_READABLE}`,
              })
            ),
        }
      )
    )
  );

/** Encode a handler's result for the wire; a result that breaks the output schema is a defect. */
export const encodeOutput = <O>(
  spec: FunctionSpec<unknown, O, unknown>,
  value: O
) => Schema.encodeEffect(spec.json.output)(value).pipe(Effect.orDie);
