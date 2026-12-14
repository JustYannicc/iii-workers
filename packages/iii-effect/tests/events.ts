import { keysGuarded } from "../src/backslash-keys.ts";
// Reading wide events in tests, whose fields are `unknown`.
import { isRecord } from "../src/is-record.ts";

/** The value at a dotted path (`iii.caller.function`), or `undefined`. */
export const at = (value: unknown, dotted: string): unknown => {
  let current = value;
  for (const key of dotted.split(".")) {
    current = isRecord(current) ? current[key] : undefined;
  }
  return current;
};

/**
 * A function's expected metadata as `serve` registers it: with `keys_guarded: true` added on a
 * runtime that fails iii-effect's key self-test.
 */
export const guarded = <M extends object>(metadata: M) =>
  keysGuarded() ? { ...metadata, keys_guarded: true } : metadata;
