// Why iii's storage worker failed a call. Every error of its own reaches a caller as
// `invocation_failed`, with its JSON in the message after a prefix
// (`handler error: {"code":"OBJECT_NOT_FOUND",…}`); a failure of the engine has a code alone.
// https://github.com/iii-hq/workers/tree/main/storage
import { Option, Schema } from "effect";
import type { CallFailed } from "iii-effect/contract";

const StorageError = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.String,
    stage: Schema.optionalKey(Schema.String),
  })
);
const decodeStorageError = Schema.decodeUnknownOption(StorageError);

/**
 * Storage's own code for a failed call, with the stage a bucket failed at; else the call's own
 * code, which says nothing of what storage holds.
 */
export const storageError = (
  failed: Pick<CallFailed, "code" | "message">
): typeof StorageError.Type => {
  const json = failed.message.indexOf("{");
  return Option.getOrElse(
    json === -1
      ? Option.none()
      : decodeStorageError(failed.message.slice(json)),
    () => ({ code: failed.code })
  );
};

/** Whether storage said that it has no such object, or no such bucket. */
export const isNotInStorage = (failed: Pick<CallFailed, "code" | "message">) =>
  ["OBJECT_NOT_FOUND", "UNKNOWN_BUCKET"].includes(storageError(failed).code);
