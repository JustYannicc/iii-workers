// What Withings' own reads share: the wide event's note of what was read, and fields as the
// contracts want them (absent rather than null, integers where the contract says so).
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { moreOf } from "./answers.ts";
import { nameOf } from "./api.ts";
import type { Endpoint } from "./api.ts";
import { instantOf } from "./time.ts";

/** Put what was read on the wide event: the endpoint and a count. */
export const noted = (endpoint: Endpoint, count: number) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ read: { count, endpoint: nameOf(endpoint) } });
  });

/** A copy without the fields that are null or missing. */
export const present = <T extends object>(fields: T) => {
  const kept: { [K in keyof T]?: NonNullable<T[K]> } = {};
  for (const key in fields) {
    if (Object.hasOwn(fields, key)) {
      const value = fields[key];
      if (value !== null && value !== undefined) {
        kept[key] = value;
      }
    }
  }
  return kept;
};

export const int = (value: number | null | undefined) =>
  value !== null && value !== undefined && Number.isInteger(value)
    ? value
    : undefined;

export const at = (seconds: number | null | undefined) =>
  seconds === null || seconds === undefined ? undefined : instantOf(seconds);

export const paging = (
  more: boolean | number | null | undefined,
  offset: number | null | undefined
) => ({ more: moreOf(more), ...present({ offset: int(offset) }) });
