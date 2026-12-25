// The chat an agent's call comes from: the harness stamps it on every call it makes for one, and an
// agent cannot set it.
import { Effect, Option, Schema } from "effect";
import { callerName, CurrentInvocation } from "iii-effect";

const readStamp = Schema.decodeUnknownOption(
  Schema.Struct({ __harness_session: Schema.NonEmptyString })
);

export const callersChat = Effect.gen(function* chatOfCaller() {
  if ((yield* callerName) !== "harness") {
    return;
  }
  const invocation = yield* CurrentInvocation;
  return Option.getOrUndefined(readStamp(invocation?.metadata))
    ?.__harness_session;
});
