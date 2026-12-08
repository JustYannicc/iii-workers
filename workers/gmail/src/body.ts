// A message's parts as a person reads them: its text, and the files attached to it. Gmail sends
// every part's content base64url-encoded, in the character set the part names, nested as the
// message's MIME tree is. Text is preferred over HTML; HTML alone is turned into readable text.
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

interface Found {
  readonly plain: string[];
  readonly html: string[];
  readonly attachments: Attachment[];
}

const walk = (part: Part, found: Found): void => {
  const type = (part.mimeType ?? "").toLowerCase();
  if (part.parts !== undefined && part.parts.length > 0) {
    for (const each of part.parts) {
      walk(each, found);
    }
    return;
  }
  if (isAttachment(part)) {
    found.attachments.push({
      attachment_id: part.body?.attachmentId ?? null,
      filename: part.filename ?? "",
      mime_type: part.mimeType ?? "application/octet-stream",
      part_id: part.partId ?? null,
      size: part.body?.size ?? 0,
    });
    return;
  }
  if (part.body?.data === undefined) {
    return;
  }
  if (type === "text/plain") {
    found.plain.push(decoded(part));
  } else if (type === "text/html") {
    found.html.push(decoded(part));
  }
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

const render = (node: Node, out: string[]): void => {
  for (const child of node.childNodes) {
    if (child.nodeType === TEXT) {
      out.push((child.textContent ?? "").replaceAll(/\s+/gu, " "));
      continue;
    }
    const tag = child.nodeType === ELEMENT ? (child.tagName ?? "") : "";
    if (tag === "BR") {
      out.push("\n");
    } else if (tag === "PRE") {
      out.push("\n", child.textContent ?? "", "\n");
    } else if (tag !== "" && !SKIP.has(tag)) {
      const [before, after] = around(tag);
      out.push(before);
      render(child, out);
      out.push(tag === "A" ? target(child) : "", after);
    }
  }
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
  const out: string[] = [];
  render(body, out);
  return out
    .join("")
    .replaceAll(/[ \t]+\n/gu, "\n")
    .replaceAll(/\n[ \t]+/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
};

/** A message's readable text and its attachments. */
export const bodyOf = (
  payload: Part | undefined
): { text: string; attachments: Attachment[] } => {
  const found: Found = { attachments: [], html: [], plain: [] };
  if (payload !== undefined) {
    walk(payload, found);
  }
  const text =
    found.plain.length > 0
      ? found.plain.join("\n\n")
      : found.html.map(htmlToText).join("\n\n");
  return {
    attachments: found.attachments,
    text: text.replaceAll("\r\n", "\n"),
  };
};
