// What a draft's HTML has that a plain text could not make again: it goes when a call gives a new
// text alone. What goes with a new HTML too is worked out in content-goes.ts. Text in paragraphs and lines, as Gmail writes it by itself, is nothing more.
import {
  childrenOf,
  documentOf,
  isCommentNode,
  isElementNode,
  isTextNode,
  textIn,
} from "google-suite/html-text";
import type { HtmlElement, HtmlNode } from "google-suite/html-text";

/** Each kind as it is said of one and of several; without the second they are not counted. */
const KINDS = {
  signature: ["a signature", "signatures"],
  quoted: ["a quoted mail", "quoted mails"],
  indented: ["an indented text", "indented texts"],
  links: ["a link", "links"],
  pictures: ["a picture", "pictures"],
  lists: ["a list", "lists"],
  tables: ["a table", "tables"],
  marked: ["bold or other marked words", null],
  styles: ["fonts, colours or sizes", null],
  direction: ["text from right to left", null],
  other: ["other formatting", null],
} as const;
export type Kind = keyof typeof KINDS;

const TAGS = new Map<string, Kind | null>([
  ...["body", "br", "div", "head", "html", "meta", "p", "span", "wbr"].map(
    (tag) => [tag, null] as const
  ),
  ...["audio", "canvas", "img", "math", "picture", "svg", "video"].map(
    (tag) => [tag, "pictures"] as const
  ),
  ...["dl", "ol", "ul"].map((tag) => [tag, "lists"] as const),
  // What is in a list or a table is said with it.
  ...["dd", "dt", "li", "tbody", "td", "tfoot", "th", "thead", "tr"].map(
    (tag) => [tag, null] as const
  ),
  ["table", "tables"],
  ["blockquote", "indented"],
  ...[
    "b",
    "big",
    "code",
    "del",
    "em",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "i",
    "ins",
    "kbd",
    "mark",
    "pre",
    "s",
    "small",
    "strike",
    "strong",
    "sub",
    "sup",
    "tt",
    "u",
  ].map((tag) => [tag, "marked"] as const),
  ["font", "styles"],
  ["center", "styles"],
]);

const LOOKS = new Set([
  "align",
  "background",
  "bgcolor",
  "color",
  "face",
  "size",
  "style",
  "text",
  "valign",
]);

export const attributeOf = ({ attrs }: HtmlElement, name: string) =>
  attrs.find((each) => each.name === name)?.value ?? "";

// How Gmail, Outlook (which puts x_ before the ids of a mail it quotes), Proton and Thunderbird mark
// a signature, and they, Apple Mail and Yahoo a quoted mail.
const SIGNATURE =
  /(?:^|\s)(?:gmail_signature|moz-signature|ms-outlook-mobile-signature|protonmail_signature_block(?:-\w+)?|(?:x_)*signature)(?:\s|$)/iu;
const QUOTED =
  /(?:^|\s)(?:gmail_quote\S*|gmail_attr|moz-cite-prefix|protonmail_quote|yahoo_quoted\S*|(?:x_)*(?:appendonsend|divrplyfwdmsg))(?:\s|$)/iu;

/** A signature or a quoted mail, by the marks of the program it was written in. */
export const blockOf = (
  element: HtmlElement
): "quoted" | "signature" | null => {
  const marks = ["class", "data-smartmail", "id"]
    .map((name) => attributeOf(element, name))
    .join(" ");
  if (SIGNATURE.test(marks)) {
    return "signature";
  }
  return QUOTED.test(marks) ||
    attributeOf(element, "type").toLowerCase() === "cite"
    ? "quoted"
    : null;
};

/** An address without what a mail program adds when it makes a link of one itself. */
const bare = (address: string) =>
  address
    .trim()
    .replace(/^(?:https?:\/\/|mailto:|tel:)/iu, "")
    .replace(/\/$/u, "");

/** Whether a link shows where it leads, as a mail program makes one of an address in a text. */
export const isOwnAddress = (element: HtmlElement) => {
  const shown = textIn(element);
  return shown !== null && bare(shown) === bare(attributeOf(element, "href"));
};

const looksOf = ({ attrs, tagName }: HtmlElement): readonly Kind[] =>
  attrs.flatMap(({ name, value }): readonly Kind[] => {
    if (name === "dir") {
      return /^(?:auto|ltr)$/iu.test(value) ? [] : ["direction"];
    }
    return LOOKS.has(name) && value.trim() !== "" && tagName !== "img"
      ? ["styles"]
      : [];
  });

const kindOf = (element: HtmlElement): Kind | null => {
  const { tagName } = element;
  if (tagName === "a") {
    return attributeOf(element, "href") === "" || isOwnAddress(element)
      ? null
      : "links";
  }
  if (tagName === "style" || tagName === "title") {
    return textIn(element)?.trim() === "" ? null : "styles";
  }
  const kind = TAGS.get(tagName);
  return kind === undefined ? "other" : kind;
};

/** Each kind of formatting in an HTML, and how often it is there. */
export const kindsIn = (html: string): Map<Kind, number> => {
  const found = new Map<Kind, number>();
  const add = (kind: Kind) => found.set(kind, (found.get(kind) ?? 0) + 1);
  const document = documentOf(html);
  if (document === null) {
    add("other");
    return found;
  }
  const pending: HtmlNode[] = [document];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (isCommentNode(node) && node.data.trim() !== "") {
      add("other");
    }
    const block = isElementNode(node) ? blockOf(node) : null;
    if (block !== null) {
      // All that is in a signature or a quoted mail goes with it.
      add(block);
      continue;
    }
    if (isElementNode(node)) {
      const kind = kindOf(node);
      for (const each of [...looksOf(node), ...(kind === null ? [] : [kind])]) {
        add(each);
      }
    }
    if (!isTextNode(node)) {
      for (const child of childrenOf(node)) {
        pending.push(child);
      }
    }
  }
  return found;
};

/** Kinds as the person reads them, each once and counted, in one order; empty for none. */
export const kindsSaid = (
  found: ReadonlyMap<Kind, number>
): readonly string[] =>
  Object.entries(KINDS).flatMap(([name, [one, several]]) => {
    const count = [...found].find(([kind]) => kind === name)?.[1] ?? 0;
    if (count === 0) {
      return [];
    }
    return [count === 1 || several === null ? one : `${count} ${several}`];
  });
