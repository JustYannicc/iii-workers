// A sentence of the page that names an account, in both of its readings: as it stands on a console of
// the person's own, and as it stands on a stream or a shared screen, where it names no email and no
// phone number. The page keeps both, so that what it said before changes with the console's mode.

import { isString } from "effect/Predicate";

export type BothWays =
  | string
  | { readonly live: string; readonly open: string };

/** The reading for the mode the console is in. */
export const readAs = (text: BothWays, live: boolean): string => {
  if (isString(text)) {
    return text;
  }
  return live ? text.live : text.open;
};

/** Both readings of a sentence; one alone where they are the same. */
export const bothWays = (words: (live: boolean) => string): BothWays => {
  const open = words(false);
  const live = words(true);
  return open === live ? open : { live, open };
};

/** Both readings of a sentence about something that has two itself, such as an account. */
export const saying = (
  about: BothWays,
  words: (about: string) => string
): BothWays => bothWays((live) => words(readAs(about, live)));

/** Every sentence kept by a key, for the mode the console is in. */
export const readAll = (
  kept: Readonly<Record<string, BothWays>>,
  live: boolean
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(kept).map(([key, text]) => [key, readAs(text, live)])
  );
