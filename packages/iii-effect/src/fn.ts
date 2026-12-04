// A function's contract: its id, its typed input, output and failure, and the JSON Schemas
// the engine shows for it. Workers that call the function import the same contract.
import { Cause, Effect, Option, Predicate, Schema } from "effect";

import { CallFailed, codeOf, InvalidInput } from "./errors.ts";

/** A schema whose values cross the engine as JSON, with no services needed to decode or encode them. */
export type WireSchema<T> = Schema.Top & {
  readonly Type: T;
  readonly DecodingServices: never;
  readonly EncodingServices: never;
};

export interface FunctionSpec<I, O, E> {
  readonly id: string;
  readonly description: string;
  readonly input: WireSchema<I>;
  readonly output: WireSchema<O>;
  /** The typed failures the handler may return. Callers decode them back into this type. */
  readonly error: WireSchema<E> | undefined;
}

export const defineFunction = <I, O, E = never>(spec: {
  readonly id: string;
  readonly description: string;
  readonly input: WireSchema<I>;
  readonly output: WireSchema<O>;
  readonly error?: WireSchema<E> | undefined;
}): FunctionSpec<I, O, E> => ({ ...spec, error: spec.error });

/** JSON Schema of the JSON form of `schema`, in the shape `request_format` and `response_format` take. */
export const jsonFormat = (schema: Schema.Top): Record<string, unknown> => {
  const document = Schema.toJsonSchemaDocument(schema);
  const definitions =
    Object.keys(document.definitions).length > 0
      ? { $defs: document.definitions }
      : {};
  return { ...document.schema, ...definitions };
};

/** What the engine shows for a function: its description and both formats. */
export const registration = (
  spec: FunctionSpec<unknown, unknown, unknown>
) => ({
  description: spec.description,
  request_format: jsonFormat(spec.input),
  response_format: jsonFormat(spec.output),
});

// The engine passes a handler's failure on as `{ code: "invocation_failed", message }` and keeps
// no other field, so a typed failure travels in the message as JSON under this key.
const FAILURE_KEY = "iii-effect/failure";

const jsonCodec = <T>(schema: WireSchema<T>) => Schema.toCodecJson(schema);

// An expected failure goes out without a stack: the SDK would send it to the caller, where it
// says nothing useful and names paths on this host.
const expected = (message: string): Error => {
  const error = new Error(message);
  Reflect.deleteProperty(error, "stack");
  return error;
};

/**
 * The Error a handler throws for the SDK. A typed failure is encoded with the spec's error
 * schema so callers can decode it; invalid input and defects become readable messages.
 */
export const wireError = (
  spec: FunctionSpec<unknown, unknown, unknown>,
  cause: Cause.Cause<unknown>
): Error => {
  const failure = Cause.findErrorOption(cause);
  if (Option.isSome(failure)) {
    const { value } = failure;
    if (value instanceof InvalidInput) {
      return expected(value.message);
    }
    if (spec.error !== undefined) {
      const encoded = Schema.encodeUnknownOption(jsonCodec(spec.error))(value);
      if (Option.isSome(encoded)) {
        return expected(JSON.stringify({ [FAILURE_KEY]: encoded.value }));
      }
    }
  }
  if (Cause.hasInterruptsOnly(cause)) {
    return expected(`${spec.id} was interrupted`);
  }
  const squashed = Cause.squash(cause);
  return squashed instanceof Error ? squashed : new Error(String(squashed));
};

const stripCode = (code: string, message: string): string =>
  message.startsWith(`${code}: `) ? message.slice(code.length + 2) : message;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** The failure a call surfaces: the callee's typed failure when the message carries one, else `CallFailed`. */
export const callFailure = <E>(
  spec: FunctionSpec<unknown, unknown, E>,
  error: unknown
): Effect.Effect<never, E | CallFailed> => {
  const code = codeOf(error);
  const message = stripCode(
    code,
    error instanceof Error ? error.message : String(error)
  );
  const failed = new CallFailed({ code, functionId: spec.id, message });
  const body = parseJson(message);
  if (spec.error === undefined || !Predicate.hasProperty(body, FAILURE_KEY)) {
    return Effect.fail(failed);
  }
  const typed = Schema.decodeUnknownOption(jsonCodec(spec.error))(
    body[FAILURE_KEY]
  );
  return Option.isSome(typed) ? Effect.fail(typed.value) : Effect.fail(failed);
};

/** Decode a payload as the spec's input, failing with `InvalidInput`. */
export const decodeInput = <I>(
  spec: FunctionSpec<I, unknown, unknown>,
  payload: unknown
) =>
  Schema.decodeUnknownEffect(jsonCodec(spec.input))(payload).pipe(
    Effect.mapError(
      (issue) =>
        new InvalidInput({
          functionId: spec.id,
          message: `invalid input for ${spec.id}: ${issue.message}`,
        })
    )
  );

/** Encode a handler's result for the wire; a result that breaks the output schema is a defect. */
export const encodeOutput = <O>(
  spec: FunctionSpec<unknown, O, unknown>,
  value: O
) => Schema.encodeEffect(jsonCodec(spec.output))(value).pipe(Effect.orDie);

/** Encode a caller's input for the wire; input that breaks the schema is a defect of the caller. */
export const encodeInput = <I>(
  spec: FunctionSpec<I, unknown, unknown>,
  value: I
) => Schema.encodeEffect(jsonCodec(spec.input))(value).pipe(Effect.orDie);

/** Decode a call's result; a result that breaks the callee's output schema fails the call. */
export const decodeOutput = <O>(
  spec: FunctionSpec<unknown, O, unknown>,
  value: unknown
) =>
  Schema.decodeUnknownEffect(jsonCodec(spec.output))(value).pipe(
    Effect.mapError(
      (issue) =>
        new CallFailed({
          code: "invalid_output",
          functionId: spec.id,
          message: issue.message,
        })
    )
  );
