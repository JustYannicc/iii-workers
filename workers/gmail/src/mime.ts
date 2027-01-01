// An email as Gmail takes it to send or keep as a draft: an RFC 5322 message, built here. Lines
// end in CRLF; a header with anything but plain ASCII is written as RFC 2047 encoded words; text
// and files travel base64 in MIME parts (RFC 2045, 2046), a file's name per RFC 2231.
// https://developers.google.com/workspace/gmail/api/guides/sending
import { randomBytes } from "node:crypto";

import { onePerson } from "./people.ts";

/** What a message could not be built from, said to the caller. */
export class UnbuildableError extends Error {
  override name = "UnbuildableError";
}

export interface Address {
  readonly name: string | null;
  readonly email: string;
}

export interface OutgoingFile {
  readonly filename: string;
  readonly mime_type: string;
  readonly bytes: Uint8Array;
}

export interface Outgoing {
  readonly from?: Address;
  readonly to: readonly Address[];
  readonly cc: readonly Address[];
  readonly bcc: readonly Address[];
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
  readonly in_reply_to?: string;
  readonly references?: readonly string[];
  readonly attachments: readonly OutgoingFile[];
}

const CRLF = "\r\n";
// An address as people write it; anything stranger is refused rather than guessed at.
const EMAIL =
  /^[^\s\p{Cc}<>()[\]\\,;:"@]+@[^\s\p{Cc}<>()[\]\\,;:"@]+\.[^\s\p{Cc}<>()[\]\\,;:"@]+$/u;
const MIME_TYPE = /^[\w.+-]+\/[\w.+-]+$/u;

/** The longest name, file name or subject written as it is on one header line. */
const SHORT = 60;

const isAscii = (text: string) => /^[\u0020-\u007E]*$/u.test(text);
/** Whether a text may stand in a header as it is: not one that would be read as an encoded word. */
const isPlain = (text: string) =>
  isAscii(text) && !text.includes("=?") && text.length <= SHORT;

const clean = (what: string, value: string): string => {
  if (/[\r\n\0]/u.test(value)) {
    throw new UnbuildableError(`${what} may not contain a line break`);
  }
  return value;
};

/** An id or an address, which goes into a header as it is: without any control character. */
const plainly = (what: string, value: string): string => {
  if (/\p{Cc}/u.test(value)) {
    throw new UnbuildableError(`${what} may not contain a control character`);
  }
  return value;
};

/**
 * Lines of a header as the bytes that go out, one character for each: UTF-8, since an address or
 * another mail's id may hold any letter. The bytes are looked at once more for one that could end
 * the line anywhere but where it is folded here.
 */
const asBytes = (header: string): string => {
  const bytes = Buffer.from(header, "utf-8").toString("latin1");
  if (/[^\u0020-\u007E\u0080-\u00FF]/u.test(bytes.replaceAll(`${CRLF} `, ""))) {
    throw new UnbuildableError("a header may not contain a control character");
  }
  return bytes;
};

/** Split a list of addresses at commas outside quotes and angle brackets. */
export const splitAddresses = (list: string): string[] => {
  const out: string[] = [];
  let current = "";
  let inQuotes = false;
  let escaped = false;
  let angled = false;
  for (const char of list) {
    if (escaped) {
      escaped = false;
    } else if (inQuotes && char === "\\") {
      escaped = true;
    } else if (char === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && char === "<") {
      angled = true;
    } else if (!inQuotes && char === ">") {
      angled = false;
    }
    if (char === "," && !inQuotes && !angled) {
      out.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  out.push(current);
  return out.map((each) => each.trim()).filter((each) => each !== "");
};

/** `Ada <ada@example.com>` or `ada@example.com` as a name and an address; null when neither. */
export const parseAddress = (written: string): Address | null => {
  const angled = /^(?<name>.*?)\s*<(?<email>[^<>]+)>$/su.exec(written.trim());
  const email = (angled?.groups?.email ?? written).trim();
  if (!EMAIL.test(email)) {
    return null;
  }
  const name = (angled?.groups?.name ?? "")
    .trim()
    .replace(/^"(?<inner>.*)"$/su, "$<inner>")
    .replaceAll(/\\(?<char>.)/gu, "$<char>");
  return { email, name: name === "" ? null : name };
};

/** A name in quotes of its own before one address, whatever the name says. */
const QUOTED_NAME = /^"(?:[^"\\]|\\.)*"\s*<[^<>]+>$/su;

/** The address of an entry in which nobody else can stand; null for any other. */
export const surelyOne = (entry: string): Address | null => {
  const written = entry.trim();
  const address = parseAddress(written);
  const named = QUOTED_NAME.test(written) ? address?.email : written;
  return named !== undefined && onePerson(named) !== undefined ? address : null;
};

/** An entry of a header with the name it gives, without the quotes around that. */
export const withoutQuotes = (entry: string) => {
  const address = parseAddress(entry);
  return address === null || address.name === null
    ? (address?.email ?? entry)
    : `${address.name} <${address.email}>`;
};

/**
 * Each address of a header such as To, without its name; what is not surely one address stays as it
 * is written, so that nobody is left out.
 */
export const addressesIn = (value: string | null): string[] =>
  splitAddresses(value ?? "").map(
    (each) => onePerson(withoutQuotes(each))?.address ?? each
  );

/** Each address of a header with the name it gives, as the person reads it. */
export const writtenIn = (value: string | null): string[] =>
  splitAddresses(value ?? "").map(withoutQuotes);

/** RFC 2047 encoded words of at most 64 characters each, cut between characters. */
export const encodedWords = (text: string): string[] => {
  const words: string[] = [];
  let bytes: number[] = [];
  const flush = () => {
    if (bytes.length > 0) {
      words.push(`=?UTF-8?B?${Buffer.from(bytes).toString("base64")}?=`);
      bytes = [];
    }
  };
  for (const char of text) {
    const encoded = [...Buffer.from(char, "utf-8")];
    // 39 bytes are 52 base64 characters, and 12 more make a word of 64: with a header's name
    // before it, the line stays within 78.
    if (bytes.length + encoded.length > 39) {
      flush();
    }
    bytes.push(...encoded);
  }
  flush();
  return words;
};

/** Free text in a header: as it is when short plain ASCII, else encoded words, folded. */
const headerText = (text: string): string =>
  isPlain(text) ? text : encodedWords(text).join(`${CRLF} `);

const formatAddress = ({ name, email }: Address): string => {
  if (name === null) {
    return email;
  }
  clean("A name", name);
  // Encoded words fold; a long plain name would make one line too long.
  if (!isPlain(name)) {
    return `${encodedWords(name).join(`${CRLF} `)} <${email}>`;
  }
  return /[()<>[\]:;@\\,."]/u.test(name)
    ? `"${name.replaceAll(/["\\]/gu, "\\$&")}" <${email}>`
    : `${name} <${email}>`;
};

const addressHeader = (field: string, addresses: readonly Address[]) =>
  addresses.length === 0
    ? []
    : [`${field}: ${addresses.map(formatAddress).join(`,${CRLF} `)}`];

/** Bytes as base64 in lines of 76 characters. */
const base64Lines = (bytes: Uint8Array): string =>
  (
    Buffer.from(bytes)
      .toString("base64")
      .match(/.{1,76}/gu) ?? []
  ).join(CRLF);

const textPart = (subtype: "plain" | "html", text: string): string =>
  [
    `Content-Type: text/${subtype}; charset="UTF-8"`,
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(Buffer.from(text.replaceAll(/\r?\n/gu, CRLF), "utf-8")),
  ].join(CRLF);

const quoted = (value: string) => `"${value.replaceAll(/["\\]/gu, "\\$&")}"`;

/** RFC 2231's percent-encoding: anything but letters, digits and a few marks. */
const percentEncoded = (text: string) =>
  // Half of a character that needs two, which no text has, as the sign for an unknown one.
  encodeURIComponent(text.toWellFormed()).replaceAll(
    /['()*]/gu,
    (char) => `%${char.codePointAt(0)?.toString(16).toUpperCase() ?? ""}`
  );

/**
 * Encoded text in pieces of at most 18 characters or escapes (54 characters), never cutting a %XX
 * in two: with ` filename*0*=UTF-8''` before it, a line stays within 78.
 */
const pieces = (encoded: string): string[] =>
  encoded.match(/(?:%[0-9A-F]{2}|[^%]){1,18}/gu) ?? [];

export const filePart = (file: OutgoingFile): string => {
  const filename = clean("A file name", file.filename);
  if (!MIME_TYPE.test(file.mime_type)) {
    throw new UnbuildableError("a mime_type of attachments is not a MIME type");
  }
  // A short ASCII name as it is; any other per RFC 2231 in pieces (filename*0*=, filename*1*=),
  // and as encoded words in name= for programs that only read that.
  const plain = isPlain(filename);
  const name = plain
    ? quoted(filename)
    : `"${encodedWords(filename).join(`${CRLF} `)}"`;
  const disposition = plain
    ? `attachment; filename=${quoted(filename)}`
    : [
        "attachment",
        ...pieces(percentEncoded(filename)).map(
          (piece, index) =>
            `${CRLF} filename*${index}*=${index === 0 ? "UTF-8''" : ""}${piece}`
        ),
      ].join(";");
  return [
    `Content-Type: ${file.mime_type};${plain ? " " : `${CRLF} `}name=${name}`,
    `Content-Disposition: ${disposition}`,
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(file.bytes),
  ].join(CRLF);
};

const multipart = (
  subtype: "alternative" | "mixed" | "related",
  parts: readonly string[],
  boundary: string
): string =>
  [
    `Content-Type: multipart/${subtype}; boundary="${boundary}"`,
    "",
    ...parts.map((part) => `--${boundary}${CRLF}${part}`),
    `--${boundary}--`,
    "",
  ].join(CRLF);

/** A boundary that base64 and the headers here never contain: "=_" is in neither. */
export const newBoundary = () => `=_${randomBytes(12).toString("hex")}`;

/** The headers of a message, each by its name and as it is written, without those of its content. */
export const headersOf = (message: Outgoing) => {
  const subject = clean("The subject", message.subject);
  for (const each of [...message.to, ...message.cc, ...message.bcc]) {
    plainly("An address", each.email);
  }
  const { from, in_reply_to: replyTo, references = [] } = message;
  const headers = {
    From: from === undefined ? [] : addressHeader("From", [from]),
    To: addressHeader("To", message.to),
    Cc: addressHeader("Cc", message.cc),
    Bcc: addressHeader("Bcc", message.bcc),
    Subject: [`Subject: ${headerText(subject)}`],
    "In-Reply-To":
      replyTo === undefined
        ? []
        : [`In-Reply-To: ${plainly("In-Reply-To", replyTo)}`],
    References:
      references.length === 0
        ? []
        : [
            `References: ${references.map((id) => plainly("References", id)).join(`${CRLF} `)}`,
          ],
  };
  return {
    ...headers,
    ...Object.fromEntries(
      Object.entries(headers).map(([name, lines]) => [name, lines.map(asBytes)])
    ),
  };
};

/** A message's text as one part, `beside` its HTML what that shows, such as pictures. */
export const textContent = (
  { html, text }: Pick<Outgoing, "html" | "text">,
  boundary: () => string,
  beside: readonly string[] = []
) => {
  const plain = textPart("plain", text);
  if (html === undefined) {
    return plain;
  }
  const formatted = textPart("html", html);
  return multipart(
    "alternative",
    [
      plain,
      beside.length === 0
        ? formatted
        : multipart("related", [formatted, ...beside], boundary()),
    ],
    boundary()
  );
};

/** A text part with files after it. */
export const withFiles = (
  text: string,
  files: readonly string[],
  boundary: () => string
) =>
  files.length === 0 ? text : multipart("mixed", [text, ...files], boundary());

/** The message, as text with CRLF line ends. `boundary` is for tests. */
export const compose = (
  message: Outgoing,
  boundary: () => string = newBoundary
): string => {
  const headers = Object.values(headersOf(message)).flat();
  const content = withFiles(
    textContent(message, boundary),
    message.attachments.map(filePart),
    boundary
  );
  return `${[...headers, "MIME-Version: 1.0"].join(CRLF)}${CRLF}${content}`;
};
