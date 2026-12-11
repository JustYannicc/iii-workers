/* oxlint-disable max-classes-per-file -- invalid input and the guard's three refusals, one line each. */
// How failures cross the engine. The Node SDK sends every handler failure to the caller as
// `{ code: "invocation_failed", message, stacktrace }` (`handlerErrorBody`): the code is fixed
// and nothing else is kept, so this package puts its own failures in the message as JSON, an
// envelope that names its format and the function it came from. It is a workaround for the
// error-code item in docs/upstream.md and should go when that lands: this file is the whole of it.
import { Cause, Data, Effect, Option, Predicate, Schema } from "effect";

import type { AnySpec, FunctionSpec } from "./contract.ts";
import { messageOf, nameOf, stackOf } from "./errors.ts";
import { CallFailed } from "./failures.ts";
import { cleanPaths } from "./host-paths.ts";

/** The payload did not decode with the function's input schema. Becomes `CallFailed{code: "invalid_input"}` for the caller. */
export class InvalidInput extends Data.TaggedError("InvalidInput")<{
  readonly message: string;
}> {}

/** The rules denied the call. Becomes `CallFailed{code: "denied"}` for the caller. */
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

/** A guard's refusal as the code and message it carries to the caller. */
const refusal = (
  value: unknown
): { readonly code: string; readonly message: string } | undefined => {
  if (value instanceof Denied) {
    return { code: "denied", message: value.message };
  }
  if (value instanceof Held) {
    return { code: "held", message: value.message };
  }
  return value instanceof RulesUnavailable
    ? { code: "rules_unavailable", message: value.message }
    : undefined;
};

// `{"iii-effect": FORMAT, "origin": <function id>, "failure": <typed failure>}` or
// `{"iii-effect": FORMAT, "origin": <function id>, "error": {code, message}}`.
const FORMAT = 1;
const ENVELOPE_KEY = "iii-effect";
// Every envelope starts with this, and no other message this package sends does.
const ENVELOPE_START = `{"${ENVELOPE_KEY}":`;

const expected = (message: string): Error => {
  const error = new Error(message);
  // An expected failure carries no stack: it says nothing useful and names paths on this host.
  Reflect.deleteProperty(error, "stack");
  return error;
};

const envelope = (origin: string, body: Record<string, unknown>) =>
  expected(JSON.stringify({ [ENVELOPE_KEY]: FORMAT, origin, ...body }));

/** A defect as an Error: its name, message and stack as thrown, read without ever throwing. */
export const defectOf = (defect: unknown): Error => {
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

/**
 * The Error a handler throws for the SDK. A declared failure is encoded with the contract's error
 * schema; invalid input, the guard's refusals and interruption become this package's own codes;
 * anything else is a defect. This is the only place an envelope is made.
 */
export const wireError = (
  spec: AnySpec,
  cause: Cause.Cause<unknown>
): Error => {
  const failure = Cause.findErrorOption(cause);
  if (Option.isSome(failure)) {
    const { value } = failure;
    if (value instanceof InvalidInput) {
      return envelope(spec.id, {
        error: { code: "invalid_input", message: value.message },
      });
    }
    const refused = refusal(value);
    if (refused !== undefined) {
      return envelope(spec.id, { error: refused });
    }
    const encoded =
      spec.json.error === undefined
        ? Option.none()
        : Schema.encodeUnknownOption(spec.json.error)(value);
    if (Option.isSome(encoded)) {
      return envelope(spec.id, { failure: encoded.value });
    }
  }
  if (Cause.hasInterruptsOnly(cause)) {
    return envelope(spec.id, {
      error: { code: "interrupted", message: `${spec.id} was interrupted` },
    });
  }
  return wireDefect(Cause.squash(cause));
};

const parseEnvelope = (
  message: string
): Record<string, unknown> | undefined => {
  if (!message.startsWith(ENVELOPE_START)) {
    return undefined;
  }
  try {
    const body: unknown = JSON.parse(message);
    return Predicate.isObject(body) && !Array.isArray(body) ? body : undefined;
  } catch {
    return undefined;
  }
};

const tagOf = (value: unknown) =>
  Predicate.hasProperty(value, "_tag") && typeof value._tag === "string"
    ? value._tag
    : "unknown";

/** What an envelope says happened, in words, for a caller that may not decode it. */
const summary = (body: Record<string, unknown>) => {
  const own = body.error;
  return Predicate.hasProperty(own, "code")
    ? `${String(own.code)}: ${Predicate.hasProperty(own, "message") ? String(own.message) : ""}`
    : `failed with ${tagOf(body.failure)}`;
};

/**
 * The failure a call surfaces. A message that is not an envelope is iii's own failure, kept as it
 * came. An envelope from the function called is decoded: its typed failure when this contract
 * decodes it, this package's own code otherwise. An envelope from any other function (passed on
 * by a callee that does not declare it) is a `CallFailed` naming its `origin`, never a typed
 * failure of the function called.
 */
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
      `${spec.id} failed in failure format ${String(body[ENVELOPE_KEY])}, which this caller does not know`
    );
  }
  const origin = typeof body.origin === "string" ? body.origin : "unknown";
  if (origin !== spec.id) {
    return fail(
      "invocation_failed",
      `${origin} ${summary(body)}; ${spec.id} passed it on`,
      origin
    );
  }
  const own = body.error;
  if (own !== undefined) {
    return Predicate.hasProperty(own, "code") &&
      Predicate.hasProperty(own, "message")
      ? fail(String(own.code), String(own.message))
      : fail("undecodable_failure", `${spec.id} failed with a malformed error`);
  }
  const raw = body.failure;
  // The raw body is never passed on: a caller with an outdated contract gets a failure it cannot
  // mistake for a typed one, and neither can the callers above it.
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

const invalidInput = (id: string, issue: { readonly message: string }) =>
  `invalid input for ${id}: ${issue.message}`;

/** Decode a payload as the spec's input, failing with `InvalidInput`. */
export const decodeInput = <I>(
  spec: FunctionSpec<I, unknown, unknown>,
  payload: unknown
) =>
  Schema.decodeUnknownEffect(spec.json.input)(payload).pipe(
    Effect.mapError(
      (issue) => new InvalidInput({ message: invalidInput(spec.id, issue) })
    )
  );

/** Encode a handler's result for the wire; a result that breaks the output schema is a defect. */
export const encodeOutput = <O>(
  spec: FunctionSpec<unknown, O, unknown>,
  value: O
) => Schema.encodeEffect(spec.json.output)(value).pipe(Effect.orDie);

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

/** Decode a call's result; a result that breaks the callee's output schema fails the call. */
export const decodeOutput = <O>(
  spec: FunctionSpec<unknown, O, unknown>,
  value: unknown
) =>
  Schema.decodeUnknownEffect(spec.json.output)(value).pipe(
    Effect.mapError(
      (issue) =>
        new CallFailed({
          code: "invalid_output",
          functionId: spec.id,
          message: issue.message,
        })
    )
  );
