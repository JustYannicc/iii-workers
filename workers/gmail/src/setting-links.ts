// What the line says of the links of what goes out by itself: a vacation reply, a signature. The person reads
// it once and it reaches everybody after that, so the line names the places. First come those a link does not
// say itself: its words name another host, or something about the address is odd.
import { ADDRESSED } from "person-approval/line";

import { hiddenIn } from "./hidden-parts.ts";
import { apart, isOdd, shownAsSaid } from "./led-to.ts";
import type { Led } from "./led-to.ts";
import { APP, UNREADABLE } from "./links.ts";
import { whole } from "./words.ts";
import type { Room } from "./words.ts";

/** Said of HTML that some mail programs read otherwise than others: a link may stand in there. */
export const partsSaid = (html: string) =>
  hiddenIn(html).length > 0 && "with PARTS ONLY SOME PROGRAMS SHOW";

/** Signs a host or an address is made of; anything with another is put in quotes. */
const BARE = /^[\w.:/@+[\]-]+$/u;

const placeSaid = (place: string, tight: number): string => {
  if (place === UNREADABLE) {
    return place;
  }
  if (place.startsWith(APP)) {
    const opened = place.slice(APP.length);
    return `${APP}${BARE.test(opened) ? opened : whole(opened)}`;
  }
  if (isOdd(place)) {
    const say = ADDRESSED[Math.min(tight, 2)] ?? whole;
    return say(place);
  }
  return BARE.test(place) ? place : whole(place);
};

/** How many places are named where nothing is wrong with them. */
const mostNamed = ({ isAmple, tight }: Pick<Room, "isAmple" | "tight">) => {
  if (isAmple) {
    return 3;
  }
  return [2, 1, 1][tight] ?? 0;
};

/**
 * What a line says of them: every place nobody could tell from its link, or with an odd address, however
 * little room there is, then as many of the others as fit, and how many more there are.
 */
export const linksSaid = (
  led: readonly Led[],
  room: Pick<Room, "isAmple" | "tight">
) => {
  const { named, others } = apart(led);
  const some = others.slice(0, Math.max(mostNamed(room) - named.length, 0));
  const more = others.length - some.length;
  const said = [
    ...named.map(({ place, shownAs }) => {
      const words = placeSaid(place, room.tight);
      return shownAs.length === 0
        ? words
        : `${words} (${shownAsSaid(shownAs, whole, room.tight >= 1)})`;
    }),
    ...some.map((place) => placeSaid(place, room.tight)),
  ];
  if (said.length === 0) {
    return more === 0 ? undefined : `${more} ${more === 1 ? "LINK" : "LINKS"}`;
  }
  return `LINKS TO ${said.join(", ")}${more === 0 ? "" : ` and ${more} more`}`;
};

/** What the person does with one whose links have no room, for `Line.tooLong`. */
export const TOO_LONG =
  "where its links lead has no room in one line: leave some out, or the person changes it in Gmail";
