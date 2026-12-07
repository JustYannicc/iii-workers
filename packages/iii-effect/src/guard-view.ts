// What the rules may see of a call: its input as the contract encodes it, and the per-call
// metadata, with every credential replaced by [REDACTED]. A value is replaced when the contract
// holds it as `Redacted`, when its key reads as a credential (the engine's own rule, and the same
// rule applied to the key with its punctuation and case taken away, so `accessToken` and
// `x-api-key` count), when it is a string that starts with an HTTP auth scheme, and wherever the
// engine's rule finds a credential in a URL.
import { redact } from "@iii-dev/helpers/observability";
import { Predicate, Redacted } from "effect";
import type { Schema } from "effect";

type Json = Schema.Json;

const REDACTED = "[REDACTED]";

/** Fragments of a key, without punctuation and in lower case, that name a credential. */
const FRAGMENTS = [
  "password",
  "passwd",
  "secret",
  "credential",
  "authorization",
  "apikey",
  "privatekey",
  "bearer",
  "cookie",
  "signature",
  "accesskey",
  "sessionkey",
  "clientsecret",
];
/** Whole keys, without punctuation and in lower case, that name a credential. */
const WHOLE = new Set(["pwd", "pass", "auth", "jwt", "otp", "sig", "pin"]);

const checked = new Map<string, boolean>();

/** Whether `key` names a credential; remembered, since keys are mostly a contract's fields. */
const sensitiveKey = (key: string): boolean => {
  const known = checked.get(key);
  if (known !== undefined) {
    return known;
  }
  if (checked.size >= 1024) {
    checked.clear();
  }
  const sensitive = judgeKey(key);
  checked.set(key, sensitive);
  return sensitive;
};

const judgeKey = (key: string): boolean => {
  const bare = key.replaceAll(/[^A-Za-z0-9]/gu, "").toLowerCase();
  if (bare.endsWith("token") || WHOLE.has(bare)) {
    return true;
  }
  if (FRAGMENTS.some((fragment) => bare.includes(fragment))) {
    return true;
  }
  // The engine's own rule on the key as written (`refresh_token`, `x-api-key`).
  const probe: unknown = redact({ [key]: "x" });
  return Predicate.isObject(probe) && Reflect.get(probe, key) === REDACTED;
};

/** An HTTP auth scheme with its credential, as a value under any key. */
const AUTH_VALUE = /^\s*(?:bearer|basic|digest|token)\s+\S/iu;

const visibleString = (value: string): Json => {
  if (AUTH_VALUE.test(value)) {
    return REDACTED;
  }
  // The engine's rule for credentials in a URL's query (`?token=…`).
  const cleaned: unknown = redact(value);
  return typeof cleaned === "string" ? cleaned : REDACTED;
};

/**
 * `encoded` (the contract's JSON form of a value) as the rules may see it. `decoded` is the same
 * value before encoding, walked alongside: wherever it holds a `Redacted`, the encoded form holds
 * the secret itself, and the result holds [REDACTED].
 */
export const visible = (encoded: unknown, decoded?: unknown): Json => {
  if (Redacted.isRedacted(decoded)) {
    return REDACTED;
  }
  if (encoded === null || typeof encoded === "boolean") {
    return encoded;
  }
  if (typeof encoded === "number") {
    return Number.isFinite(encoded) ? encoded : String(encoded);
  }
  if (typeof encoded === "string") {
    return visibleString(encoded);
  }
  if (Array.isArray(encoded)) {
    return encoded.map((item, index) =>
      visible(item, Array.isArray(decoded) ? decoded[index] : undefined)
    );
  }
  if (Predicate.isObject(encoded)) {
    return Object.fromEntries(
      Object.entries(encoded).map(([key, item]) => [
        key,
        sensitiveKey(key)
          ? REDACTED
          : visible(
              item,
              Predicate.isObject(decoded)
                ? Reflect.get(decoded, key)
                : undefined
            ),
      ])
    );
  }
  // Nothing else is JSON: a function, a symbol, a bigint. Say what it was, never its value.
  return `[${typeof encoded}]`;
};
