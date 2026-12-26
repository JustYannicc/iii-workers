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

/**
 * The codes a record may name beside `CallFailed`: this package's own, the engine's, the SDK's and
 * those iii's stock workers and the workers here fail a call with. A code is an open string in the contract, so
 * any other one stays off records; the caller still gets it.
 */
const RECORDED_CALL_CODES = new Set([
  "ADAPTER_ERROR",
  "BACKEND_AUTH_FAILED",
  "BUCKET_UNAVAILABLE",
  "ClaudeWeeksUnavailable",
  "DECRYPT_FAILED",
  "DESERIALIZATION_ERROR",
  "DRIVER_ERROR",
  "FORBIDDEN",
  "GaugeFailure",
  "INVALID_ARGUMENTS",
  "INVALID_HISTORY",
  "INVALID_REFERENCE",
  "INVALID_REQUEST",
  "JSON_ERROR",
  "KEY_MISMATCH",
  "KEY_UNAVAILABLE",
  "LOCAL_DEPTH_EXCEEDED",
  "LiveLimitsUnavailable",
  "NOT_FOUND",
  "NOT_OBSERVABLE",
  "OUTCOME_UNKNOWN",
  "OVERLOADED",
  "PlanningStatusUnavailable",
  "RESOURCE_NOT_FOUND",
  "SCHEDULE_NOT_FOUND",
  "SECRET_BACKEND_UNAVAILABLE",
  "SECRET_FORBIDDEN",
  "SECRET_NOT_FOUND",
  "SOURCE_CHANGED",
  "SOURCE_NOT_FOUND",
  "STREAM_ABORTED",
  "STREAM_CLOSED",
  "TARGET_ERROR",
  "TARGET_UNAVAILABLE",
  "TIMEOUT",
  "TRANSACTION_NOT_FOUND",
  "ToolsUnavailable",
  "UNAUTHENTICATED",
  "UNKNOWN",
  "VAULT_ERROR",
  "answer_unwritten",
  "blocked_host",
  "caller_unanswered",
  "delete_conflict",
  "denied",
  "enqueue_error",
  "failure_detail_unavailable",
  "flow",
  "function_not_found",
  "function_not_invokable",
  "held",
  "http_error",
  "interrupted",
  "invalid_input",
  "invalid_output",
  "invocation_error",
  "invocation_failed",
  "invocation_stopped",
  "not_found",
  "payload_too_large",
  "rate_limited",
  "redacted_failure",
  "result_not_saved",
  "row_exists",
  "rules_unavailable",
  "serialization_error",
  "timeout",
  "undecodable_failure",
]);

/** Whether a failed call's code may be named on a span or in a log. */
export const isRecordedCallCode = (value: unknown): value is string =>
  isString(value) && RECORDED_CALL_CODES.has(value);
