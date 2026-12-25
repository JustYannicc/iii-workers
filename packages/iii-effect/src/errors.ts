// Effect's modules, never its barrel: a page's client names failures too.
import type * as Cause from "effect/Cause";
import * as ErrorReporter from "effect/ErrorReporter";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import {
  isRecordedCallCode,
  isSafeFailureCode,
} from "./failure-identifiers.ts";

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
export interface FailureIdentity {
  readonly tag: string;
  readonly code: string;
}

export const FailureIdentitySourceSchema = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.Unknown),
  name: Schema.optionalKey(Schema.Unknown),
});
export type FailureIdentitySource = typeof FailureIdentitySourceSchema.Type;

const EMPTY_FAILURE: FailureIdentitySource = {};

type Raised = Cause.Fail<unknown>["error"];

/** What a failure's identity is read from: the failure itself, since its class says its tag. */
export const identitySource = (
  failure: Raised
): FailureIdentitySource | undefined =>
  Predicate.isObject(failure) ? failure : undefined;
const expectedErrors = new WeakMap<object, Error>();
const reportedErrors = new WeakMap<object, Error>();
const safeExpectedErrors = new WeakSet<object>();
const safeReportedErrors = new WeakSet<object>();
const safeIdentities = new WeakMap<object, FailureIdentity>();

interface ReporterAnnotations {
  [ErrorReporter.ignore]?: true;
  [ErrorReporter.severity]?: typeof ReporterSeverity.Type;
}

const ReporterSeverity = Schema.Literals([
  "Fatal",
  "Error",
  "Warn",
  "Info",
  "Debug",
  "Trace",
]);
const isReporterSeverity = Schema.is(ReporterSeverity);

/** Copy only the safe ErrorReporter controls, never arbitrary domain attributes. */
export const reporterAnnotationsOf = (
  failure: FailureIdentitySource
): ReporterAnnotations => {
  try {
    const ignored =
      Predicate.hasProperty(failure, ErrorReporter.ignore) &&
      failure[ErrorReporter.ignore] === true;
    const severity = Predicate.hasProperty(failure, ErrorReporter.severity)
      ? failure[ErrorReporter.severity]
      : undefined;
    const annotations: ReporterAnnotations = {};
    if (ignored) {
      annotations[ErrorReporter.ignore] = true;
    }
    if (isReporterSeverity(severity)) {
      annotations[ErrorReporter.severity] = severity;
    }
    return annotations;
  } catch {
    return {};
  }
};

type Made = Error["constructor"];

/** The literal in the `_tag` field of a class made with `Schema.TaggedError`. */
const tagField = (made: Made): string | undefined => {
  const at = ["fields", "_tag", "ast", "literal"] as const;
  let value: unknown = made;
  for (const key of at) {
    if (!Predicate.hasProperty(value, key)) {
      return undefined;
    }
    value = value[key];
  }
  return Predicate.isString(value) ? value : undefined;
};

/**
 * The tag a failure's class declares: the literal in a schema class's fields, whatever identifier
 * the class has, else the `name` Effect gives a tagged error's prototype. A tag set while the
 * worker runs, on a plain error or an object, is text like any other.
 */
const declaredTag = (failure: FailureIdentitySource): string | undefined => {
  const { _tag } = failure;
  if (!(failure instanceof Error) || !isSafeFailureCode(_tag)) {
    return undefined;
  }
  // The class that names itself is the nearest one with a tag or a `name` of its own.
  for (
    let owner = Reflect.getPrototypeOf(failure);
    owner !== null && owner !== Error.prototype;
    owner = Reflect.getPrototypeOf(owner)
  ) {
    const declared = tagField(owner.constructor);
    if (declared !== undefined) {
      return declared === _tag ? _tag : undefined;
    }
    const name = Object.getOwnPropertyDescriptor(owner, "name");
    if (name !== undefined) {
      return name.value === _tag ? _tag : undefined;
    }
  }
  return undefined;
};

/** A failure's observable identity, without reading its message or domain fields. */
export const failureIdentity = (
  failure: FailureIdentitySource = EMPTY_FAILURE
): FailureIdentity => {
  try {
    const tag = declaredTag(failure) ?? "Failure";
    const code =
      tag === "CallFailed" && Predicate.hasProperty(failure, "code")
        ? failure.code
        : undefined;
    return { code: isRecordedCallCode(code) ? code : tag, tag };
  } catch {
    return { code: "Failure", tag: "Failure" };
  }
};

const cached = (
  cache: WeakMap<object, Error>,
  failure: FailureIdentitySource
): Error | undefined => cache.get(failure);

const remember = (
  cache: WeakMap<object, Error>,
  failure: FailureIdentitySource,
  error: Error
): void => {
  cache.set(failure, error);
};

const identityOf = (failure: FailureIdentitySource): FailureIdentity =>
  safeIdentities.has(failure)
    ? (safeIdentities.get(failure) ?? failureIdentity(failure))
    : failureIdentity(failure);

const newExpectedError = (identity: FailureIdentity): Error => {
  const error = new Error(identity.tag);
  error.name = identity.tag;
  Reflect.deleteProperty(error, "stack");
  safeIdentities.set(error, identity);
  return error;
};

/** An expected failure's tag-only shape for wide events and spans. */
export const expectedError = (
  failure: FailureIdentitySource = EMPTY_FAILURE
): Error => {
  if (failure instanceof Error && safeExpectedErrors.has(failure)) {
    return failure;
  }
  const existing = cached(expectedErrors, failure);
  if (existing !== undefined) {
    return existing;
  }
  const error = newExpectedError(identityOf(failure));
  safeExpectedErrors.add(error);
  remember(expectedErrors, failure, error);
  return error;
};

/** A tag and stable code for an error reporter. */
export const reportedError = (failure: FailureIdentitySource): Error => {
  if (failure instanceof Error && safeReportedErrors.has(failure)) {
    return failure;
  }
  const existing = cached(reportedErrors, failure);
  if (existing !== undefined) {
    return existing;
  }
  const identity = identityOf(failure);
  const error = newExpectedError(identity);
  Object.assign(error, {
    code: identity.code,
    ...reporterAnnotationsOf(failure),
  });
  safeReportedErrors.add(error);
  remember(reportedErrors, failure, error);
  return error;
};

/** Whether this Error is the tag/code-only copy used by ErrorReporter. */
export const isReportedError = (failure: Error): failure is Error =>
  failure instanceof Error && safeReportedErrors.has(failure);

/** Whether this Error is one of the tag-only or tag/code-only safe copies. */
export const isExpectedError = (failure: Error): failure is Error =>
  failure instanceof Error &&
  (safeExpectedErrors.has(failure) || safeReportedErrors.has(failure));
