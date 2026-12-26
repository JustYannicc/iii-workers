// Where the links in some HTML or text lead, and whether their words name another place than that: a mail,
// a vacation reply, a signature. It is worked out before anybody is asked, so no text takes longer than its
// length: a run of signs before an end is looked for from its own start alone.
import { isOddAddress } from "person-approval/line";

import {
  childrenOf,
  documentOf,
  isAside,
  isElementNode,
  isTextNode,
  targetsOf,
} from "./html-text.ts";
import type { HtmlElement, HtmlNode } from "./html-text.ts";
import { APP, parsed, placesOf, UNREADABLE } from "./links.ts";

/** A place a link leads to. */
export interface Led {
  /** Whether nobody could tell from the link that it leads there too. */
  readonly isUnseen?: boolean;
  readonly place: string;
  /** Another host or mail address, which the words of the link name. */
  readonly shownAs?: string | undefined;
}

/** What stands between two hosts or mail addresses in a text. */
const BETWEEN = /[^\p{L}\p{N}@.%+_\-\u3002\uFF0E\uFF61]+/u;
const BEFORE = /^[^\p{L}\p{N}]+/u;
const AFTER = /(?<![^\p{L}\p{N}])[^\p{L}\p{N}]+$/u;
/** Signs nobody sees, then a blank before a dot that a letter follows: both can stand inside a host. */
const UNSEEN = /\p{Default_Ignorable_Code_Point}/gu;
const BEFORE_A_DOT = /(?<!\s)\s+(?=[.\u3002\uFF0E\uFF61]\p{L})/gu;
/** A host: names with dots between them, the last one no number. Or an address of four numbers. */
const HOST =
  /^(?:[^@]*[^.\u3002\uFF0E\uFF61@][.\u3002\uFF0E\uFF61]\p{L}[\p{L}\p{N}-]+|\d+\.\d+\.\d+\.\d+)$/u;

/**
 * What the name of a file ends with and no host does, by the list of top-level domains
 * (https://data.iana.org/TLD/tlds-alpha-by-domain.txt): `report.pdf` says no place, `report.zip` may.
 */
const FILE =
  /\.(?:css|csv|docx?|eml|epub|exe|gif|heic|html?|ics|jpe?g|jsx?|json|log|od[pst]|pdf|png|pptx?|rtf|svg|tsx?|txt|webp|xlsx?|xml|ya?ml)$/iu;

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

const TEL = "tel:";
export const isPhone = (place: string) => place.startsWith(TEL);

/** The hosts and mail addresses that the words of a link name. */
const namedIn = (words: string) =>
  words
    // Letters and dots of another make read as the plain ones, and a browser takes them for those.
    .normalize("NFKC")
    .replaceAll(UNSEEN, "")
    .replaceAll(BEFORE_A_DOT, "")
    .split(BETWEEN)
    .map((each) => each.replace(BEFORE, "").replace(AFTER, ""))
    .filter((each) => {
      const host = each.slice(each.lastIndexOf("@") + 1);
      return HOST.test(host) && !FILE.test(host);
    });

/** Whether a name stands before the host of a web address, which could pass for the host. */
const hasName = (address: string) => {
  const target = parsed(address.trim());
  return (
    target !== null &&
    /^https?:$/u.test(target.protocol) &&
    `${target.username}${target.password}` !== ""
  );
};

/** A link in a text, which a quotation mark or an ellipsis behind it ends. */
const LINK =
  /(?:https?:\/\/|(?<![\p{L}\p{N}])www\.)[^\s<>"|\u2018-\u201F\u00AB\u00BB\u2026\u2039\u203A]+/giu;
/** Signs that end a sentence, or an emphasis, and no link. */
const AFTER_A_LINK = /(?<![.,;:!?'*_)\]}])[.,;:!?'*_)\]}]+$/u;
/** The links in a text that a mail program makes itself: each says where it leads. */
export const ledToByText = (text: string): readonly Led[] =>
  Array.from(text.matchAll(LINK), ([link]) => link)
    .flatMap((link) => link.split(/(?=https?:\/\/)/iu))
    .map((link) =>
      link.replace(/^(?=www\.)/iu, "https://").replace(AFTER_A_LINK, "")
    )
    .flatMap((link) =>
      placesOf(link).map((place) => ({ isUnseen: hasName(link), place }))
    );

/** A link while the HTML is read: where it leads, and the words in it so far. */
interface Link {
  readonly isUnseen: boolean;
  readonly places: readonly string[];
  readonly words: string[];
}

/** Every place one link leads to, and what its words name that is none of them. */
const ledBy = ({ isUnseen, places, words }: Link): readonly Led[] => {
  // The words of a phone link are a number, which can read as a host of four.
  const named = places.every(isPhone) ? [] : namedIn(words.join(""));
  const shownAs = named.find(
    (each) => !places.some((place) => isNamedBy(place, each))
  );
  return places.map((place) => ({
    // A mail link can write to more people than its words say.
    isUnseen:
      isUnseen ||
      (places.length > 1 && !named.some((each) => isNamedBy(place, each))),
    place,
    shownAs,
  }));
};

/** Tags that part no word: what stands in them reads on. */
const INLINE = new Set(
  "a abbr b bdi bdo big cite code em font i ins kbd mark q s samp small span strike strong sub sup tt u var wbr".split(
    " "
  )
);
const BUTTON = /^(?:button|image|reset|submit)$/iu;

const valueOf = ({ attrs }: HtmlElement, of: string) =>
  attrs.find(({ name }) => name === of)?.value ?? "";
/** What an element says beside its text: a picture where it is not shown, a button. */
const saysBeside = (element: HtmlElement) =>
  element.tagName === "input" && BUTTON.test(valueOf(element, "type"))
    ? `${valueOf(element, "alt")} ${valueOf(element, "value")}`
    : valueOf(element, "alt");

/** The link an element is, or undefined where it leads nowhere. */
const linkOf = (element: HtmlElement): Link | undefined => {
  const targets = targetsOf(element);
  const places = targets.flatMap(placesOf);
  return places.length === 0
    ? undefined
    : {
        // A base decides where other links lead, and shows nothing itself.
        isUnseen: element.tagName === "base" || targets.some(hasName),
        places,
        words: [valueOf(element, "title"), " "],
      };
};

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
    readonly node: HtmlNode | null;
  }[] = [{ node: document }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node } = next;
    let { link } = next;
    if (node === null) {
      link?.words.push(" ");
      continue;
    }
    if (isElementNode(node)) {
      const own = linkOf(node);
      if (own !== undefined) {
        links.push(own);
        link = own;
      }
      if (!INLINE.has(node.tagName)) {
        link?.words.push(" ", saysBeside(node));
        // And after all that is in it.
        pending.push({ link, node: null });
      }
    }
    if (isTextNode(node)) {
      link?.words.push(node.value);
      bare.push(...(link === undefined ? ledToByText(node.value) : []));
    }
    // One by one: an HTML can hold more of them than a call takes arguments.
    for (const child of childrenOf(node).toReversed()) {
      if (!isAside(child)) {
        pending.push({ link, node: child });
      }
    }
  }
  return [...links.flatMap(ledBy), ...bare];
};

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

/** Most names of other places that are said one by one. */
export const FEW = 3;
/** A name longer than this may be said as one alone where room is short. */
export const LONG = 30;
/** What the line says of the names of other places: each, in the worker's own quotes, or how many. */
export const shownAsSaid = (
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
    ? "SHOWN AS ANOTHER ADDRESS"
    : `SHOWN AS ${names.length} OTHER ADDRESSES`;
};
