// What a draft holds beside its wording that a new text easily leaves out without anybody noticing:
// its signature, the mail it quotes, its links, and pictures that are no file of the mail. Read from
// its HTML by the marks mail programs leave, and from plain lines by how they write them.
import {
  childrenOf,
  documentOf,
  isAside,
  isElementNode,
  isTextNode,
  targetsOf,
} from "google-suite/html-text";
import type { HtmlElement, HtmlNode } from "google-suite/html-text";

import { addressesIn, sameAddress } from "./content-addresses.ts";
import { markBlocks } from "./content-blocks.ts";
import type { Block, Line } from "./content-blocks.ts";
import { linesOf } from "./content-lines.ts";
import type { Lines } from "./content-lines.ts";
import { attributeOf, blockOf, isOwnAddress } from "./formatting.ts";

/** Where a link leads or a picture comes from, and the block it is in. */
export interface Place {
  readonly block: Block | null;
  /** Whether kindsIn counts it too. */
  readonly isCounted: boolean;
  readonly to: string;
}

/** A mail's content, to be held against another's. */
export interface Content {
  /** Each with its lines. */
  readonly blocks: ReadonlyMap<Block, Lines>;
  readonly lines: Lines;
  readonly links: readonly Place[];
  readonly pictures: readonly Place[];
  /** Every address in it, the words of links included. */
  readonly said: ReadonlySet<string>;
}

/** Tags that begin a line of their own, and end one. */
const BREAKING = new Set(
  "address article aside blockquote body dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr html li main nav ol p pre section table tbody td tfoot th thead tr ul".split(
    " "
  )
);
/** Tags that show a picture without an address of it. */
const DRAWN = new Set(["canvas", "math", "svg"]);
/** What Outlook puts before a mail it quotes. That mail follows it, without any mark. */
const BEFORE_A_MAIL = /(?:^|\s)(?:x_)*(?:appendonsend|divrplyfwdmsg)(?:\s|$)/iu;

/** The block an element begins, by its marks; null for none. */
const beginning = (element: HtmlElement): Block | null => {
  const kind =
    blockOf(element) ?? (element.tagName === "blockquote" ? "indented" : null);
  return kind === null ? null : { isMarked: true, kind };
};

const isLinkIn = (element: HtmlElement) =>
  element.tagName === "a" && attributeOf(element, "href") !== "";

/** A place, with the number of the line it is in. */
type At = Omit<Place, "block"> & { readonly line: number };

const linksOf = (element: HtmlElement, line: number): readonly At[] =>
  targetsOf(element)
    .map((href) => href.trim())
    // A place in the mail itself is none to lose.
    .filter((href) => href !== "" && !href.startsWith("#"))
    .map((href) => ({
      isCounted: element.tagName !== "a" || !isOwnAddress(element),
      line,
      to: sameAddress(href),
    }));

/** Pictures by where they come from. One that is a file of the mail is held with its files. */
const picturesOf = (
  element: HtmlElement,
  line: number,
  drawn: number
): readonly At[] => {
  const from = attributeOf(element, "src").trim();
  if (DRAWN.has(element.tagName)) {
    return [{ isCounted: true, line, to: `${element.tagName} ${drawn}` }];
  }
  return from === "" || /^cid:/iu.test(from)
    ? []
    : [
        {
          isCounted: true,
          line,
          to: /^data:/iu.test(from) ? from : sameAddress(from),
        },
      ];
};

/** Puts together what was read, once each line is in its block. */
const contentOf = (
  lines: readonly Line[],
  links: readonly At[] = [],
  pictures: readonly At[] = []
): Content => {
  markBlocks(lines);
  const written = new Map<Block, string[]>();
  for (const { block, text } of lines) {
    if (block !== null) {
      const texts = written.get(block) ?? [];
      texts.push(text);
      written.set(block, texts);
    }
  }
  const placed = ({ line, ...place }: At): Place => ({
    ...place,
    block: lines[line]?.block ?? null,
  });
  return {
    blocks: new Map(
      [...written].map(([block, texts]) => [block, linesOf(texts)])
    ),
    lines: linesOf(lines.map(({ text }) => text)),
    links: [
      ...links.map(placed),
      ...lines.flatMap(({ beside, block }) =>
        addressesIn(beside).map((to) => ({ block, isCounted: false, to }))
      ),
    ],
    pictures: pictures.map(placed),
    said: new Set([
      ...links.map(({ to }) => to),
      ...lines.flatMap(({ text }) => addressesIn(text, true)),
    ]),
  };
};

/** What is in a text of plain lines. */
export const contentOfText = (text: string): Content =>
  contentOf(
    text.split(/\r?\n/u).map((line) => ({
      beside: line,
      block: null,
      text: line,
    }))
  );

/** Where a node is. */
interface Inside {
  readonly block: Block | null;
  readonly isKept: boolean;
  readonly isLink: boolean;
}

/** What is inside an element, which begins the block `own` or none. */
const insideOf = (
  element: HtmlElement,
  at: Inside,
  own: Block | null
): Inside => ({
  block: at.block ?? own,
  isKept:
    at.isKept ||
    element.tagName === "pre" ||
    /white-space:\s*(?:pre|break-spaces)/iu.test(attributeOf(element, "style")),
  isLink: at.isLink || isLinkIn(element),
});

/** What is in an HTML; null when its tags are too deep or too many to be read. */
export const contentOfHtml = (html: string): Content | null => {
  const document = documentOf(html);
  if (document === null) {
    return null;
  }
  const lines: Line[] = [];
  const links: At[] = [];
  const pictures: At[] = [];
  let line: Line = { beside: "", block: null, text: "" };
  /** The mail that goes on to the end, once Outlook said that one follows. */
  let rest: Block | null = null;
  const breakLine = (block: Block | null) => {
    lines.push(line);
    line = { beside: "", block: block ?? rest, text: "" };
  };
  const readText = (value: string, at: Inside) => {
    for (const [place, piece] of (at.isKept
      ? value.split("\n")
      : [value]
    ).entries()) {
      if (place > 0) {
        breakLine(at.block);
      }
      const text = piece.replaceAll(/\s+/gu, " ");
      line = {
        ...line,
        beside: line.beside + (at.isLink ? " " : text),
        text: line.text + text,
      };
    }
  };
  const pending: (Inside & { readonly node: HtmlNode | null })[] = [
    { block: null, isKept: false, isLink: false, node: document },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node, ...at } = next;
    if (node === null) {
      breakLine(at.block);
      continue;
    }
    if (isTextNode(node)) {
      readText(node.value, at);
      continue;
    }
    if (isAside(node)) {
      continue;
    }
    let inside: Inside = at;
    if (isElementNode(node)) {
      const own: Block | null =
        (at.block ?? rest) === null ? beginning(node) : null;
      if (own !== null && BEFORE_A_MAIL.test(attributeOf(node, "id"))) {
        rest = own;
      }
      inside = insideOf(node, at, own);
      if (node.tagName === "br") {
        breakLine(at.block);
      } else if (own !== null || BREAKING.has(node.tagName)) {
        breakLine(inside.block);
        pending.push({ ...at, node: null });
      }
      links.push(...linksOf(node, lines.length));
      pictures.push(...picturesOf(node, lines.length, pictures.length));
    }
    for (const child of childrenOf(node).toReversed()) {
      pending.push({ ...inside, node: child });
    }
  }
  lines.push(line);
  return contentOf(lines, links, pictures);
};
