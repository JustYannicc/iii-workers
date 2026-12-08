// A message's parts as a person reads them: its text, and the files attached to it. Gmail sends
// every part's content base64url-encoded, in the character set the part names, nested as the
// message's MIME tree is. Within each multipart/alternative the plain text is preferred, else the
// HTML is turned into readable text; the parts of a mixed message are read in order.
import { parseHTML } from "linkedom";

import { header } from "./google.ts";
import type { Part } from "./google.ts";

/** A file attached to a message, enough to read it with gmail::attachments::get. */
export interface Attachment {
  readonly attachment_id: string | null;
  readonly filename: string;
  readonly mime_type: string;
  readonly part_id: string | null;
  readonly size: number;
}

/** The character set a Content-Type names, UTF-8 when it names none. */
export const charsetIn = (contentType: string): string =>
  /charset="?(?<name>[^";\s]+)/iu.exec(contentType)?.groups?.name ?? "utf-8";

const charsetOf = (part: Part): string =>
  charsetIn(header(part.headers ?? [], "Content-Type") ?? "");

/** Bytes as text in a named character set; one Node does not know is read as UTF-8. */
export const textOf = (bytes: Uint8Array, charset: string): string => {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
};

/** A part's content as text, decoded from base64url and from its character set. */
const decoded = (part: Part): string =>
  textOf(Buffer.from(part.body?.data ?? "", "base64url"), charsetOf(part));

const isAttachment = (part: Part): boolean =>
  (part.filename ?? "") !== "" ||
  /^\s*attachment/iu.test(
    header(part.headers ?? [], "Content-Disposition") ?? ""
  );

/** The type a listing names: the part's own, with its character set when the part names one. */
const listedType = (part: Part): string => {
  const type = part.mimeType ?? "application/octet-stream";
  const named = /charset="?(?<name>[^";\s]+)/iu.exec(
    header(part.headers ?? [], "Content-Type") ?? ""
  )?.groups?.name;
  return named === undefined ? type : `${type}; charset=${named}`;
};

// A MIME tree deeper than this is not a real message; what is below is left out.
const MOST_DEPTH = 32;

/** Every attachment in the tree, in order. */
const attachmentsOf = (part: Part, depth = 0): Attachment[] => {
  if (depth > MOST_DEPTH) {
    return [];
  }
  if (part.parts !== undefined && part.parts.length > 0) {
    return part.parts.flatMap((each) => attachmentsOf(each, depth + 1));
  }
  return isAttachment(part)
    ? [
        {
          attachment_id: part.body?.attachmentId ?? null,
          filename: part.filename ?? "",
          mime_type: listedType(part),
          part_id: part.partId ?? null,
          size: part.body?.size ?? 0,
        },
      ]
    : [];
};

const typeOf = (part: Part) => (part.mimeType ?? "").toLowerCase();

/** The readable text of a part: one alternative of each multipart/alternative, every part of others. */
const textsOf = (part: Part, depth = 0): string[] => {
  if (depth > MOST_DEPTH || isAttachment(part)) {
    return [];
  }
  const children = part.parts ?? [];
  if (children.length > 0 && typeOf(part) === "multipart/alternative") {
    const plain = children.find((each) => typeOf(each) === "text/plain");
    if (plain !== undefined) {
      return textsOf(plain, depth + 1);
    }
    // Alternatives come plainest first; the last one with text is the richest.
    return (
      children
        .map((each) => textsOf(each, depth + 1))
        .findLast((texts) => texts.length > 0) ?? []
    );
  }
  if (children.length > 0) {
    return children.flatMap((each) => textsOf(each, depth + 1));
  }
  if (part.body?.data === undefined) {
    return [];
  }
  if (typeOf(part) === "text/plain") {
    return [decoded(part)];
  }
  return typeOf(part) === "text/html" ? [htmlToText(decoded(part))] : [];
};

const SKIP = new Set([
  "HEAD",
  "NOSCRIPT",
  "SCRIPT",
  "STYLE",
  "TEMPLATE",
  "TITLE",
]);
const BLOCK = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DIV",
  "DL",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "SECTION",
  "TABLE",
  "TR",
  "UL",
]);

// The nodes linkedom gives, as far as this walk reads them. linkedom's types lean on TypeScript's
// DOM library, which a worker does not load.
interface Node {
  readonly nodeType: number;
  readonly textContent: string | null;
  readonly childNodes: Iterable<Node>;
  readonly tagName?: string;
  readonly getAttribute?: (name: string) => string | null;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "nodeType") === "number";

const TEXT = 3;
const ELEMENT = 1;

/** What goes before an element's text and after it. */
const around = (tag: string): readonly [string, string] => {
  if (tag === "LI") {
    return ["\n- ", ""];
  }
  if (BLOCK.has(tag)) {
    return ["\n", "\n"];
  }
  if (tag === "TD" || tag === "TH") {
    return ["", " "];
  }
  return ["", ""];
};

/** A link's target, when its text does not already show it. */
const target = (link: Node): string => {
  const href = link.getAttribute?.("href") ?? "";
  const text = (link.textContent ?? "").trim();
  return /^(?:https?|mailto):/iu.test(href) && !text.includes(href)
    ? ` (${href.replace(/^mailto:/iu, "")})`
    : "";
};

/**
 * The text of a tree of nodes, walked with a stack of its own: mail can nest elements deeper than
 * the call stack goes.
 */
const render = (root: Node): string[] => {
  const out: string[] = [];
  const pending: (Node | string)[] = [...root.childNodes].toReversed();
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    if (typeof item === "string") {
      out.push(item);
      continue;
    }
    if (item.nodeType === TEXT) {
      out.push((item.textContent ?? "").replaceAll(/\s+/gu, " "));
      continue;
    }
    const tag = item.nodeType === ELEMENT ? (item.tagName ?? "") : "";
    if (tag === "BR") {
      out.push("\n");
    } else if (tag === "PRE") {
      out.push("\n", item.textContent ?? "", "\n");
    } else if (tag !== "" && !SKIP.has(tag)) {
      const [before, after] = around(tag);
      out.push(before);
      pending.push(
        `${tag === "A" ? target(item) : ""}${after}`,
        ...[...item.childNodes].toReversed()
      );
    }
  }
  return out;
};

/** HTML as the text a person would read in it: paragraphs, lists, line breaks, link targets. */
export const htmlToText = (html: string): string => {
  const parsed: unknown = parseHTML(
    `<!doctype html><html><body>${html}</body></html>`
  );
  const document: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "document")
      : undefined;
  const body: unknown =
    typeof document === "object" && document !== null
      ? Reflect.get(document, "body")
      : undefined;
  if (!isNode(body)) {
    return "";
  }
  return render(body)
    .join("")
    .replaceAll(/[ \t]+\n/gu, "\n")
    .replaceAll(/\n[ \t]+/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
};

/** A message's readable text and its attachments. */
export const bodyOf = (
  payload: Part | undefined
): { text: string; attachments: Attachment[] } =>
  payload === undefined
    ? { attachments: [], text: "" }
    : {
        attachments: attachmentsOf(payload),
        text: textsOf(payload)
          .filter((each) => each.trim() !== "")
          .join("\n\n")
          .replaceAll("\r\n", "\n"),
      };
