// vCard content lines (RFC 2426 section 4, RFC 6350 section 3.3) read into cards of properties:
// lines unfolded, parameters split outside quotes, vCard 2.1's bare parameters (TEL;CELL) and
// quoted-printable values and base64 text understood, escaped values split and unescaped.
import { BOM } from "./shared.ts";

export interface Property {
  readonly group: string | undefined;
  readonly name: string;
  readonly params: ReadonlyMap<string, readonly string[]>;
  readonly value: string;
}

// A quoted-printable line ending in "=" goes on on the next line (vCard 2.1).
const softBreak = (line: string) => {
  const colon = line.indexOf(":");
  return (
    line.endsWith("=") &&
    colon > 0 &&
    /QUOTED-PRINTABLE/iu.test(line.slice(0, colon))
  );
};

// Joins a line to the one before it, saying whether it did. vCard 2.1 folds as RFC 822 does, so the
// space starting a continuation is part of the value; 3.0 and 4.0 drop it.
const joinedOnto = (lines: string[], line: string, legacy: boolean) => {
  const last = lines.at(-1);
  const folded = /^[ \t]/u.test(line);
  if (last === undefined || (!folded && !softBreak(last))) {
    return false;
  }
  lines[lines.length - 1] = softBreak(last)
    ? `${last.slice(0, -1)}${line}`
    : `${last}${legacy ? line : line.slice(1)}`;
  return true;
};

const linesOf = (text: string) => {
  const lines: string[] = [];
  let legacy = false;
  const source = text.startsWith(BOM) ? text.slice(1) : text;
  for (const line of source.split(/\r\n|\r|\n/u)) {
    if (!joinedOnto(lines, line, legacy)) {
      lines.push(line);
      // A card's VERSION comes before anything folded; a new card starts over.
      legacy =
        /^VERSION:2\.1\s*$/iu.test(line) ||
        (legacy && !/^BEGIN:VCARD/iu.test(line));
    }
  }
  return lines.filter((line) => line.trim() !== "");
};

/** Splits on a separator outside double quotes, as parameter values may be quoted. */
const splitOutside = (text: string, separator: string) => {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of text) {
    if (char === '"') {
      quoted = !quoted;
    }
    if (char === separator && !quoted) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
};

const ENCODINGS = new Set(["QUOTED-PRINTABLE", "BASE64", "B", "8BIT", "7BIT"]);

const paramsOf = (raw: readonly string[]) => {
  const params = new Map<string, string[]>();
  for (const param of raw) {
    const equals = param.indexOf("=");
    // vCard 2.1 writes a bare type (TEL;CELL) or a bare encoding (;QUOTED-PRINTABLE).
    const bareKey = ENCODINGS.has(param.toUpperCase()) ? "ENCODING" : "TYPE";
    const key = equals === -1 ? bareKey : param.slice(0, equals).toUpperCase();
    // A quoted value is one value, commas and all (X-SERVICE-TYPE="a,b"), except that TYPE="work,cell"
    // lists types, as vCard 4.0 writers do.
    const values = splitOutside(
      equals === -1 ? param : param.slice(equals + 1),
      ","
    )
      .map((value) => value.replaceAll('"', ""))
      .flatMap((value) => (key === "TYPE" ? value.split(",") : [value]));
    params.set(key, [...(params.get(key) ?? []), ...values]);
  }
  return params;
};

const decoderFor = (charset: string) => {
  try {
    return new TextDecoder(charset);
  } catch {
    return new TextDecoder();
  }
};

// Runs of =XX are decoded together, since one character may take several bytes.
const quotedPrintable = (text: string, charset: string) => {
  const decoder = decoderFor(charset);
  return text.replaceAll(/(?:=[0-9A-F]{2})+/giu, (run) =>
    decoder.decode(
      Uint8Array.from(run.slice(1).split("="), (hex) =>
        Number.parseInt(hex, 16)
      )
    )
  );
};

// Binary values (a photo, a key) are not read, so not decoded either.
const BINARY = new Set(["PHOTO", "LOGO", "SOUND", "KEY"]);

const decoded = (
  raw: string,
  name: string,
  params: ReadonlyMap<string, readonly string[]>
) => {
  const encoding = params.get("ENCODING")?.[0]?.toUpperCase();
  const charset = params.get("CHARSET")?.[0] ?? "utf-8";
  if (encoding === "QUOTED-PRINTABLE") {
    return quotedPrintable(raw, charset);
  }
  if ((encoding === "B" || encoding === "BASE64") && !BINARY.has(name)) {
    return decoderFor(charset).decode(Buffer.from(raw, "base64"));
  }
  return raw;
};

const propertyOf = (line: string): Property | undefined => {
  const [head = "", ...rest] = splitOutside(line, ":");
  if (rest.length === 0) {
    return undefined;
  }
  const [qualified = "", ...rawParams] = splitOutside(head, ";");
  const dot = qualified.lastIndexOf(".");
  const params = paramsOf(rawParams);
  const name = qualified.slice(dot + 1).toUpperCase();
  return {
    group: dot === -1 ? undefined : qualified.slice(0, dot).toLowerCase(),
    name,
    params,
    value: decoded(rest.join(":"), name, params),
  };
};

const isMarker = (property: Property, name: string) =>
  property.name === name && property.value.trim().toUpperCase() === "VCARD";

/** The cards of a vCard file, each its properties; text outside BEGIN and END is left out. */
export const cardsOf = (text: string) => {
  const cards: Property[][] = [];
  let current: Property[] | undefined;
  for (const property of linesOf(text).flatMap(
    (line) => propertyOf(line) ?? []
  )) {
    if (isMarker(property, "BEGIN")) {
      current = [];
      cards.push(current);
    } else if (isMarker(property, "END")) {
      current = undefined;
    } else {
      current?.push(property);
    }
  }
  return cards;
};

const UNESCAPED: ReadonlyMap<string, string> = new Map([
  ["n", "\n"],
  ["N", "\n"],
]);

/** A value's text: \\n is a line break, any other escaped character stands for itself. */
export const unescaped = (text: string) =>
  text.replaceAll(
    /\\(?<char>.)/gu,
    (_, char: string) => UNESCAPED.get(char) ?? char
  );

/** A structured or list value's parts, split where the separator is not escaped. */
export const partsOf = (value: string, separator: string) => {
  const parts: string[] = [];
  let current = "";
  let escape = false;
  for (const char of value) {
    if (escape) {
      current += `\\${char}`;
      escape = false;
    } else if (char === "\\") {
      escape = true;
    } else if (char === separator) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map(unescaped);
};
