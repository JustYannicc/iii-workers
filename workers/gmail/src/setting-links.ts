// Where the links lead of what goes out by itself: a vacation reply, a signature. The person reads it once
// and it reaches everybody after that, so the line names the places. First come those a link does not say
// itself: its words name another host, or something about the address is odd.
import { ADDRESSED, isOddAddress } from "person-approval/line";

import { hiddenIn } from "./hidden-parts.ts";
import {
  childrenOf,
  documentOf,
  isElementNode,
  isTextNode,
  targetsOf,
} from "./html-text.ts";
import type { HtmlNode } from "./html-text.ts";
import { APP, placesOf, UNREADABLE } from "./links.ts";
import { whole } from "./words.ts";
import type { Room } from "./words.ts";

/** A place a link leads to, and another one that its words name. */
export interface Led {
  readonly place: string;
  readonly shownAs?: string | undefined;
}

/** What stands between two hosts or mail addresses in a text. */
const BETWEEN = /[^\p{L}\p{N}@.%+_\-\u3002\uFF0E\uFF61]+/u;
const AROUND = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
/** A host: names with dots between them, the last one no number. Or an address of four numbers. */
const HOST =
  /^(?:[^@]*[^.\u3002\uFF0E\uFF61@][.\u3002\uFF0E\uFF61]\p{L}[\p{L}\p{N}-]+|\d+\.\d+\.\d+\.\d+)$/u;

/** The host some words name, as a browser sends it; with www. or without it is the same one here. */
const hostOf = (words: string) => {
  const host = words.slice(words.lastIndexOf("@") + 1);
  const address = `https://${host}`;
  return (
    URL.canParse(address) ? new URL(address).hostname : host.toLowerCase()
  ).replace(/^www\./u, "");
};
const isWithin = (one: string, other: string) =>
  one === other || one.endsWith(`.${other}`) || other.endsWith(`.${one}`);

/** Whether some words that name a host or a mail address name this place, or one it belongs to. */
const isNamedBy = (place: string, words: string) =>
  words.includes("@") && place.includes("@")
    ? place.toLowerCase() === words.toLowerCase()
    : isWithin(hostOf(place), hostOf(words));

/** The first host or mail address in the words of a link that is not where it leads. */
const otherIn = (words: string, places: readonly string[]) =>
  words
    .split(BETWEEN)
    .map((each) => each.replaceAll(AROUND, ""))
    .filter((each) => HOST.test(each.slice(each.lastIndexOf("@") + 1)))
    .find((each) => !places.some((place) => isNamedBy(place, each)));

const LINK = /(?:https?:\/\/|(?<![\p{L}\p{N}])www\.)[^\s<>"|]+/giu;
/** Signs that end a sentence, or an emphasis, and no link. */
const AFTER_A_LINK = /[.,;:!?'*_)\]}]+$/u;
/** The links in a text that a mail program makes itself: each says where it leads. */
export const ledToByText = (text: string): readonly Led[] =>
  Array.from(text.matchAll(LINK), ([link]) => link)
    .flatMap((link) => link.split(/(?=https?:\/\/)/iu))
    .map((link) =>
      link.replace(/^(?=www\.)/iu, "https://").replace(AFTER_A_LINK, "")
    )
    .flatMap(placesOf)
    .map((place) => ({ place }));

/** A link while the HTML is read: where it leads, and the words in it so far. */
interface Link {
  readonly places: readonly string[];
  readonly words: string[];
}

/** What a picture says where it is not shown. */
const insteadOf = (node: HtmlNode) =>
  isElementNode(node)
    ? node.attrs.flatMap(({ name, value }) => (name === "alt" ? [value] : []))
    : [];

/** Said of HTML that some mail programs read otherwise than others: a link may stand in there. */
export const partsSaid = (html: string) =>
  hiddenIn(html).length > 0 && "with PARTS ONLY SOME PROGRAMS SHOW";

/** Where everything in some HTML leads that leads anywhere. */
export const ledToByHtml = (html: string): readonly Led[] => {
  const document = documentOf(html);
  if (document === null) {
    return [{ place: UNREADABLE }];
  }
  const links: Link[] = [];
  const bare: Led[] = [];
  const pending: {
    readonly link?: Link | undefined;
    readonly node: HtmlNode;
  }[] = [{ node: document }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node } = next;
    let { link } = next;
    const places = isElementNode(node) ? targetsOf(node).flatMap(placesOf) : [];
    if (places.length > 0) {
      link = { places, words: [] };
      links.push(link);
    }
    link?.words.push(...insteadOf(node));
    if (isTextNode(node)) {
      link?.words.push(node.value);
      bare.push(...(link === undefined ? ledToByText(node.value) : []));
    }
    // One by one: an HTML can hold more of them than a call takes arguments.
    for (const child of childrenOf(node).toReversed()) {
      pending.push({ link, node: child });
    }
  }
  return [
    ...links.flatMap(({ places, words }) => {
      const shownAs = otherIn(words.join(""), places);
      return places.map((place) => ({ place, shownAs }));
    }),
    ...bare,
  ];
};

const isLoud = ({ place, shownAs }: Led) =>
  shownAs !== undefined ||
  place === UNREADABLE ||
  place.startsWith(APP) ||
  isOddAddress(place);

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
  if (isOddAddress(place)) {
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
 * What a line says of them: every one that does not say itself where it leads, however little room there is,
 * then as many of the others as fit, and how many more there are.
 */
export const linksSaid = (
  led: readonly Led[],
  room: Pick<Room, "isAmple" | "tight">
) => {
  const each = [
    ...new Map(
      led.map((one) => [`${one.place} ${one.shownAs ?? ""}`, one])
    ).values(),
  ];
  const others = each.filter(({ shownAs }) => shownAs !== undefined);
  const known = new Set(others.map(({ place }) => place));
  const rest = each.filter(({ place }) => !known.has(place));
  const loud = [...others, ...rest.filter(isLoud)];
  const quiet = rest.filter((one) => !isLoud(one));
  const named = [
    ...loud,
    ...quiet.slice(0, Math.max(mostNamed(room) - loud.length, 0)),
  ];
  const more = loud.length + quiet.length - named.length;
  if (named.length === 0) {
    return more === 0 ? undefined : `${more} ${more === 1 ? "LINK" : "LINKS"}`;
  }
  const said = named.map(
    ({ place, shownAs }) =>
      `${placeSaid(place, room.tight)}${shownAs === undefined ? "" : ` (SHOWN AS ${whole(shownAs)})`}`
  );
  return `LINKS TO ${said.join(", ")}${more === 0 ? "" : ` and ${more} more`}`;
};

/** What the person does with one whose links have no room, for `Line.tooLong`. */
export const TOO_LONG =
  "where its links lead has no room in one line: leave some out, or the person changes it in Gmail";
