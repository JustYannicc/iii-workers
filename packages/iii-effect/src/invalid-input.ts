// Keep the expectations a page translates and the instructions a check gives an agent.
// Neither the issue's path nor a check's own words can be copied as they stand.
import { map } from "effect/Array";
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import type { AnySpec, FunctionSpec, WireSchema } from "./contract.ts";
import { places } from "./error-places.ts";

const NEUTRAL = "Expected a value that meets the contract";
const MOST_VALUES = 4096;
const PREFIX = 20;

/** Strip reported inputs before Effect can render them, including those on nested issues. */
const withoutInput = ({
  input: _input,
  ...issue
}: SchemaIssue.Issue): SchemaIssue.Issue => {
  if ("issue" in issue) {
    return { ...issue, issue: withoutInput(issue.issue) };
  }
  if (issue._tag === "Composite") {
    return { ...issue, issues: map(issue.issues, withoutInput) };
  }
  if (issue._tag === "AnyOf") {
    return { ...issue, issues: issue.issues.map(withoutInput) };
  }
  return issue;
};

interface RejectedInput {
  readonly issue: Schema.SchemaError;
  readonly value: unknown;
}

const escaped = (text: string) => JSON.stringify(text).slice(1, -1);

/** Checks sometimes quote a value as JSON or give only its beginning. */
const privateWords = (declared: ReadonlySet<string>, input: RejectedInput) => {
  const words = new Set<string>();
  const starts = new Set<string>();
  const keep = (text: string) => {
    if (text.length < 3 || declared.has(text)) {
      return;
    }
    words.add(text);
    words.add(escaped(text));
    if (text.length > PREFIX) {
      const start = text.slice(0, PREFIX);
      starts.add(start);
      starts.add(escaped(start));
    }
  };
  const pending: unknown[] = [input.value];
  let remaining = MOST_VALUES - 1;
  while (pending.length > 0) {
    const value = pending.pop();
    if (Predicate.isString(value) || Predicate.isNumber(value)) {
      keep(String(value));
    } else if (Predicate.isObjectOrArray(value)) {
      const array = Array.isArray(value);
      if (array && value.length > remaining) {
        return;
      }
      if (
        !array &&
        Object.getPrototypeOf(value) !== Object.prototype &&
        Object.getPrototypeOf(value) !== null
      ) {
        return;
      }
      const keys = Object.keys(value);
      remaining -= keys.length;
      if (remaining < 0) {
        return;
      }
      for (const key of keys) {
        if (!array) {
          keep(key);
        }
        const field = Object.getOwnPropertyDescriptor(value, key);
        if (field === undefined || !Object.hasOwn(field, "value")) {
          return;
        }
        pending.push(field.value);
      }
    } else if (
      value !== null &&
      value !== undefined &&
      !Predicate.isBoolean(value)
    ) {
      return;
    }
  }
  const ordered = [...words].toSorted(
    (left, right) => right.length - left.length
  );
  return {
    declared,
    long: ordered.filter((word) => word.length > PREFIX),
    short: ordered.filter((word) => word.length <= PREFIX),
    starts: [...starts],
  };
};

/** Mask a whole value before any shorter word in it. With only its start we cannot know where to stop. */
const screen = (words: ReturnType<typeof privateWords>, message: string) => {
  if (words === undefined) {
    return NEUTRAL;
  }
  let safe = message;
  const remains = (word: string) => safe.includes(word);
  for (const word of words.long) {
    safe = safe.replaceAll(word, "…");
  }
  // A list of choices can contain the first 20 characters of a misspelt one.
  // Ignore only whole declared names here, never a longer token with the same beginning.
  // A check must not change white space in a value it repeats: a cut-off one is found by it.
  const clipped = (start: string) => {
    if (!safe.includes(start)) {
      return false;
    }
    const rest = safe.replaceAll(/[^,\s]+/gu, (part) => {
      if (!part.startsWith(start) || !words.declared.has(part)) {
        return part;
      }
      // A space or comma following the name may itself belong to a cut-off input.
      const continues = words.long.some(
        (word) =>
          word.startsWith(part) && safe.includes(word.slice(0, part.length + 1))
      );
      return continues ? part : "…";
    });
    return rest.includes(start);
  };
  // Check before a short word can hide a cut-off one.
  if (words.starts.some(clipped)) {
    return NEUTRAL;
  }
  for (const word of words.short) {
    safe = safe.replaceAll(word, "…");
  }
  return words.long.some(remains) ||
    words.short.some(remains) ||
    words.starts.some(clipped)
    ? NEUTRAL
    : safe;
};

/** Keep the library's expectations even when the caller happened to write e.g. "number". */
const formatted = (words: ReturnType<typeof privateWords>) => {
  const screened = (message: string) => screen(words, message);
  return SchemaIssue.makeFormatterStandardSchemaV1({
    checkHook: (issue) => {
      const message = SchemaIssue.defaultCheckHook(issue);
      if (message !== undefined) {
        return screened(message);
      }
      // A custom filter can also supply the expectation on the inner issue.
      const inner = issue.issue;
      return inner._tag === "InvalidValue" &&
        inner.annotations?.expected !== undefined
        ? screened(SchemaIssue.defaultLeafHook(inner))
        : undefined;
    },
    leafHook: (issue) => {
      const message = SchemaIssue.defaultLeafHook(issue);
      const annotations =
        "annotations" in issue ? issue.annotations : issue.ast.annotations;
      const custom =
        annotations !== undefined &&
        ("message" in annotations ||
          "messageMissingKey" in annotations ||
          "messageUnexpectedKey" in annotations ||
          (issue._tag === "InvalidValue" && "expected" in annotations));
      return custom ? screened(message) : message;
    },
  });
};

const diagnostic = (
  spec: Pick<AnySpec, "input" | "inputNames">,
  input: RejectedInput
) => {
  try {
    const known = places()?.input(spec, input.value);
    const words = privateWords(known?.names ?? new Set<string>(), input);
    const { issues } = formatted(words)(withoutInput(input.issue.issue));
    return issues
      .map(({ message, path }) => {
        const place = known?.at(path) ?? "";
        const expectation = words === undefined ? NEUTRAL : message;
        return place === "" ? expectation : `${expectation}\n  at ${place}`;
      })
      .join("\n");
  } catch {
    return NEUTRAL;
  }
};

/** Why a stored value does not fit, said as of a call's input. */
export const unfit = <A>(schema: WireSchema<A>, stored: RejectedInput) =>
  diagnostic({ input: schema }, stored);

export const invalidInput = <I>(
  spec: FunctionSpec<I, unknown, unknown>,
  issue: Schema.SchemaError,
  value: I
) => `invalid input for ${spec.id}: ${diagnostic(spec, { issue, value })}`;
