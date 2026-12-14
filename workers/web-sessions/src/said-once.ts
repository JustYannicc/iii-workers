// A repeating job (the hourly keep-alive, the marks it saves) says a failure once per change: the
// first time a cause turns up for a key, and again only when the cause differs or after the key
// went well in between. It never swallows one, and never says the same one every hour.
import { Effect } from "effect";

const said = new Map<string, string>();

/** Logs `cause` for `key` unless it is the cause said last for that key. */
export const sayOnChange = (key: string, cause: string) =>
  Effect.suspend(() => {
    if (said.get(key) === cause) {
      return Effect.void;
    }
    said.set(key, cause);
    return Effect.logWarning(`${key}: ${cause}`);
  });

/** `key` went well: the next failure for it is said again. */
export const wentWell = (key: string) =>
  Effect.sync(() => {
    said.delete(key);
  });

/** What a failure says, without anything it carries beyond its tag and message. */
export const causeOf = (failure: {
  readonly _tag?: string;
  readonly message?: string;
}) => `${failure._tag ?? "failure"}: ${failure.message ?? ""}`.trim();
