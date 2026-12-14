// The caller's half of how failures cross the engine (wire.ts has the worker's half and says
// why): reading the envelope a callee's failure arrives in, and encoding input and decoding output
// with the callee's contract. It needs no Node, so a page in a browser calls functions with it.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import {
  KEY_NOT_READABLE,
  keysGuarded,
  payloadJson,
  unreadableBy,
} from "./backslash-keys.ts";
import type { FunctionSpec } from "./contract.ts";
import { CallFailed } from "./failures.ts";
import { isRecord } from "./is-record.ts";

// `{"iii-effect": FORMAT, "origin": <function id>, "failure": <typed failure>}` or
// `{"iii-effect": FORMAT, "origin": <function id>, "error": {code, message}}`.
export const FORMAT = 1;
export const ENVELOPE_KEY = "iii-effect";
// Every envelope starts with this, and no other message this package sends does.
export const ENVELOPE_START = `{"${ENVELOPE_KEY}":`;

const parseEnvelope = (
  message: string
): Record<string, unknown> | undefined => {
  if (!message.startsWith(ENVELOPE_START)) {
    return undefined;
  }
  try {
    const body: unknown = JSON.parse(message);
    return isRecord(body) ? body : undefined;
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
