// Where the links in some HTML or text lead, and whether their words name another place than that: a mail,
// a vacation reply, a signature. It is worked out before anybody is asked, so no text takes longer than its
// length: a run of signs before an end is looked for from its own start alone.
import {
  childrenOf,
  documentOf,
  isAside,
  isElementNode,
  isTextNode,
  targetsOf,
} from "./html-text.ts";
import type { HtmlElement, HtmlNode } from "./html-text.ts";
import { placesOf, targetOf, UNREADABLE } from "./link-places.ts";

/** A place a link leads to. */
export interface Led {
  /** Whether nobody could tell from the link that it leads there too. */
  readonly isUnseen?: boolean;
  readonly place: string;
  /** Another host or mail address, which the words of the link name. */
  readonly shownAs?: string | undefined;
}

/** What stands between two hosts or mail addresses in a text. */
const BETWEEN = /[^\p{L}\p{M}\p{N}@.%+_\-\u3002\uFF0E\uFF61]+/u;
const BEFORE = /^[^\p{L}\p{N}]+/u;
const AFTER = /(?<![^\p{L}\p{M}\p{N}])[^\p{L}\p{M}\p{N}]+$/u;
/** Signs nobody sees, or takes for no gap: blanks thinner than a letter, and one drawn in dots. */
const UNSEEN =
  /[\p{Default_Ignorable_Code_Point}\u2000-\u200A\u202F\u205F\u2800]/gu;
/** A blank before a dot that a letter follows, and a mark on a dot: both can stand inside a host. */
const AT_A_DOT =
  /(?<!\s)\s+(?=[.\u3002\uFF0E\uFF61]\p{L})|(?<=[.\u3002\uFF0E\uFF61])\p{M}+/gu;
/** A host: names with dots between them, the last one no number. Or an address of four numbers. */
const HOST =
  /^(?:[^@]*[^.\u3002\uFF0E\uFF61@][.\u3002\uFF0E\uFF61]\p{L}[\p{L}\p{M}\p{N}-]+|\d+\.\d+\.\d+\.\d+)$/u;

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
/** Longer than any host: a word like that is one alone, however many dots it has. */
const LONGEST_HOST = 253;
/** A host and every one it belongs to: `mail.example.com`, `example.com`, `com`. */
const withParents = (host: string) => {
  const parts = host.length > LONGEST_HOST ? [host] : host.split(".");
  return parts.map((_, at) => parts.slice(at).join("."));
};
/** Tells of a host whether it is one of these, belongs to one or has one below it. */
const amongHosts = (hosts: readonly string[]) => {
  const exact = new Set(hosts);
  const parents = new Set(hosts.flatMap(withParents));
  return (host: string) =>
    parents.has(host) || withParents(host).some((each) => exact.has(each));
};
/**
 * Tells of a host or a mail address whether these name it, or one it belongs to; two mail addresses have to
 * be the same. Each is looked up, so that many beside many take no longer than they are long.
 */
const among = (all: readonly string[]) => {
  const mails = all.filter((each) => each.includes("@"));
  const addresses = new Set(mails.map((each) => each.toLowerCase()));
  const isAnyHost = amongHosts(all.map(hostOf));
  const isPlainHost = amongHosts(
    all.flatMap((each) => (each.includes("@") ? [] : [hostOf(each)]))
  );
  return (one: string) =>
    one.includes("@")
      ? addresses.has(one.toLowerCase()) || isPlainHost(hostOf(one))
      : isAnyHost(hostOf(one));
};

const TEL = "tel:";
export const isPhone = (place: string) => place.startsWith(TEL);

/** The hosts and mail addresses that the words of a link name. */
const namedIn = (words: string) =>
  words
    // Before it makes plain blanks of them.
    .replaceAll(UNSEEN, "")
    // Letters and dots of another make read as the plain ones, and a browser takes them for those.
    .normalize("NFKC")
    .replaceAll(AT_A_DOT, "")
    .split(BETWEEN)
    .map((each) => each.replace(BEFORE, "").replace(AFTER, ""))
    .filter((each) => {
      const host = each.slice(each.lastIndexOf("@") + 1);
      return HOST.test(host) && !FILE.test(host);
    });

/** Whether a name stands before the host of a web address, which could pass for the host. */
const hasName = (address: string) => {
  const target = targetOf(address.trim());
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
  const isPlace = among(places);
  const isNamed = among(named);
  const shownAs = named.find((each) => !isPlace(each));
  return places.map((place) => ({
    // A mail link can write to more people than its words say.
    isUnseen: isUnseen || (places.length > 1 && !isNamed(place)),
    place,
    shownAs,
  }));
};

/** Where one link leads that has these words, such as a file with a title. */
export const ledToByWords = (href: string, words: string): readonly Led[] =>
  ledBy({
    isUnseen: hasName(href),
    places: placesOf(href),
    words: [words],
  });

/** Tags that begin a line or a cell, and so part two words. Any other can stand unseen inside one. */
const PARTS = new Set(
  "address article aside blockquote body br caption center dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr legend li main menu nav ol optgroup option p pre section select summary table tbody td tfoot th thead tr ul".split(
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
      const beside = saysBeside(node).trim();
      if (beside !== "") {
        link?.words.push(` ${beside} `);
      }
      if (PARTS.has(node.tagName)) {
        link?.words.push(" ");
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
