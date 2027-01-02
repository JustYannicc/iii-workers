import { readHtml } from "google-suite/html-text";

// A message's parts as a person reads them: its text, and the files attached to it. Gmail sends
// every part's content base64url-encoded, in the character set the part names, nested as the
// message's MIME tree is. Within each multipart/alternative the plain text is preferred, else the
// HTML is turned into readable text; the parts of a mixed message are read in order.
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

/** Whether a part's text can be read in the character set it names. */
export const isLegible = (part: Part): boolean => {
  try {
    return new TextDecoder(charsetOf(part)).encoding !== "";
  } catch {
    return false;
  }
};

/** Whether every byte of a part's text is in what is read of it. */
export const isReadExactly = (part: Part): boolean => {
  try {
    new TextDecoder(charsetOf(part), { fatal: true }).decode(
      Buffer.from(part.body?.data ?? "", "base64url")
    );
    return true;
  } catch {
    return false;
  }
};

/** A part's content as text, decoded from base64url and from its character set. */
export const decoded = (part: Part): string =>
  textOf(Buffer.from(part.body?.data ?? "", "base64url"), charsetOf(part));

export const isAttachment = (part: Part): boolean =>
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

export const typeOf = (part: Part) => (part.mimeType ?? "").toLowerCase();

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
  return typeOf(part) === "text/html" ? [readHtml(decoded(part)).text] : [];
};

export const joined = (texts: readonly string[]) =>
  texts
    .filter((each) => each.trim() !== "")
    .join("\n\n")
    .replaceAll("\r\n", "\n");

/** A part that is a file to whoever gets the mail: named, attached, or a mail in the mail. */
const isFile = (part: Part) =>
  isAttachment(part) || typeOf(part).startsWith("message/");

/** The parts inside one, none for a file: whatever Gmail gives of its inside is still one file. */
export const partsOf = (part: Part): readonly Part[] =>
  isFile(part) ? [] : (part.parts ?? []);

/** Every part that holds no others. */
export const leavesOf = (part: Part): readonly Part[] => {
  const leaves: Part[] = [];
  const pending: Part[] = [part];
  for (let each = pending.pop(); each !== undefined; each = pending.pop()) {
    const children = partsOf(each);
    if (children.length === 0) {
      leaves.push(each);
    }
    pending.push(...children.toReversed());
  }
  return leaves;
};

export const isText = (part: Part) =>
  !isAttachment(part) && ["text/html", "text/plain"].includes(typeOf(part));

/** The HTML of a message as it is written; null when it has none. */
export const htmlOf = (payload: Part | undefined): string | null => {
  const html = (payload === undefined ? [] : leavesOf(payload)).filter(
    (part) => isText(part) && typeOf(part) === "text/html"
  );
  return html.length === 0 ? null : html.map(decoded).join("\n");
};

/** The plain text of a message, each part of it in order; empty when it has only HTML. */
export const textAsWritten = (payload: Part | undefined): string =>
  joined(
    (payload === undefined ? [] : leavesOf(payload))
      .filter((part) => isText(part) && typeOf(part) === "text/plain")
      .map(decoded)
  );

const isMultipart = (part: Part) => typeOf(part).startsWith("multipart/");

/**
 * The plain text of a message that is not what one of its HTML parts says too: none of what stands in
 * a choice between a text and an HTML.
 */
export const textBesideHtml = (payload: Part | undefined): string => {
  const beside = (part: Part): readonly string[] => {
    const parts = partsOf(part);
    const isChoice =
      typeOf(part) === "multipart/alternative" && htmlOf(part) !== null;
    if (parts.length > 0) {
      return parts
        .filter((each) => !(isChoice && typeOf(each) === "text/plain"))
        .flatMap(beside);
    }
    return isText(part) && typeOf(part) === "text/plain" ? [decoded(part)] : [];
  };
  return payload === undefined ? "" : joined(beside(payload));
};

const KB = 1024;
const MB = KB * KB;

const sizeSaid = (size: number) => {
  if (size < KB) {
    return size === 1 ? "1 byte" : `${size} bytes`;
  }
  return size < MB
    ? `${Math.round(size / KB)} KB`
    : `${Math.round((10 * size) / MB) / 10} MB`;
};

/** A file by its name, or its type where it has none, and its size; one of several parts, by them. */
export const fileSaid = (part: Part): string => {
  const name = part.filename ?? "";
  const called = name === "" ? (part.mimeType ?? "a file") : name;
  const size = part.body?.size ?? 0;
  const inside = isMultipart(part) ? (part.parts ?? []).map(fileSaid) : [];
  const more = [
    size === 0 ? "" : sizeSaid(size),
    inside.length === 0 ? "" : `holds ${inside.join(", ")}`,
  ].filter((each) => each !== "");
  return more.length === 0 ? called : `${called} (${more.join(", ")})`;
};

/** Whether a part stands beside the text, a file with whatever it holds. */
export const isBesideText = (part: Part) =>
  !isText(part) && (!isMultipart(part) || isFile(part));

/** Every part of a message beside its text. */
export const fileParts = (payload: Part | undefined): readonly Part[] =>
  (payload === undefined ? [] : leavesOf(payload)).filter(isBesideText);

/** The same, each as it is said. */
export const filesOf = (payload: Part | undefined): readonly string[] =>
  fileParts(payload).map(fileSaid);

/** Keep the exact sizes in reading order whenever the line rounds one, even inside a bundle. */
export const exactSizes = (payload: Part | undefined) => {
  const sizes = (part: Part): number[] => [
    part.body?.size ?? 0,
    ...(isMultipart(part) ? (part.parts ?? []).flatMap(sizes) : []),
  ];
  const bytes = fileParts(payload).flatMap(sizes);
  return bytes.some((size) => size >= KB) ? { file_bytes: bytes } : {};
};

/** Whether Gmail says what is in everything made of several parts. */
export const areFilesClear = (payload: Part): boolean => {
  const isClear = (part: Part): boolean =>
    !isMultipart(part) ||
    ((part.parts ?? []).length > 0 && (part.parts ?? []).every(isClear));
  return leavesOf(payload).every(isClear);
};

const depthOf = (part: Part): number =>
  1 + Math.max(0, ...partsOf(part).map(depthOf));

/** Whether all of the text could be read: Gmail leaves a very long one out of its answer. */
export const isReadWhole = (payload: Part | undefined): boolean =>
  payload !== undefined &&
  depthOf(payload) <= MOST_DEPTH &&
  leavesOf(payload)
    .filter(isText)
    .every(({ body }) => body?.data !== undefined || (body?.size ?? 0) === 0);

/** A message's readable text and its attachments. */
export const bodyOf = (
  payload: Part | undefined
): { text: string; attachments: Attachment[] } =>
  payload === undefined
    ? { attachments: [], text: "" }
    : {
        attachments: attachmentsOf(payload),
        text: joined(textsOf(payload)),
      };
