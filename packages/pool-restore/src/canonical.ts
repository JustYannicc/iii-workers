import { Predicate, Schema } from "effect";

const invalid = (): never => {
  throw new Error("Invalid restore data");
};

// The signed format has one spelling per value. Arrays preserve their order.
// PostgreSQL bigints and timestamps outside the safe integer range use strings.
const encode = (value: Schema.Json, depth: number): string => {
  if (depth > 48) {
    return invalid();
  }
  if (value === null || Predicate.isBoolean(value)) {
    return JSON.stringify(value);
  }
  if (Predicate.isString(value)) {
    return value.isWellFormed() ? JSON.stringify(value) : invalid();
  }
  if (Predicate.isNumber(value)) {
    return Number.isSafeInteger(value) && !Object.is(value, -0)
      ? String(value)
      : invalid();
  }
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) {
      return invalid();
    }
    return `[${value.map((item: Schema.Json) => encode(item, depth + 1)).join(",")}]`;
  }
  if (
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  ) {
    return invalid();
  }
  const entries = Object.entries(value).toSorted(([a], [b]) =>
    a < b ? -1 : Number(a > b)
  );
  return `{${entries.map(([key, item]) => `${encode(key, depth + 1)}:${encode(item, depth + 1)}`).join(",")}}`;
};

export const canonical = (value: Schema.Json) => {
  if (!Schema.is(Schema.Json)(value)) {
    return invalid();
  }
  return encode(value, 0);
};
