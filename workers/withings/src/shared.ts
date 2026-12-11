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
export const present = <T extends Record<string, unknown>>(fields: T) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the filter drops exactly the null and missing values the type removes.
  Object.fromEntries(
    Object.entries(fields).filter(
      ([, value]) => value !== null && value !== undefined
    )
  ) as { [K in keyof T]?: Exclude<T[K], null | undefined> };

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
