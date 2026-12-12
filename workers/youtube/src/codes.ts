// What a look behind the events says on the schedule's wide event, under youtube.looks.<name>:
// only the codes that happened, each named in the README's table.

/** The codes, each present only when it happened; the README's table says what each means. */
export interface LookCodes {
  problem?: "first_look";
  missing_details?: number;
  skipped?: number;
  not_raised?: number;
  raise_failed?: number;
  record_failed?: string;
  gave_up?: readonly string[];
  due_full?: number;
  more_due?: number;
  beyond_newest?: number;
}

/** The codes a look puts on the wide event: only those that happened. */
export const codesOf = (look: {
  readonly first: boolean;
  readonly missing_details: number;
  readonly skipped: number;
  readonly not_raised: number;
  readonly raise_failed: number;
  readonly record_failed: string | undefined;
  /** The event_ids the look gave up on. */
  readonly gaveUp: readonly string[];
  /** The due list's length, when it held the look or kept anything new back; else 0. */
  readonly due: number;
  /** Known channels whose whole read was new, so older ones may have gone unread. */
  readonly beyond: number;
  /** Left for a later look past raises_per_look: due ones unclaimed, new ones unseen. */
  readonly more: number;
}) => {
  const codes: LookCodes = {};
  // The first look, and the first after a cursor was cleared, records a starting point.
  if (look.first) {
    codes.problem = "first_look";
  }
  const counts = [
    ["missing_details", look.missing_details],
    ["skipped", look.skipped],
    ["not_raised", look.not_raised],
    ["raise_failed", look.raise_failed],
    ["due_full", look.due],
    ["more_due", look.more],
    ["beyond_newest", look.beyond],
  ] as const;
  for (const [code, count] of counts) {
    if (count > 0) {
      codes[code] = count;
    }
  }
  if (look.gaveUp.length > 0) {
    codes.gave_up = look.gaveUp;
  }
  if (look.record_failed !== undefined) {
    codes.record_failed = look.record_failed;
  }
  return codes;
};
