import { Predicate } from "effect";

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

/**
 * An expected failure as a span or a wide event records it: by its tag alone, with no message and
 * no stack. A failure's message and fields may hold what a service answered, a person's words or a
 * credential echoed back, and traces are kept where the worker does not decide who reads them; the
 * failure itself still reaches its caller whole.
 */
export const expectedError = (failure: unknown): Error => {
  const tag =
    Predicate.hasProperty(failure, "_tag") && typeof failure._tag === "string"
      ? failure._tag
      : "Failure";
  const error = new Error(tag);
  error.name = tag;
  Reflect.deleteProperty(error, "stack");
  return error;
};
