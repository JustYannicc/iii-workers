import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const FailureEnvelope = Schema.Struct({
  "iii-effect": Schema.Literal(1),
  code: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(
    Schema.Struct({
      code: Schema.String,
      message: Schema.String,
    })
  ),
  failure: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  origin: Schema.String,
  redacted: Schema.optionalKey(Schema.Boolean),
});

const envelopeFromMessage = (message: string) => {
  try {
    return Schema.decodeUnknownOption(FailureEnvelope)(JSON.parse(message));
  } catch {
    return Option.none();
  }
};

interface CallError extends Error {
  readonly code?: string;
}

/** A failure as a person reads it: an iii-effect envelope decoded, anything else as iii sent it. */
export const callErrorText = (error: CallError): string => {
  const code = error.code ?? "error";
  const sent = error.message;
  const message = sent.startsWith(`${code}: `)
    ? sent.slice(code.length + 2)
    : sent;
  if (!message.startsWith('{"iii-effect":')) {
    return `${code}: ${message}`;
  }
  const body = Option.getOrUndefined(envelopeFromMessage(message));
  if (body === undefined) {
    return `${code}: ${message}`;
  }
  if (body.error !== undefined) {
    return `${body.origin}: ${body.error.code}: ${body.error.message}`;
  }
  const failure = body.failure ?? {};
  const { _tag, ...fields } = failure;
  const tag =
    Option.getOrUndefined(Schema.decodeUnknownOption(Schema.String)(_tag)) ??
    "Failure";
  if (body.redacted === true) {
    return `${body.origin} failed (${body.code ?? "unknown"}) with ${tag} ${JSON.stringify(fields)}`;
  }
  return `${body.origin} failed with ${tag} ${JSON.stringify(fields)}`;
};
