// Safe identifiers that may cross in a redacted failure. Worker namespaces are lowercase and
// hyphenated; function segments also allow underscores, as in engine::queue::dlq_messages.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const SAFE_FAILURE_ID =
  /^[a-z0-9][a-z0-9-]*(?:::[a-z0-9][a-z0-9_-]*)*$/u;
const SAFE_FAILURE_ID_MAX_LENGTH = 256;

/** Caller detail reads stop after 1.5 seconds. */
export const FAILURE_DETAIL_TIMEOUT_MS = 1500;

/** The harness puts its session marker on each call's metadata. */
export const HARNESS_SESSION_METADATA_KEY = "__harness_session";

const SESSION_MARKER_MAX_LENGTH = 256;

/** Metadata crosses iii as JSON and may be absent on calls made outside an invocation. */
export type CallMetadata = Schema.Json | undefined;

/** Object metadata as a concrete JSON record. */
export type CallMetadataRecord = Record<string, Schema.Json>;

const callMetadataSchema = Schema.Record(Schema.String, Schema.Json);

/** Parses the record form of metadata; arrays and scalar JSON remain valid metadata too. */
export const recordMetadata = (
  metadata: CallMetadata
): CallMetadataRecord | undefined =>
  Option.getOrUndefined(
    Schema.decodeUnknownOption(callMetadataSchema)(metadata)
  );

/** The marker when metadata contains a usable harness session. */
export const harnessSessionOf = (
  metadata: CallMetadata
): string | undefined => {
  const record = recordMetadata(metadata);
  if (
    record === undefined ||
    !Object.hasOwn(record, HARNESS_SESSION_METADATA_KEY)
  ) {
    return undefined;
  }
  const marker = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.String)(
      record[HARNESS_SESSION_METADATA_KEY]
    )
  );
  if (marker === undefined) {
    return undefined;
  }
  const { length } = marker;
  return length > 0 && length <= SESSION_MARKER_MAX_LENGTH ? marker : undefined;
};

const SAFE_FAILURE_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
const isString = Schema.is(Schema.String);

/** Whether a value is safe to expose as a function, service or record id. */
export const isSafeFailureId = (value: unknown): value is string =>
  isString(value) &&
  value.length <= SAFE_FAILURE_ID_MAX_LENGTH &&
  SAFE_FAILURE_ID.test(value);

/** Whether a stable code is safe to include in an envelope or observability record. */
export const isSafeFailureCode = (value: unknown): value is string =>
  isString(value) && SAFE_FAILURE_CODE.test(value);
