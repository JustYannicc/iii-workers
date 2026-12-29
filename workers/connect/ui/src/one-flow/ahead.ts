// What a worker asked the person for before a request needs it, as an account's row and its dialog
// take it: each is for one person, or for nobody in particular, and is found again by both.
import { aheadLine, askedAloud, whomAloud } from "../ahead-words.ts";
import type { AheadRow } from "../ahead-words.ts";
import { openly } from "../called.ts";
import type { Called } from "../called.ts";
import { askedAhead } from "../suites.ts";
import type { AccountRow, InputRow } from "../suites.ts";

/**
 * Which one a dialog was opened for. Asked for somebody else since, it is another one: what is typed
 * for one person never goes on to the next.
 */
export interface AheadAt {
  readonly input: string;
  readonly service: string;
  /** The id of whom it is for. */
  readonly whom: string | undefined;
  /** For one that is given and to be replaced: until when. Another in its place has a later time. */
  readonly until?: string;
}

export type InputAhead = InputRow & { readonly ahead: AheadRow };

const isAhead = (input: InputRow): input is InputAhead =>
  input.ahead !== undefined;

/** Whether one was given for somebody, or for its hour. */
export const isGivenAhead = (input: InputRow): input is InputAhead =>
  input.ahead?.given === true;

/** One an account asks for, on its row. */
export interface AskedFor {
  readonly at: AheadAt;
  /** What is asked for, on its button: live with no email in it. */
  readonly aloud: string;
  /** The sentence, live drawn covered. */
  readonly said: string;
  /** Whose the email under its cover is, for a screen reader. */
  readonly whose: Called;
}

export const aheadAt = ({ ahead, name, service }: InputAhead): AheadAt => {
  const at = { input: name, service, whom: ahead.for?.id };
  return ahead.given === true ? { ...at, until: ahead.until } : at;
};

/** The name a screen reader hears for the cover of whom it is for. */
export const whoseOf = ({ for: whom }: AheadRow): Called =>
  openly(
    (whom === undefined ? undefined : whomAloud(whom.name)) ??
      "whoever it is for"
  );

export const askedAheadOf = (
  { inputs }: AccountRow,
  live: boolean
): readonly AskedFor[] =>
  inputs
    .filter(isAhead)
    .filter(askedAhead)
    .map((input) => ({
      aloud: askedAloud(input, input.ahead, live),
      at: aheadAt(input),
      said: aheadLine(input, input.ahead, live),
      whose: whoseOf(input.ahead),
    }));

/** The very one a dialog was opened for, while it is still asked for, or still there to replace. */
export const findAhead = (
  { inputs, saved = [] }: AccountRow,
  at: AheadAt
): InputAhead | undefined =>
  [...inputs, ...saved].filter(isAhead).find((input) => {
    const now = aheadAt(input);
    return (
      now.input === at.input &&
      now.service === at.service &&
      now.whom === at.whom &&
      now.until === at.until
    );
  });
