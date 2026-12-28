// Whether two readings are of the same limit window. Pure.

/**
 * Resets that differ by less are one: some services answer with the seconds that are left, and
 * Claude's moves by about a second between two answers. No window is this short.
 */
export const SAME_RESET_MS = 5 * 60_000;

/** The same reset, both in milliseconds since the epoch. */
export const isSameResetTime = (one: number, other: number) =>
  Math.abs(one - other) <= SAME_RESET_MS;

/** The same reset, both read. */
export const isSameReset = (
  one: string | undefined,
  other: string | undefined
) =>
  one !== undefined &&
  other !== undefined &&
  isSameResetTime(Date.parse(one), Date.parse(other));

/** The same reset, or neither reading has one. */
export const isSameWindow = (
  one: string | undefined,
  other: string | undefined
) => one === other || isSameReset(one, other);
