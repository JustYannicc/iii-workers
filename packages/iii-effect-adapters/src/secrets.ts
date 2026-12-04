// A secret from iii's `secrets` worker as an Effect `Redacted`: a reference (`secret://NAME`,
// `env://NAME`) goes in, the value comes back redacted, and nothing is kept in between.
import { Effect, Redacted, Schema } from "effect";
import { call, defineFunction, SecretRef } from "iii-effect";
import type { IIIWorker } from "iii-effect";

/**
 * A secret did not resolve. `code` is the secrets worker's (`SECRET_FORBIDDEN`, `SECRET_NOT_FOUND`,
 * `INVALID_REFERENCE`, `KEY_UNAVAILABLE`, …) or the engine's (`TIMEOUT`, `function_not_found`), and
 * `message` is the worker's, which never carries a value. `ref` is absent when the reference was
 * malformed: it may be a value pasted in the wrong place, so it is not repeated.
 */
export class SecretUnavailable extends Schema.TaggedError<SecretUnavailable>()(
  "SecretUnavailable",
  {
    code: Schema.String,
    message: Schema.String,
    ref: Schema.optionalKey(Schema.String),
  }
) {}

/** `secrets::resolve`, as `engine::functions::info` describes it on iii 0.27.1. */
const resolve = defineFunction({
  description:
    "The value behind secret://NAME or env://NAME, for a worker listed in the secret's consumers.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});

/** Whether a value is a well-formed `SecretRef` (`secret://NAME` or `env://NAME`). */
export const isReference = Schema.is(SecretRef);

/**
 * The value behind `ref`, a `SecretRef` from a setting, resolved through `secrets::resolve` for
 * this worker, which must be among the secret's consumers. A reference `SecretRef` refuses (a bare
 * NAME, surrounding whitespace) fails with `INVALID_REFERENCE` without a call. Nothing is cached:
 * each call asks again, and the caller holds the `Redacted` for as long as it needs the value.
 * It prints, logs and serializes as `<redacted:REF>`; `Redacted.value` is the only way to the
 * plaintext.
 *
 * `env://NAME` resolves against the secrets worker's environment (the project's `.env`, then that
 * process's variables, usually on the engine host), never this worker's own `process.env`.
 * Settings are read with placeholder expansion off, so a reference arrives here as written.
 *
 * Two security facts measured on iii 0.27.1: any worker on the engine can add itself to a
 * secret's consumers with `secrets::access`, so the consumers list is not a boundary between
 * workers; and the SDK records a handler's input and output on its trace span, masking by field
 * name only, so a resolved value must never be returned from a handler or sent as a call payload.
 */
export const resolveSecret = (
  ref: string
): Effect.Effect<Redacted.Redacted, SecretUnavailable, IIIWorker> => {
  if (!isReference(ref)) {
    return Effect.fail(
      new SecretUnavailable({
        code: "INVALID_REFERENCE",
        message: "a reference is secret://NAME or env://NAME",
      })
    );
  }
  return call(resolve, { ref }).pipe(
    Effect.map(({ value }) => Redacted.make(value, { label: ref })),
    Effect.mapError(
      (failed) =>
        new SecretUnavailable({
          code: failed.code,
          // A result that breaks the schema is described with the value in it.
          message:
            failed.code === "invalid_output"
              ? "secrets::resolve answered with something other than { name, value }"
              : failed.message,
          ref,
        })
    )
  );
};
