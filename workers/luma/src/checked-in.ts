// What the check-in page has to say before a check-in is called done. INFERRED: the page is only seen
// signed in, so its words are not known, and anything but the plain ones leaves the outcome unknown.

/** The words a time is written with behind "Checked in": `Jan 20 at 7:02 PM`, `just now`. */
const TIME_WORD =
  /^(?:at|on|today|just|now|[ap]\.?m\.?|\d{1,2}(?:st|nd|rd|th)?|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|january|february|march|april|june|july|august|september|october|november|december)$/iu;
const CLOCK = /^\d{1,2}[:.]\d{2}(?:[ap]\.?m\.?)?$/iu;

/** Whether the words behind "Checked in" are none, or say when and nothing else. */
const saysWhen = (words: readonly string[]) =>
  words.length === 0 ||
  words.join(" ").toLowerCase() === "just now" ||
  (words.some((word) => CLOCK.test(word)) &&
    words.every((word) => CLOCK.test(word) || TIME_WORD.test(word)));

/**
 * Whether the guest's panel says that they are checked in: "Checked in", with a time or without, and
 * nothing else behind the guest's address, or in all of it where the address is not shown. The panel
 * comes as one line, so words such as "Will be checked in when you are online" or "12 of 40 checked in"
 * could stand anywhere in it. Any other text says nothing for sure.
 */
export const isCheckedIn = (text: string, guest: string) => {
  const at =
    guest === "" ? -1 : text.toLowerCase().lastIndexOf(guest.toLowerCase());
  const said = (at === -1 ? text : text.slice(at + guest.length)).trim();
  const behind = /^checked[ -]in(?<rest>.*)$/iu.exec(said)?.groups?.rest;
  return (
    behind !== undefined &&
    /^(?:[ ,.!]|$)/u.test(behind) &&
    saysWhen(
      behind
        .replace(/[.!]+$/u, "")
        .split(/[ ,]+/u)
        .filter((word) => word !== "")
    )
  );
};
