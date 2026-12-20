// What a batch has done so far, written as it goes by the fibers rendering it and read by
// whoever ends it: the voices tried, the calls sent and what they came to, and the files in
// storage. A batch ended from outside (its time limit, a stopping worker) still says what it
// billed and leaves no files behind from it.
import type { Types } from "effect";

import type { Attempt, ClipFailure, ClipResult } from "./contracts.ts";
import type { Entry } from "./voices.ts";

/** A clip as the batch keeps it, before anyone is told whether it was told before. */
export type Kept = Omit<ClipResult, "cached">;

export interface ClipOutcome {
  readonly id: string;
  /** The router answered: the provider billed this call, whatever came after. */
  readonly spoke: boolean;
  readonly provider?: string;
  readonly charactersBilled?: number;
  readonly kept?: Kept;
  readonly failure?: ClipFailure;
}

/** What a batch has done so far, owned by its caller, written as it goes. */
export interface Tally {
  /** Every voice tried to its end. */
  readonly attempts: Attempt[];
  /** The voice being tried: what its clips came to so far, and how many calls it sent. */
  current:
    | { readonly entry: Entry; readonly outcomes: ClipOutcome[]; sent: number }
    | undefined;
  /** Every file this render put into storage and has not deleted. */
  readonly stored: Set<string>;
  /** Files whose put timed out: they may land after they were deleted, so they are deleted again later. */
  readonly unsure: Set<string>;
  /** Clips of the voice being tried that were rendered and kept. */
  done: number;
}

export const newTally = (): Tally => ({
  attempts: [],
  current: undefined,
  done: 0,
  stored: new Set(),
  unsure: new Set(),
});

/**
 * One voice's attempt: the clips it rendered (each billed) and those that failed. `unanswered`
 * calls were sent and cut short before they answered: billed for all anyone knows, by an
 * unknown amount.
 */
export const attemptOf = (
  entry: Entry,
  outcomes: readonly ClipOutcome[],
  unanswered = 0
): Attempt => {
  const spoke = outcomes.filter((outcome) => outcome.spoke);
  const attempt: Types.Mutable<Attempt> = {
    failed: outcomes.flatMap((outcome) =>
      outcome.failure === undefined ? [] : [outcome.failure]
    ),
    // The model named, else the one the provider said it used for a voice named without one.
    model:
      entry.model === ""
        ? (outcomes.find((outcome) => outcome.kept !== undefined)?.kept
            ?.model ?? "")
        : entry.model,
    rendered: spoke.length + unanswered,
  };
  const provider = spoke.find(
    (outcome) => outcome.provider !== undefined
  )?.provider;
  if (provider !== undefined) {
    attempt.provider = provider;
  }
  // A sum only when every billed call said what it billed: otherwise it is unknown.
  if (unanswered > 0) {
    return attempt;
  }
  let billed = 0;
  for (const outcome of spoke) {
    if (outcome.charactersBilled === undefined) {
      return attempt;
    }
    billed += outcome.charactersBilled;
  }
  if (spoke.length > 0) {
    attempt.characters_billed = billed;
  }
  return attempt;
};

/** Every attempt the tally holds, the voice still being tried included. */
export const attemptsOf = (tally: Tally): readonly Attempt[] =>
  tally.current === undefined
    ? tally.attempts
    : [
        ...tally.attempts,
        attemptOf(
          tally.current.entry,
          tally.current.outcomes,
          tally.current.sent - tally.current.outcomes.length
        ),
      ];
