// A failed read as a person reads it. A rejected call can arrive as the SDK's JSON envelope
// ({"message":"…"}, {"error":{"message":"…"}} or {"failure":{"_tag":…,"reason":…}}); the page
// shows only its message, short.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const LIMIT = 160;

const ErrorEnvelope = Schema.Union([
  Schema.String,
  Schema.Struct({
    message: Schema.optionalKey(Schema.Unknown),
    error: Schema.optionalKey(Schema.Unknown),
    failure: Schema.optionalKey(Schema.Unknown),
    instance: Schema.optionalKey(Schema.Unknown),
    reason: Schema.optionalKey(Schema.Unknown),
    _tag: Schema.optionalKey(Schema.Unknown),
  }),
]);
const decodeEnvelope = Schema.decodeUnknownOption(ErrorEnvelope);
const parseEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(ErrorEnvelope)
);
const isString = Schema.is(Schema.String);

const messageIn = (envelope: typeof ErrorEnvelope.Type): string | null => {
  if (isString(envelope)) {
    return envelope;
  }
  for (const inner of [envelope.message, envelope.error, envelope.failure]) {
    const nested = decodeEnvelope(inner);
    if (Option.isSome(nested)) {
      const message = messageIn(nested.value);
      if (message !== null) {
        return message;
      }
    }
  }
  const { instance, reason, _tag: tag } = envelope;
  if (isString(reason)) {
    return isString(instance) ? `${instance}: ${reason}` : reason;
  }
  if (isString(tag)) {
    const words = tag
      .replaceAll(/(?<lower>[a-z])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
      .toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  return null;
};

/** The readable part of an error, at most `LIMIT` characters; null stays null. */
export const errorText = (error: string | null): string | null => {
  if (error === null) {
    return null;
  }
  const start = error.indexOf("{");
  const envelope =
    start === -1 ? Option.none() : parseEnvelope(error.slice(start));
  const inner = Option.isNone(envelope) ? null : messageIn(envelope.value);
  const text = (inner ?? error).replaceAll(/\s+/gu, " ").trim();
  if (text === "") {
    return "Couldn't update";
  }
  return text.length > LIMIT ? `${text.slice(0, LIMIT - 1)}…` : text;
};
