// Where the links of an event lead. Guests get its description as HTML, where the words of a link can name
// another place, and its place may be a link too. The line names every link whose words or address say
// something else by name, whatever else has to go, and counts the others where they have no room.
import { apart, isHidden, isOdd, linksPiece } from "google-suite/led-said";
import { ledToByHtml, ledToByText, ledToByWords } from "google-suite/led-to";
import type { Led } from "google-suite/led-to";
import { APP, UNREADABLE } from "google-suite/link-places";
import {
  address,
  bare,
  count,
  exact,
  line,
  mayGo,
  nothing,
  own,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { together } from "./event-parts.ts";

/** Most places named where nothing is wrong with them. */
const MOST = 3;

const placeSaid = (place: string): Said => {
  if (place === UNREADABLE) {
    return own(UNREADABLE);
  }
  if (place.startsWith(APP)) {
    return line`${own(APP)}${exact(place.slice(APP.length))}`;
  }
  // A phone number is no address, so nothing about it is odd.
  return isOdd(place) ? address(place) : bare(place);
};

/** What an event is given: its place, its description as HTML, and files by their address. */
export interface Texts {
  readonly attachments?:
    | readonly { readonly file_url: string; readonly title?: string }[]
    | undefined;
  readonly description?: string | undefined;
  readonly location?: string | undefined;
}
/** The links in what a call gives an event. A file's title is the words of its link. */
export const linksOf = ({
  attachments = [],
  description = "",
  location = "",
}: Texts): readonly Led[] => [
  ...ledToByHtml(description),
  ...ledToByText(location),
  // The line says a file itself, so only one that its title hides counts here.
  ...attachments
    .flatMap(({ file_url, title = "" }) => ledToByWords(file_url, title))
    .filter(isHidden),
];

/** What the line says of links: the places always named, as many of the others as fit, how many more. */
const saidOf = (led: readonly Led[]) => {
  const { named, others } = apart(led);
  const upTo = (most: number) =>
    linksPiece(
      {
        more: Math.max(others.length - most, 0),
        named,
        some: others.slice(0, most),
      },
      placeSaid,
      { isTight: true }
    ) ?? nothing;
  if (named.length > 0) {
    return mayGo(1, upTo(Math.max(MOST - named.length, 0)), upTo(0));
  }
  return others.length === 0
    ? undefined
    : mayGo(
        2,
        mayGo(1, upTo(MOST), upTo(1)),
        count(others.length, "LINK", "LINKS")
      );
};

/** A text given as an empty one takes away what was there. */
const isTakenAway = (text: string | undefined) => text === "";

/**
 * What the line says of a place and a description, `said` each, and then of the links. Beside links that are
 * always named their own words go first: the links say that there is more to read. That one of them is taken
 * away never goes.
 */
export const withLinks = (
  said: {
    readonly description: Said | undefined;
    readonly location: Said | undefined;
  },
  given: Texts
): Said | undefined => {
  const led = linksOf(given);
  const links = saidOf(led);
  const all = together([said.location, said.description, links]);
  if (
    all === undefined ||
    !led.some((each) => isHidden(each) || isOdd(each.place))
  ) {
    return all;
  }
  return mayGo(
    1,
    all,
    together([
      isTakenAway(given.location) ? said.location : undefined,
      isTakenAway(given.description) ? said.description : undefined,
      links,
    ])
  );
};
