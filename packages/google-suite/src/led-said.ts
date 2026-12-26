// Which links of a text a line says first, by the places they lead to, and how it says what is shown instead.
import {
  count,
  exact,
  isOddAddress,
  joined,
  line,
  mayGo,
  nothing,
  own,
  shorter,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { isPhone } from "./led-to.ts";
import type { Led } from "./led-to.ts";
import { APP, UNREADABLE } from "./link-places.ts";

/** A place the person has to read by name, and what words of links to it name instead. */
export interface Named {
  readonly place: string;
  readonly shownAs: readonly string[];
}

/** Each place once, with everything the words of its links name instead. */
export const byPlace = (
  led: readonly Pick<Led, "place" | "shownAs">[]
): readonly Named[] => {
  const places = new Map<string, Set<string>>();
  for (const { place, shownAs } of led) {
    const names = places.get(place) ?? new Set();
    places.set(place, names);
    if (shownAs !== undefined) {
      names.add(shownAs);
    }
  }
  return [...places].map(([place, names]) => ({ place, shownAs: [...names] }));
};

/** Whether nobody could tell from a link where it leads. */
export const isHidden = ({ isUnseen, shownAs }: Led) =>
  isUnseen === true || shownAs !== undefined;

/** Whether something about the address of a place is odd. That of a phone or of an empty mail is none. */
export const isOdd = (place: string) =>
  place === UNREADABLE ||
  place.startsWith(APP) ||
  (!/^(?:mailto|tel):/u.test(place) && isOddAddress(place));

/**
 * The places a person has to read by name, those no link says itself first, and the others, hosts before
 * phone numbers.
 */
export const apart = (led: readonly Led[]) => {
  const hidden = byPlace(led.filter(isHidden));
  const known = new Set(hidden.map(({ place }) => place));
  const rest = byPlace(led.filter(({ place }) => !known.has(place)));
  const others = rest
    .map(({ place }) => place)
    .filter((place) => !isOdd(place))
    .toSorted((one, other) => Number(isPhone(one)) - Number(isPhone(other)));
  return {
    named: [...hidden, ...rest.filter(({ place }) => isOdd(place))],
    others,
  };
};

/** The places whose links show other names, which can share that, and the rest of those always named. */
const sharing = (named: readonly Named[]) => ({
  alone: named.filter(({ shownAs }) => shownAs.length === 0),
  shown: named.filter(({ shownAs }) => shownAs.length > 0),
});

/** The fewest names a host has whose own hosts are said together: `co.uk` is nobody's. */
const FEWEST_NAMES = 3;
/**
 * The host above one that says in three names whose it is; undefined for a shorter one, a mail address, or an
 * address of numbers, which has none above it.
 */
const above = (place: string) => {
  const parts = place.split(".");
  return parts.length <= FEWEST_NAMES || /[@:/]|\.\d+$/u.test(place)
    ? undefined
    : parts.slice(-FEWEST_NAMES).join(".");
};
/** Several hosts below one other, as a forwarding service has them, or a place alone. */
interface Gathered {
  readonly hosts: number;
  readonly place: string;
}
const gathered = (places: readonly string[]): readonly Gathered[] => {
  const below = Map.groupBy(places, above);
  return [
    ...new Map(
      places.map((place): readonly [string, Gathered] => {
        const parent = above(place);
        const hosts =
          parent === undefined ? 1 : (below.get(parent)?.length ?? 1);
        return parent !== undefined && hosts > 1
          ? [parent, { hosts, place: parent }]
          : [place, { hosts: 1, place }];
      })
    ).values(),
  ];
};

/** Most names of other places that are said one by one. */
const FEW = 3;
/** A name longer than this may be said as one alone where room is short. */
const LONG = 30;
/** What the line says of the names of other places: each, in the worker's own quotes, or how many. */
const shownAsSaid = (
  names: readonly string[],
  quoted: (name: string) => string,
  isShort: boolean
) => {
  const all = names.map(quoted).join(", ");
  const isLong = names.length > 1 || names.some((name) => name.length > LONG);
  if (names.length <= FEW && !(isShort && isLong)) {
    return `SHOWN AS ${all}`;
  }
  return names.length === 1
    ? "SHOWN AS ANOTHER"
    : `SHOWN AS ${names.length} OTHER ADDRESSES`;
};

/** How many links there are beside those that are named; undefined for none. */
const moreLinks = (more: number) =>
  more === 0 ? undefined : `${more} MORE ${more === 1 ? "LINK" : "LINKS"}`;

/** What a line says of links: the places always named, as many of the others, and how many more there are. */
export interface Told {
  readonly named: readonly Named[];
  readonly some: readonly string[];
  readonly more: number;
}
const placesOf = (all: readonly Named[]) => all.map(({ place }) => place);
/** What stands behind the places that are shown as others, where that is said once for all of them. */
const besides = ({ more, named, some }: Told) => ({
  more,
  places: [...placesOf(sharing(named).alone), ...some],
});

/** The fewest words of a line that a worker puts together itself (`Room`). */
const TIGHTEST = 3;
/**
 * Where links lead, in the words of a line that a worker puts together itself; undefined for none. Each of
 * the places always named has what is shown instead, and at the tightest that is said once for all.
 */
export const linksInWords = (
  told: Told,
  {
    andMore = (more) => ` and ${more} more`,
    quoted,
    say,
  }: {
    readonly andMore?: (more: number) => string;
    /** A name in quotes, whole. */
    readonly quoted: (name: string) => string;
    readonly say: (place: string) => string;
  },
  tight: number
): string | undefined => {
  const { more, named, some } = told;
  const leads = (places: readonly string[]) =>
    `LINKS TO ${places.join(", ")}${more > 0 ? andMore(more) : ""}`;
  const { shown } = sharing(named);
  if (tight >= TIGHTEST && shown.length > 1) {
    const hosts = gathered(placesOf(shown)).map((each) =>
      each.hosts > 1
        ? `${each.hosts} HOSTS AT ${say(each.place)}`
        : say(each.place)
    );
    const { places } = besides(told);
    const rest = places.length > 0 ? leads(places.map(say)) : moreLinks(more);
    return [`LINKS SHOWN AS OTHERS TO ${hosts.join(", ")}`, rest]
      .filter((each) => each !== undefined)
      .join(", ");
  }
  const each = named.map(({ place, shownAs }) =>
    shownAs.length === 0
      ? say(place)
      : `${say(place)} (${shownAsSaid(shownAs, quoted, tight >= 1)})`
  );
  return each.length + some.length === 0
    ? undefined
    : leads([...each, ...some.map(say)]);
};

/** How a line gives up words. One with totals lets them go (`mayGo`); any other says them shorter. */
interface Ways {
  /** Whether even a short name goes in the last round. */
  readonly isTight?: boolean;
  readonly isTotals?: boolean;
}
export const waysOf = ({ isTotals = true }: Ways) => ({
  early: (piece: Said, instead: Said) =>
    isTotals ? mayGo(1, piece, instead) : shorter(piece, instead),
  last: (piece: Said, instead: Said) =>
    isTotals ? mayGo(2, piece, instead) : shorter(piece, piece, instead),
});
/** What the words of links to one place name instead, as a piece of a line. */
const shownAsPiece = (names: readonly string[], ways: Ways): Said => {
  const { early, last } = waysOf(ways);
  const all = line`SHOWN AS ${joined(names.map(exact))}`;
  if (names.length === 1) {
    return ways.isTight === true || names.some((name) => name.length > LONG)
      ? last(all, own("SHOWN AS ANOTHER"))
      : all;
  }
  const few = line`SHOWN AS ${count(names.length, "OTHER ADDRESS", "OTHER ADDRESSES")}`;
  return names.length > FEW ? few : early(all, few);
};

/** The same as a piece of a line. */
export const linksPiece = (
  told: Told,
  say: (place: string) => Said,
  {
    andMore = (more) => line` and ${more} more`,
    ...ways
  }: Ways & { readonly andMore?: (more: number) => Said } = {}
): Said | undefined => {
  const { more, named, some } = told;
  const leads = (places: readonly Said[]) =>
    line`LINKS TO ${joined(places)}${more > 0 ? andMore(more) : nothing}`;
  if (named.length + some.length === 0) {
    return;
  }
  const all = leads([
    ...named.map(({ place, shownAs }) =>
      shownAs.length === 0
        ? say(place)
        : line`${say(place)} (${shownAsPiece(shownAs, ways)})`
    ),
    ...some.map(say),
  ]);
  const { shown } = sharing(named);
  if (shown.length < 2) {
    return all;
  }
  const hosts = gathered(placesOf(shown)).map((each) =>
    each.hosts > 1
      ? line`${each.hosts} HOSTS AT ${say(each.place)}`
      : say(each.place)
  );
  const { places } = besides(told);
  const none =
    more === 0 ? nothing : line`, ${count(more, "MORE LINK", "MORE LINKS")}`;
  return waysOf(ways).last(
    all,
    line`LINKS SHOWN AS OTHERS TO ${joined(hosts)}${places.length > 0 ? line`, ${leads(places.map(say))}` : none}`
  );
};
