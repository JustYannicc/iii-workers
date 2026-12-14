// A call that repeats says a failure once per change, never swallows it: a warning with the
// failure's kind when it starts failing or fails differently, and one note when it works again.
// The kind is a typed failure's tag, or "defect" / "interrupted"; never its message, which can
// carry what the failure saw.
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const Tagged = Schema.Struct({ _tag: Schema.String });

/** The kind of a failure, safe to log. */
export const failureKind = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.findErrorOption(cause);
  if (Option.isSome(error)) {
    return Option.match(Schema.decodeUnknownOption(Tagged)(error.value), {
      onNone: () => "failure",
      onSome: ({ _tag }) => _tag,
    });
  }
  return Cause.hasInterruptsOnly(cause) ? "interrupted" : "defect";
};

/** The last failure kind each repeating call reported, by the call's key. */
export type FailureMemory = Map<string, string>;

/** Warn once per change of failure for `key`; quiet while it fails the same way. */
export const sayFailure = (
  memory: FailureMemory,
  key: string,
  what: string,
  cause: Cause.Cause<unknown>
) =>
  Effect.suspend(() => {
    const kind = failureKind(cause);
    if (memory.get(key) === kind) {
      return Effect.void;
    }
    memory.set(key, kind);
    return Effect.logWarning(`${what} failed`).pipe(
      Effect.annotateLogs({ code: kind, key })
    );
  });

/** Say once that `key` works again, when it had failed. */
export const sayRecovered = (
  memory: FailureMemory,
  key: string,
  what: string
) =>
  Effect.suspend(() =>
    memory.delete(key)
      ? Effect.logInfo(`${what} works again`).pipe(Effect.annotateLogs({ key }))
      : Effect.void
  );
