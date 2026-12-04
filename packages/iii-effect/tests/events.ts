// Reading wide events in tests, whose fields are `unknown`.
import { isRecord } from "../src/event-safe.ts";

/** The value at a dotted path (`iii.caller.function`), or `undefined`. */
export const at = (value: unknown, dotted: string): unknown => {
  let current = value;
  for (const key of dotted.split(".")) {
    current = isRecord(current) ? current[key] : undefined;
  }
  return current;
};
