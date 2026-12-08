// vCard content lines (RFC 2426 section 4, RFC 6350 section 3.3) read into cards of properties:
// lines unfolded, parameters split outside quotes, vCard 2.1's bare parameters (TEL;CELL) and
// quoted-printable values understood, escaped values split and unescaped.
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

const linesOf = (text: string) => {
  const lines: string[] = [];
  for (const line of (text.startsWith(BOM) ? text.slice(1) : text).split(
    /\r\n|\r|\n/u
  )) {
    const last = lines.at(-1);
    if (last !== undefined && softBreak(last)) {
      lines[lines.length - 1] = `${last.slice(0, -1)}${line}`;
    } else if (last !== undefined && /^[ \t]/u.test(line)) {
      lines[lines.length - 1] = `${last}${line.slice(1)}`;
    } else {
      lines.push(line);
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
    const values = (equals === -1 ? param : param.slice(equals + 1))
      .replaceAll('"', "")
      .split(",");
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

const propertyOf = (line: string): Property | undefined => {
  const [head = "", ...rest] = splitOutside(line, ":");
  if (rest.length === 0) {
    return undefined;
  }
  const [qualified = "", ...rawParams] = splitOutside(head, ";");
  const dot = qualified.lastIndexOf(".");
  const params = paramsOf(rawParams);
  const raw = rest.join(":");
  const encoding = params.get("ENCODING")?.[0]?.toUpperCase();
  const charset = params.get("CHARSET")?.[0] ?? "utf-8";
  return {
    group: dot === -1 ? undefined : qualified.slice(0, dot).toLowerCase(),
    name: qualified.slice(dot + 1).toUpperCase(),
    params,
    value:
      encoding === "QUOTED-PRINTABLE" ? quotedPrintable(raw, charset) : raw,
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
