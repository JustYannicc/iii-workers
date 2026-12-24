// The chat an agent's call comes from: the harness stamps it on every call it makes for one, and an
// agent cannot set it.
import { Option, Schema } from "effect";
import type { Invocation } from "iii-effect";

const readStamp = Schema.decodeUnknownOption(
  Schema.Struct({ __harness_session: Schema.NonEmptyString })
);

export const sessionOf = (
  invocation: Invocation | undefined
): string | undefined =>
  invocation?.caller?.worker === "harness"
    ? Option.getOrUndefined(readStamp(invocation.metadata))?.__harness_session
    : undefined;
