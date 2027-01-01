// approval-gate's canonical JSON (`receipts::canonical_json`), byte for byte: what the gate digests
// a held call's arguments by and signs a receipt's answer over. A difference here makes a digest or
// a signature fail, so it refuses, never approves.
import { createHash } from "node:crypto";

import { Predicate } from "effect";
import type * as Schema from "effect/Schema";

/** The key the engine adds to every object payload it delivers; the gate leaves it out. */
const ENGINE_CALLER_KEY = "_caller_worker_id";
const EXACT_INTEGER_LIMIT = 2 ** 53;
/** serde_json reads integer digits from -2^63 to 2^64 - 1 as an integer and writes them back as such. */
const SMALLEST_INTEGER = -(2n ** 63n);
const LARGEST_INTEGER = 2n ** 64n - 1n;
const PLAIN_INTEGER = /^-?\d+$/u;
/** serde_json (ryu) writes a number with more integer digits than this in exponent form. */
const PLAIN_DIGITS = 16;
/** ...and one whose first digit sits further right of the point than this in exponent form. */
const SMALL_EXPONENT = -5;

const byBytes = (a: string, b: string) =>
  Buffer.compare(Buffer.from(a, "utf-8"), Buffer.from(b, "utf-8"));

const exponent = (power: number) => (power < 0 ? `e-${-power}` : `e+${power}`);

/**
 * A float as serde_json writes it (ryu's layout): the shortest digits that read back as the same
 * number, which `toExponential()` gives, laid out as ryu lays them out, not as JavaScript does
 * (`0.000001`, `1e21`).
 */
const float = (value: number): string => {
  const [mantissa = "", power = "0"] = Math.abs(value)
    .toExponential()
    .split("e");
  const digits = mantissa.replace(".", "").replace(/0+$/u, "") || "0";
  const n = digits.length;
  // The power of ten just past the last digit, counted from the point.
  const kk = Number(power) + 1;
  const k = kk - n;
  const sign = value < 0 ? "-" : "";
  if (k >= 0 && kk <= PLAIN_DIGITS) {
    return `${sign}${digits}${"0".repeat(k)}.0`;
  }
  if (kk > 0 && kk <= PLAIN_DIGITS) {
    return `${sign}${digits.slice(0, kk)}.${digits.slice(kk)}`;
  }
  if (kk > SMALL_EXPONENT && kk <= 0) {
    return `${sign}0.${"0".repeat(-kk)}${digits}`;
  }
  if (n === 1) {
    return `${sign}${digits}${exponent(kk - 1)}`;
  }
  return `${sign}${digits[0]}.${digits.slice(1)}${exponent(kk - 1)}`;
};

const number = (value: number): string => {
  // JSON holds no NaN or infinity; serde_json writes them as null.
  if (!Number.isFinite(value)) {
    return "null";
  }
  // The gate writes an integral float within ±2^53 as an integer, so `2.0` and `2` agree.
  if (Number.isInteger(value) && Math.abs(value) <= EXACT_INTEGER_LIMIT) {
    return String(value === 0 ? 0 : value);
  }
  // A larger integral value is sent as the plain digits `String` gives (`JSON.stringify` writes the
  // same), which the gate reads as an i64 or u64 and writes back unchanged while they fit one.
  const digits = String(value);
  if (PLAIN_INTEGER.test(digits)) {
    const integer = BigInt(digits);
    if (integer >= SMALLEST_INTEGER && integer <= LARGEST_INTEGER) {
      return digits;
    }
  }
  return float(value);
};

/**
 * The gate's canonical JSON: keys sorted by UTF-8 bytes, no whitespace, strings escaped as
 * serde_json escapes them (`JSON.stringify` escapes the same characters the same way), an integral
 * number within ±2^53 as an integer, a larger one as the digits it is sent as while they fit a 64-bit
 * integer, and every other number in serde_json's layout.
 *
 * The gate digests the arguments as the worker sent them, which is this value serialized, so the two
 * agree. A string holding a lone surrogate cannot reach the gate (serde_json refuses it), and its
 * digest fails, which refuses the call.
 */
export const canonicalJson = (value: Schema.Json): string => {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (Predicate.isNumber(value)) {
    return number(value);
  }
  if (Predicate.isString(value) || Predicate.isBoolean(value)) {
    return JSON.stringify(value);
  }
  const entries = Object.entries(value).toSorted(([a], [b]) => byBytes(a, b));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
};

const isJsonObject = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

/** A call's arguments without the key the engine adds at the top of them. */
export const withoutEnginesOwn = (args: Schema.Json): Schema.Json =>
  isJsonObject(args)
    ? Object.fromEntries(
        Object.entries(args).filter(([key]) => key !== ENGINE_CALLER_KEY)
      )
    : args;

/** `sha256:` and the hex digest of the arguments' canonical JSON, without the engine's caller key. */
export const argumentsDigest = (args: Schema.Json): string =>
  `sha256:${createHash("sha256")
    .update(canonicalJson(withoutEnginesOwn(args)))
    .digest("hex")}`;
