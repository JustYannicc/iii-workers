import type { InputRow } from "./suites.ts";

/** What a worker asked for ahead: whom it is for, whether it is given, and until when. */
export type AheadRow = NonNullable<InputRow["ahead"]>;

const HALF = /[\uD800-\uDBFF]$/u;

/** As much of a name as one line of the page takes. */
const MOST = 80;

/**
 * Whom it is for, as the service has them: "Bo Lee (bo@example.com)". Two people can have one name,
 * so where it is too long the name is cut and the address never is.
 */
export const whomShown = (name: string): string => {
  if (name.length <= MOST) {
    return name;
  }
  const at = name.lastIndexOf(" (");
  const address = at === -1 ? "" : name.slice(at);
  const room = Math.max(MOST - address.length - 1, 1);
  // Never half of a character that takes two places.
  const cut = name
    .slice(0, at === -1 ? room : Math.min(at, room))
    .replace(HALF, "");
  return `${cut.trimEnd()}…${address}`;
};

const forWhom = ({ for: whom }: AheadRow): string =>
  whom === undefined ? "" : ` for ${whomShown(whom.name)}`;

/** The line under an account that works, while something is asked for ahead. */
export const aheadLine = (input: InputRow, ahead: AheadRow): string => {
  const needs = input.called?.needed ?? `“${input.label}”`;
  if (ahead.refused !== true) {
    return `iii needs ${needs}${forWhom(ahead)}.`;
  }
  const last =
    input.called === undefined
      ? "what you gave last"
      : `the last ${input.called.last}`;
  return `${input.serviceName} refused ${last}${forWhom(ahead)}. iii needs another.`;
};

/** What stands beside the field, so that nobody wonders later where it went. */
export const howLong = (input: InputRow): string | undefined => {
  if (!input.once) {
    return undefined;
  }
  return input.ahead?.for === undefined
    ? "It's used once, then forgotten."
    : "It's used once, then forgotten. If nothing uses it within an hour, it's forgotten too.";
};

const timeOf = (until: string): string =>
  new Date(until).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });

/** One that is given, in the list of what is saved: "New password for Bo Lee (…), saved until 15:40". */
export const savedAhead = (input: InputRow, ahead: AheadRow): string =>
  `${input.label}${forWhom(ahead)}, saved until ${timeOf(ahead.until)}`;
