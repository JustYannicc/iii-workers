// What a whole message (RFC 5322, base64) says of itself, for the line a person approves: its
// headers and how its text begins. It reads only the start, needs no Node, and never fails: what
// it cannot read is missing, and the line says so.

/** How much of the encoded message is read: 48 KB, enough for the headers and some text. */
const START = 65_536;

const bytesOf = (binary: string) =>
  Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0);

const decode = (binary: string, charset: string) => {
  try {
    return new TextDecoder(charset).decode(bytesOf(binary));
  } catch {
    return new TextDecoder().decode(bytesOf(binary));
  }
};

const fromBase64 = (text: string) => {
  const clean = text.replaceAll(/[^A-Za-z0-9+/]/gu, "");
  // One character left over holds no whole byte, and atob takes none such.
  return atob(clean.length % 4 === 1 ? clean.slice(0, -1) : clean);
};

export const fromQuoted = (text: string) =>
  text
    .replaceAll(/[=]\r?\n/gu, "")
    .replaceAll(/[=](?<hex>[0-9A-Fa-f]{2})/gu, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    );

/** A text with its encoded words (RFC 2047) decoded, and everything else as it is. */
const decodedWords = (text: string) =>
  text
    .replaceAll(/\?=\s+=\?/gu, "?==?")
    .replaceAll(
      /[=]\?(?<charset>[^?]+)\?(?<how>[bq])\?(?<text>[^?]*)\?=/giu,
      (_, charset: string, how: string, words: string) =>
        decode(
          how.toLowerCase() === "b"
            ? fromBase64(words)
            : fromQuoted(words.replaceAll("_", " ")),
          charset
        )
    );

/**
 * A name or a subject of another mail as people read it, whether Gmail hands it on decoded or not: on
 * one line, whatever an encoded word holds.
 */
export const answeredText = (text: string) =>
  decodedWords(text).replaceAll(/\p{Cc}+/gu, " ");

/** A header as people read it, from its bytes. */
const readable = (value: string) => decodedWords(decode(value, "utf-8"));

const split = (part: string) => {
  const at = /\r?\n\r?\n/u.exec(part);
  const head = at === null ? part : part.slice(0, at.index);
  const lines = head.replaceAll(/\r?\n[ \t]+/gu, " ").split(/\r?\n/u);
  return {
    body: at === null ? "" : part.slice(at.index + at[0].length),
    /** Every header of that name, since a program may show any of them. */
    header: (name: string) => {
      const found = lines.flatMap((line) => {
        const colon = line.indexOf(":");
        return line.slice(0, colon).trim().toLowerCase() === name
          ? [readable(line.slice(colon + 1).trim())]
          : [];
      });
      return found.length === 0 ? null : found.join(", ");
    },
  };
};

// Parts nested deeper than this are no real message.
const MOST_DEPTH = 8;

const textIn = (part: string, depth = 0): string => {
  const { body, header } = split(part);
  const type = header("content-type") ?? "text/plain";
  if (/^multipart\//iu.test(type)) {
    const boundary = /boundary="?(?<name>[^";]+)/iu.exec(type)?.groups?.name;
    const first =
      boundary === undefined ? undefined : body.split(`--${boundary}`)[1];
    return first === undefined || depth >= MOST_DEPTH
      ? ""
      : textIn(first.replace(/^\r?\n/u, ""), depth + 1);
  }
  if (!/^text\//iu.test(type)) {
    return "";
  }
  const how = (header("content-transfer-encoding") ?? "").toLowerCase();
  const charset = /charset="?(?<name>[^";\s]+)/iu.exec(type)?.groups?.name;
  const plain = { base64: fromBase64, "quoted-printable": fromQuoted };
  const read =
    how === "base64" || how === "quoted-printable" ? plain[how](body) : body;
  return decode(read, charset ?? "utf-8").trim();
};

/** The message's own headers, how its text begins, and its size in bytes. */
export const headOf = (raw: string) => {
  const data = raw
    .replaceAll(/\s/gu, "")
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    // From its own start alone, or a long run of them elsewhere would be read again and again.
    .replace(/(?<!=)[=]+$/u, "");
  const start = fromBase64(data.slice(0, START));
  const { header } = split(start);
  return {
    bytes: Math.floor((data.length * 3) / 4),
    date: header("date"),
    from: header("from"),
    subject: header("subject"),
    text: textIn(start),
    to: header("to"),
  };
};
