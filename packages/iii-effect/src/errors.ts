import { Predicate } from "effect";

import { cleanPaths } from "./host-paths.ts";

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

/** The most of an expected failure's message a span or an event records. */
const MAX_EXPECTED_MESSAGE = 2048;

/** What an expected failure says: its message, else its fields as JSON, else nothing. */
const said = (failure: unknown): string => {
  if (typeof failure === "string") {
    return failure;
  }
  const own = failure instanceof Error ? messageOf(failure) : "";
  if (own !== "" || typeof failure !== "object" || failure === null) {
    return own;
  }
  try {
    const fields = Object.fromEntries(
      Object.entries(failure).filter(([key]) => key !== "_tag")
    );
    return Object.keys(fields).length === 0 ? "" : JSON.stringify(fields);
  } catch {
    return "";
  }
};

/**
 * An expected failure as a span or a wide event records it: its tag as the name, what it says
 * (its message, else its fields) without this host's paths and capped, and no stack.
 */
export const expectedError = (failure: unknown): Error => {
  const tag =
    Predicate.hasProperty(failure, "_tag") && typeof failure._tag === "string"
      ? failure._tag
      : "Failure";
  const message = said(failure);
  const error = new Error(
    cleanPaths(message === "" ? tag : message).slice(0, MAX_EXPECTED_MESSAGE)
  );
  error.name = tag;
  Reflect.deleteProperty(error, "stack");
  return error;
};
