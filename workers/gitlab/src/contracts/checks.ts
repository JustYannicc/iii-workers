// What a merge request's checks say, in one word a call carries and the person reads.
import { Schema } from "effect";

import type { Phrase } from "../words.ts";

export const Checks = Schema.String.check(
  Schema.isPattern(
    /^(?:passed|running|none|unclear|failed|[1-9]\d{0,3} failed)$/u
  )
);
export const CHECKS =
  "passed; running, also before it begins; failed, with how many where GitLab says, such as 2 failed; none when no pipeline ran for its head, though one may have for a commit before; unclear when it was cancelled, skipped, waits for a person, or GitLab does not say.";

const PASSED: Phrase = {
  brief: "CHECKS PASSED",
  full: "checks passed",
};
const RUNNING: Phrase = {
  brief: "CHECKS RUNNING",
  full: "checks running",
};
const FAILED: Phrase = {
  brief: "CHECKS FAILED",
  full: "checks failed",
};
/** A commit before this one may have had some. */
const NONE: Phrase = {
  brief: "NO CHECKS",
  full: "no checks for this commit",
  small: "no checks",
  spare: "no checks for it",
};
const UNCLEAR: Phrase = {
  brief: "CHECKS UNCLEAR",
  full: "checks unclear",
};
const SAID = new Map([
  ["failed", FAILED],
  ["none", NONE],
  ["passed", PASSED],
  ["running", RUNNING],
]);

/**
 * The same in the line's words: `checks passed`, `2 checks failed`, `no checks`. Of a merge set for later
 * they are how it stands `so far`, which `after CI` says where a line is short.
 */
export const checksSaid = (checks: string, isLater = false): Phrase => {
  const count = /^(?<count>\d+) failed$/u.exec(checks)?.groups?.count;
  const what = count === "1" ? "check" : "checks";
  const said: Phrase =
    count === undefined
      ? (SAID.get(checks) ?? UNCLEAR)
      : {
          brief: `${count} ${what.toUpperCase()} FAILED`,
          full: `${count} ${what} failed`,
        };
  const { brief, full, spare = full, small = spare } = said;
  return isLater
    ? { brief, full: `${full} so far`, small, spare: `${spare} so far` }
    : said;
};
