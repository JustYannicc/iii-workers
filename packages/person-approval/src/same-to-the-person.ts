// For a worker's tests, through `person-approval/testing`: whether two names that differ only in what nobody
// sees read the same in a line.
import { Effect } from "effect";
import type { Implementation } from "iii-effect";

import { SHOWN } from "./line-words.ts";

/** What a describe function answers for a call: the line its person reads. */
export const lineSaid = <I, E>(
  describe: Pick<
    Implementation<{ readonly arguments: I }, { summary: string }, E, never>,
    "handler"
  >,
  given: I
): string => Effect.runSync(describe.handler({ arguments: given })).summary;

/** Two emoji and a heart, which stay as they are without what joins or colours them. */
const PLAIN_NAME = "Road \u{1F469}\u{1F4BB} \u2764 trip";
/** The same with something in it that nobody sees, by what that is. */
const UNSEEN_NAMES = {
  "U+200D": "Road \u{1F469}\u200D\u{1F4BB} \u2764 trip",
  "U+202E": "Road \u{1F469}\u{1F4BB} \u2764 \u202Etrip",
  "U+2800": "Road \u{1F469}\u{1F4BB} \u2764 tr\u2800ip",
  "U+3164": "Road \u{1F469}\u{1F4BB} \u2764 tr\u3164ip",
  "U+FE0F": "Road \u{1F469}\u{1F4BB} \u2764\uFE0F trip",
} as const;

/**
 * For a worker's tests: which characters nobody sees leave two names reading the same in the line that
 * `lineOf` says for one, or push it past what is shown. A test asserts there are none.
 */
export const sameToThePerson = async (
  lineOf: (name: string) => string | Promise<string>
): Promise<readonly string[]> => {
  const plain = await Promise.resolve(lineOf(PLAIN_NAME));
  const lines = await Promise.all(
    Object.entries(UNSEEN_NAMES).map(
      async ([unseen, name]) =>
        [unseen, await Promise.resolve(lineOf(name))] as const
    )
  );
  return lines.flatMap(([unseen, said]) =>
    said !== plain &&
    said.includes(`\\u${unseen.replace("U+", "").toLowerCase()}`) &&
    said.length <= SHOWN
      ? []
      : [unseen]
  );
};
