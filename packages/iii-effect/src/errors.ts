/* oxlint-disable max-classes-per-file -- Effect's tagged errors are one-line classes; one file reads better than three. */
import { Data } from "effect";

/** The input did not match the function's input schema. Reaches callers as a failed call. */
export class InvalidInput extends Data.TaggedError("InvalidInput")<{
  readonly functionId: string;
  readonly message: string;
}> {}

/** A call failed for a reason outside the callee's typed failures: refused, timed out, crashed, bad input. */
export class CallFailed extends Data.TaggedError("CallFailed")<{
  readonly functionId: string;
  /** iii's error code, such as `invocation_failed`, `TIMEOUT`, `function_not_found` or `FORBIDDEN`. */
  readonly code: string;
  readonly message: string;
}> {}

/** The engine refused an observer, or it ended before it became active. */
export class ObserveFailed extends Data.TaggedError("ObserveFailed")<{
  readonly code: string;
  readonly message: string;
}> {}

/** iii's error code of a rejected SDK promise, or `UNKNOWN`. */
export const codeOf = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string"
    ? error.code
    : "UNKNOWN";
