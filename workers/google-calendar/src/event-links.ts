// Where the links of an event lead. Guests get its description as HTML, where the words of a link can name
// another place, and its place may be a link too. The line names every link whose words or address say
// something else by name, whatever else has to go, and counts the others where they have no room.
import { Schema } from "effect";
import {
  apart,
  isHidden,
  isOdd,
  linksPiece,
  waysOf,
} from "google-suite/led-said";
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
/** A link of an event there already, as events::get gives it and a call that needs it hands it on. */
const LinkNow = Schema.Struct({
  place: Schema.String.annotate({
    description:
      "Where it leads, as a browser takes it: a host, whom a mail link writes to, a phone number.",
  }),
  shown_as: Schema.optionalKey(
    Schema.String.annotate({
      description: "Another host or mail address, which its words name.",
    })
  ),
  unseen: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Given when nobody could tell from it that it leads there: it also writes to somebody its words do not say, a name stands before the host, or it is the base of other links.",
    })
  ),
});
export const LinksNow = Schema.Struct({
  description: Schema.Array(LinkNow),
  files: Schema.Array(LinkNow).annotate({
    description: "Its files: a title is the words of its link.",
  }),
  location: Schema.Array(LinkNow),
});
type Links = typeof LinksNow.Type;

/** Every link of a text once, as a call can hand it on. */
const toldOf = (led: readonly Led[]): Links["description"] => [
  ...new Map(
    led.map(({ isUnseen = false, place, shownAs }) => {
      const link = {
        place,
        ...(shownAs !== undefined && { shown_as: shownAs }),
        ...(isUnseen && { unseen: true as const }),
      };
      return [JSON.stringify(link), link];
    })
  ).values(),
];
const ledOf = (links: Links["description"]): readonly Led[] =>
  links.map(({ place, shown_as, unseen = false }) => ({
    isUnseen: unseen,
    place,
    shownAs: shown_as,
  }));

/** Files as the links they are: a title is the words of one. */
const ledToByFiles = (files: NonNullable<Texts["attachments"]>) =>
  files.flatMap(({ file_url, title = "" }) => ledToByWords(file_url, title));

/** The links in what an event says. */
export const linksIn = ({
  attachments = [],
  description = "",
  location = "",
}: Texts): Links => ({
  description: toldOf(ledToByHtml(description)),
  files: toldOf(ledToByFiles(attachments)),
  location: toldOf(ledToByText(location)),
});

/**
 * Where the links lead that guests get: those a call gives, and of what it leaves as it is those there now.
 * The line says a file that a call gives itself, so of those only one that its title hides counts.
 */
export const ledTo = (
  { attachments, description, location }: Texts,
  now?: Links
): readonly Led[] => [
  ...(description === undefined
    ? ledOf(now?.description ?? [])
    : ledToByHtml(description)),
  ...(location === undefined
    ? ledOf(now?.location ?? [])
    : ledToByText(location)),
  ...(attachments === undefined
    ? ledOf(now?.files ?? [])
    : ledToByFiles(attachments).filter(isHidden)),
];

/** What the line says of links: the places always named, as many of the others as fit, how many more. */
const saidOf = (led: readonly Led[], isTotals = true) => {
  const { early, last } = waysOf({ isTotals });
  const { named, others } = apart(led);
  const upTo = (most: number) =>
    linksPiece(
      {
        more: Math.max(others.length - most, 0),
        named,
        some: others.slice(0, most),
      },
      placeSaid,
      { isTight: true, isTotals }
    ) ?? nothing;
  if (named.length > 0) {
    return early(upTo(Math.max(MOST - named.length, 0)), upTo(0));
  }
  return others.length === 0
    ? undefined
    : last(early(upTo(MOST), upTo(1)), count(others.length, "LINK", "LINKS"));
};

/** The same for a line whose every word stands: where there is little room it says less of each. */
export const linksSaid = (led: readonly Led[]) => saidOf(led, false);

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
  given: Texts,
  led: readonly Led[]
): Said | undefined => {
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
