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
 * A function's registered metadata without the field a runtime that fails iii-effect's key
 * self-test adds to every function (`keys_guarded`), so a test asserts the rest on any runtime.
 */
export const withoutKeyGuard = (metadata: unknown): unknown => {
  if (!isRecord(metadata) || !("keys_guarded" in metadata)) {
    return metadata;
  }
  const { keys_guarded: _guarded, ...rest } = metadata;
  return Object.keys(rest).length === 0 ? undefined : rest;
};
