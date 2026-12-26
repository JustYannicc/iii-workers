// Where the links in some HTML or text lead, and whether their words name another place than that: a mail,
// a vacation reply, a signature.
import {
  childrenOf,
  documentOf,
  isElementNode,
  isTextNode,
  targetsOf,
} from "./html-text.ts";
import type { HtmlElement, HtmlNode } from "./html-text.ts";
import { placesOf, UNREADABLE } from "./links.ts";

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

/** What a file's name ends with, and no host: `report.pdf` says no place. `zip` and `md` end hosts too. */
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

/** The first host or mail address in the words of a link that is not where it leads. */
const otherIn = (words: string, places: readonly string[]) =>
  // Letters and dots of another make read as the plain ones, and a browser takes them for those.
  words
    .normalize("NFKC")
    .split(BETWEEN)
    .map((each) => each.replaceAll(AROUND, ""))
    .filter((each) => {
      const host = each.slice(each.lastIndexOf("@") + 1);
      return HOST.test(host) && !FILE.test(host);
    })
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

/** Tags that part no word: what stands in them reads on. */
const INLINE = new Set(
  "a abbr b bdi bdo big cite code em font i ins kbd mark q s samp small span strike strong sub sup tt u var wbr".split(
    " "
  )
);

/** What a picture says where it is not shown. */
const insteadOf = ({ attrs }: HtmlElement) =>
  attrs.flatMap(({ name, value }) => (name === "alt" ? [value] : []));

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
    const places = isElementNode(node) ? targetsOf(node).flatMap(placesOf) : [];
    if (places.length > 0) {
      link = { places, words: [] };
      links.push(link);
    }
    if (isElementNode(node) && !INLINE.has(node.tagName)) {
      link?.words.push(" ", ...insteadOf(node));
      // And after all that is in it.
      pending.push({ link, node: null });
    }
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
