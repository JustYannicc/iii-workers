// A mail's HTML as the text in it, and whether that text is all there is to it. How a mail looks is
// not worked out here: one with any style, colour, size, table or picture is called formatted, and
// the person looks at it in Gmail before they approve that it is sent.
import { Predicate, Result } from "effect";
import { defaultTreeAdapter, ErrorCodes, parse } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";

import { placesOf, UNREADABLE } from "./link-places.ts";

export type HtmlNode = DefaultTreeAdapterTypes.Node;
export type HtmlElement = DefaultTreeAdapterTypes.Element;

export const { isCommentNode, isElementNode, isTextNode } = {
  isCommentNode: (
    node: HtmlNode
  ): node is DefaultTreeAdapterTypes.CommentNode =>
    defaultTreeAdapter.isCommentNode(node),
  isElementNode: (node: HtmlNode): node is HtmlElement =>
    defaultTreeAdapter.isElementNode(node),
  isTextNode: (node: HtmlNode): node is DefaultTreeAdapterTypes.TextNode =>
    defaultTreeAdapter.isTextNode(node),
};

export const childrenOf = (node: HtmlNode): readonly HtmlNode[] =>
  "childNodes" in node ? node.childNodes : [];

/** Tags whose text is not the mail's: plain only without any. */
const ASIDE = new Set(["script", "style", "template", "title"]);

export const isAside = (node: HtmlNode) =>
  isElementNode(node) && ASIDE.has(node.tagName);

/** More than there is in any link that shows its own address. */
const MOST_IN_A_LINK = 1000;

/** The text inside a node, without what is not the mail's; null when there is a lot in it. */
export const textIn = (node: HtmlNode) => {
  const out: string[] = [];
  const pending: HtmlNode[] = [node];
  let seen = 0;
  for (let each = pending.pop(); each !== undefined; each = pending.pop()) {
    seen += 1;
    // Links can stand in each other: to read all of each would take ever longer.
    if (seen > MOST_IN_A_LINK) {
      return null;
    }
    if (isTextNode(each)) {
      out.push(each.value);
    }
    // One by one: a mail can hold more of them than a call takes arguments.
    for (const child of childrenOf(each).toReversed()) {
      if (!isAside(child)) {
        pending.push(child);
      }
    }
  }
  return out.join("");
};

/** The tags of a mail that is its text and nothing else. */
const PLAIN = new Set(
  "a b blockquote body br code div em h1 h2 h3 h4 h5 h6 head hr html i li ol p pre span strong u ul".split(
    " "
  )
);
/** Whether a node, what is in it aside, is nothing but text and paragraphs. */
const isPlain = (node: HtmlNode) => {
  if (isCommentNode(node)) {
    return node.data.trim() === "";
  }
  if (!isElementNode(node)) {
    return true;
  }
  const { attrs, tagName: tag } = node;
  if (tag === "meta") {
    return attrs.every(
      ({ name, value }) => name === "charset" && /^utf-8$/iu.test(value)
    );
  }
  if (ASIDE.has(tag)) {
    return (
      tag !== "template" && attrs.length === 0 && textIn(node)?.trim() === ""
    );
  }
  return (
    PLAIN.has(tag) &&
    attrs.every(
      ({ name, value }) =>
        name === "lang" ||
        (tag === "a" && name === "href") ||
        // The other way round, figures could be read in another order than the text has them.
        (name === "dir" && /^ltr$/iu.test(value))
    )
  );
};

const PICTURES = new Set(
  "audio canvas embed iframe img math object picture svg video".split(" ")
);
const BLOCK = new Set(
  "address article aside blockquote div dl footer form h1 h2 h3 h4 h5 h6 header hr main nav ol p pre section table tr ul".split(
    " "
  )
);

/** The list an entry is in, and how many came before it. */
interface List {
  count: number;
  readonly isNumbered: boolean;
}

/** Where a node is. */
interface Place {
  readonly isKept: boolean;
  readonly list: List | null;
}

/** What goes before an entry of a list: its number, or a dash. */
const markOf = (list: List | null) => {
  if (list?.isNumbered !== true) {
    return "\n- ";
  }
  list.count += 1;
  return `\n${list.count}. `;
};

/** What goes before an element's text and after it. */
const around = (tag: string, { list }: Place): readonly [string, string] => {
  if (tag === "br") {
    return ["\n", ""];
  }
  if (tag === "li") {
    return [markOf(list), ""];
  }
  if (BLOCK.has(tag)) {
    return ["\n", "\n"];
  }
  return tag === "td" || tag === "th" ? ["", " "] : ["", ""];
};

const hrefOf = (element: HtmlElement) =>
  element.attrs.find(({ name }) => name === "href")?.value.trim();

const LEADING = new Set(["action", "formaction", "href"]);

/** Whatever leads out of the mail from an element: a link, a form, the base of all others. */
export const targetsOf = ({ attrs, tagName }: HtmlElement) =>
  tagName === "link"
    ? []
    : attrs.flatMap(({ name, value }) => (LEADING.has(name) ? [value] : []));

/** Where a link leads, in brackets, unless what it shows is exactly that address. */
const leadsTo = (to: string, shown: string | undefined) =>
  to === shown || to === `mailto:${shown}` ? "" : ` (${to})`;

/** Pieces of text put together as they read: no blanks at line ends, no wide gaps. */
const tidied = (pieces: readonly string[]) =>
  pieces
    .join("")
    .replaceAll(/(?<![ \t])[ \t]+\n/gu, "\n")
    .replaceAll(/\n[ \t]+/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();

/** As deep as browsers put one tag in another. */
const DEEPEST = 512;
/** Far more tags than a mail has; a short one can make a browser open millions. */
const MOST_TAGS = 250_000;

/** The document of an HTML; null when its tags are too deep or too many to be read at once. */
export const documentOf = (
  html: string,
  onMistake?: (code: ErrorCodes) => void
): HtmlNode | null => {
  let depth = 0;
  let count = 0;
  const treeAdapter = {
    ...defaultTreeAdapter,
    onItemPop: () => {
      depth -= 1;
    },
    onItemPush: () => {
      depth += 1;
      count += 1;
      if (depth > DEEPEST || count > MOST_TAGS) {
        // The only way to stop the parser.
        throw new RangeError("too much HTML");
      }
    },
  };
  return Result.getOrNull(
    Result.try(() =>
      parse(html, {
        onParseError: ({ code }) => {
          onMistake?.(code);
        },
        // Mail programs run no scripts, so what is for those without them shows.
        scriptingEnabled: false,
        treeAdapter,
      })
    )
  );
};

export interface HtmlRead {
  /** Whether there may be more to it than its text, or less seen of it. */
  readonly isFormatted: boolean;
  /** Whether its tags were too deep or too many to be read: its text is then only what is no tag. */
  readonly isTooMuch: boolean;
  /** Every place its links lead to, each once, in the order they stand. */
  readonly links: readonly string[];
  /** How many pictures, videos and the like it has. */
  readonly pictures: number;
  readonly text: string;
}

/** What can be said of HTML that was given up on. */
const givenUp = (html: string): HtmlRead => ({
  isFormatted: true,
  isTooMuch: true,
  links: [UNREADABLE],
  pictures: 0,
  text: html
    .replaceAll(/<[^<>]*>/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim(),
});

/** Reads a document, walked with a stack of its own. */
const walked = (document: HtmlNode, hasMistakes: boolean): HtmlRead => {
  let isFormatted = hasMistakes;
  let pictures = 0;
  const links = new Set<string>();
  const out: string[] = [];
  const pending: (string | { readonly at: Place; readonly node: HtmlNode })[] =
    [{ at: { isKept: false, list: null }, node: document }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (Predicate.isString(next)) {
      out.push(next);
      continue;
    }
    const { at, node } = next;
    isFormatted ||= !isPlain(node);
    if (isTextNode(node)) {
      out.push(at.isKept ? node.value : node.value.replaceAll(/\s+/gu, " "));
    }
    const tag = isElementNode(node) ? node.tagName : "";
    if (ASIDE.has(tag)) {
      continue;
    }
    pictures += PICTURES.has(tag) ? 1 : 0;
    const [before, after] = around(tag, at);
    out.push(before);
    const inside: Place = {
      isKept: at.isKept || tag === "pre",
      list:
        tag === "ol" || tag === "ul"
          ? { count: 0, isNumbered: tag === "ol" }
          : at.list,
    };
    if (isElementNode(node)) {
      for (const place of targetsOf(node).flatMap(placesOf)) {
        links.add(place);
      }
    }
    const href = isElementNode(node) && tag === "a" ? hrefOf(node) : undefined;
    pending.push(
      href === undefined
        ? after
        : `${leadsTo(href, textIn(node)?.trim())}${after}`
    );
    for (const each of childrenOf(node).toReversed()) {
      pending.push({ at: inside, node: each });
    }
  }
  return {
    isFormatted: isFormatted || links.has(UNREADABLE),
    isTooMuch: false,
    links: [...links],
    pictures,
    text: tidied(out),
  };
};

/** Reads HTML with a parser that follows the HTML standard as browsers do. */
export const readHtml = (html: string): HtmlRead => {
  let hasMistakes = false;
  const document = documentOf(html, (code) => {
    // Mail rarely names its document type; any other mistake may be read in more than one way.
    hasMistakes ||= code !== ErrorCodes.missingDoctype;
  });
  return document === null ? givenUp(html) : walked(document, hasMistakes);
};
