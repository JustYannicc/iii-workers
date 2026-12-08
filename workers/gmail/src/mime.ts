// An email as Gmail takes it to send or keep as a draft: an RFC 5322 message, built here. Lines
// end in CRLF; a header with anything but plain ASCII is written as RFC 2047 encoded words; text
// and files travel base64 in MIME parts (RFC 2045, 2046), a file's name per RFC 2231.
// https://developers.google.com/workspace/gmail/api/guides/sending
import { randomBytes } from "node:crypto";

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
  /^[^\s<>()[\]\\,;:"@]+@[^\s<>()[\]\\,;:"@]+\.[^\s<>()[\]\\,;:"@]+$/u;
const MIME_TYPE = /^[\w.+-]+\/[\w.+-]+$/u;

const isAscii = (text: string) => /^[\u0020-\u007E]*$/u.test(text);

const clean = (what: string, value: string): string => {
  if (/[\r\n\0]/u.test(value)) {
    throw new UnbuildableError(`${what} may not contain a line break`);
  }
  return value;
};

/** Split a list of addresses at commas outside quotes and angle brackets. */
export const splitAddresses = (list: string): string[] => {
  const out: string[] = [];
  let current = "";
  let inQuotes = false;
  let angled = false;
  for (const char of list) {
    if (char === '"') {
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
  isAscii(text) && text.length <= 76
    ? text
    : encodedWords(text).join(`${CRLF} `);

const formatAddress = ({ name, email }: Address): string => {
  if (name === null) {
    return email;
  }
  clean("A name", name);
  if (!isAscii(name)) {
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

const filePart = (file: OutgoingFile): string => {
  const filename = clean("A file name", file.filename);
  if (!MIME_TYPE.test(file.mime_type)) {
    throw new UnbuildableError(`${file.mime_type} is not a MIME type`);
  }
  const plain = isAscii(filename);
  const name = plain
    ? quoted(filename)
    : `"${encodedWords(filename).join("")}"`;
  const disposition = plain
    ? `attachment; filename=${quoted(filename)}`
    : `attachment;${CRLF} filename*=UTF-8''${encodeURIComponent(filename).replaceAll(/['()*]/gu, (char) => `%${char.codePointAt(0)?.toString(16).toUpperCase() ?? ""}`)}`;
  return [
    `Content-Type: ${file.mime_type}; name=${name}`,
    `Content-Disposition: ${disposition}`,
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(file.bytes),
  ].join(CRLF);
};

const multipart = (
  subtype: "alternative" | "mixed",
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
const newBoundary = () => `=_${randomBytes(12).toString("hex")}`;

/** The message, as text with CRLF line ends. `boundary` is for tests. */
export const compose = (
  message: Outgoing,
  boundary: () => string = newBoundary
): string => {
  const subject = clean("The subject", message.subject);
  for (const each of [...message.to, ...message.cc, ...message.bcc]) {
    clean("An address", each.email);
  }
  const text = textPart("plain", message.text);
  const body =
    message.html === undefined
      ? text
      : multipart(
          "alternative",
          [text, textPart("html", message.html)],
          boundary()
        );
  const content =
    message.attachments.length === 0
      ? body
      : multipart(
          "mixed",
          [body, ...message.attachments.map(filePart)],
          boundary()
        );
  const replyTo = message.in_reply_to;
  const headers = [
    ...(message.from === undefined
      ? []
      : addressHeader("From", [message.from])),
    ...addressHeader("To", message.to),
    ...addressHeader("Cc", message.cc),
    ...addressHeader("Bcc", message.bcc),
    `Subject: ${headerText(subject)}`,
    ...(replyTo === undefined
      ? []
      : [`In-Reply-To: ${clean("In-Reply-To", replyTo)}`]),
    ...(message.references === undefined || message.references.length === 0
      ? []
      : [
          `References: ${message.references.map((id) => clean("References", id)).join(`${CRLF} `)}`,
        ]),
    "MIME-Version: 1.0",
  ];
  return `${headers.join(CRLF)}${CRLF}${content}`;
};
