/* oxlint-disable max-classes-per-file -- Effect's tagged errors are one-line classes; one file reads better than three. */
import { Schema } from "effect";

/**
 * A call failed for a reason outside the callee's declared failures. `code` says why: iii's own
 * (`TIMEOUT`, `function_not_found`, `FORBIDDEN`, `invocation_failed` for a crash) or this
 * package's (`invalid_input`, `interrupted`, `undecodable_failure`, `invalid_output`). `origin`
 * names the function the failure came from when it is not the one called: a failure that came
 * through several hops, passed on by a callee that does not declare it. A schema, so a contract
 * can declare it and pass it on to its own callers.
 */
export class CallFailed extends Schema.TaggedError<CallFailed>()("CallFailed", {
  code: Schema.String,
  functionId: Schema.String,
  message: Schema.String,
  origin: Schema.optional(Schema.String),
}) {}

/** The engine refused an observer, or it ended before it became active. */
export class ObserveFailed extends Schema.TaggedError<ObserveFailed>()(
  "ObserveFailed",
  { code: Schema.String, message: Schema.String }
) {}

/** The engine refused the worker (another one holds its name): `runMain` exits 1 with it. */
export class WorkerStopped extends Schema.TaggedError<WorkerStopped>()(
  "WorkerStopped",
  { code: Schema.String, message: Schema.String }
) {}

/** iii's error code of a rejected SDK promise, or `UNKNOWN`. */
export const codeOf = (error: unknown): string => {
  try {
    return typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
      ? error.code
      : "UNKNOWN";
  } catch {
    return "UNKNOWN";
  }
};

const describe = (value: unknown): string => {
  try {
    return String(value);
  } catch {
    // An object without a prototype, or one whose toString throws.
    return `unprintable ${typeof value}`;
  }
};

/** The message of anything thrown, whatever it is: never throws itself. */
export const messageOf = (error: unknown): string => {
  try {
    if (error instanceof Error) {
      const { message } = error;
      return typeof message === "string" ? message : describe(message);
    }
  } catch {
    // A message getter that throws.
    return "unreadable error message";
  }
  return describe(error);
};

/** The name of anything thrown, `Error` when it has none that can be read. */
export const nameOf = (error: unknown): string => {
  try {
    return error instanceof Error && typeof error.name === "string"
      ? error.name
      : "Error";
  } catch {
    return "Error";
  }
};

/** The stack of anything thrown, when it has one that can be read. */
export const stackOf = (error: unknown): string | undefined => {
  try {
    return error instanceof Error && typeof error.stack === "string"
      ? error.stack
      : undefined;
  } catch {
    return undefined;
  }
};
