// What other programs and services print, read as JSON without trusting its shape.
import { Option, Predicate } from "effect";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Predicate.isObject(value);

/** The text as a JSON object; undefined when it is not JSON, or not an object. */
export const parseObject = (
  text: string
): Record<string, unknown> | undefined =>
  Option.getOrUndefined(
    Option.filter(Option.liftThrowable(JSON.parse)(text), isRecord)
  );

/** A field that is absent, empty or only spaces is null. */
export const orNull = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};
