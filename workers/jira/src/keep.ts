// Before a text somebody may have written is replaced, by plain words or by a document: what no line
// can show the person stays exactly as it is, and formatting goes only when the call says so, in the
// words of names.dropped.
import { keptSaid, partedIn } from "atlassian";
import { Effect, Equal } from "effect";
import type { Schema } from "effect";

import {
  Formatting,
  PartsNotKept,
  WouldLoseFormatting,
} from "./contracts/shared.ts";
import { lossOf } from "./formatting.ts";

/** Which text a call replaces, as names.dropped and the failures call it. */
export type Which = WouldLoseFormatting["what"];
/** What stands there, as Jira answers it: a string is one from before documents. */
type Written = Schema.Json | undefined;

/** Each kind as names.dropped has it, `description: tables`, in the order they are always listed. */
const saidOf = (what: Which, kinds: ReadonlySet<Formatting>) =>
  Formatting.literals
    .filter((kind) => kinds.has(kind))
    .map((kind) => `${what}: ${kind}`);

/** What `next` takes from what stands there, the parts that have to stay left aside. */
const lossIn = (there: Written, next: Schema.Json) =>
  lossOf(partedIn(there ?? null).rest, partedIn(next).rest);

/** All the formatting that would go, the look included. */
export const goneWith = (what: Which, there: Written, next: Schema.Json) =>
  saidOf(what, lossIn(there, next).all);

/**
 * Pass only when `next` has what no line can show as it stands there, the same parts with the same
 * attributes in the same order, and when `dropped`, what the call says goes, has all formatting that
 * would go and that `next` does not say itself. Answers all that goes, for the call's answer.
 */
export const keepsWhatIsThere = Effect.fnUntraced(function* keeps(
  what: Which,
  there: Written,
  next: Schema.Json,
  dropped: readonly string[]
) {
  const stands = partedIn(there ?? null).kept;
  const given = partedIn(next).kept;
  if (!Equal.equals(stands, given)) {
    return yield* new PartsNotKept({
      given: keptSaid(given),
      there: keptSaid(stands),
      what,
    });
  }
  const { all, means } = lossIn(there, next);
  const lost = saidOf(what, means).filter((said) => !dropped.includes(said));
  if (lost.length > 0) {
    return yield* new WouldLoseFormatting({ lost, what });
  }
  return all.size === 0 ? {} : { lost: saidOf(what, all) };
});
