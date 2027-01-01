// What a file is, whatever the catalogue calls it: several publishers file a zipped table as CSV.

const WEB_PAGE = /^\s*<(?:!doctype html|html)\b/iu;
const LOOKED_AT = 4096;
const FIRST_PRINTABLE = 0x20;
// Tab, line feed, vertical tab, form feed and carriage return: the control characters a table has.
const IN_TEXT = { from: 0x09, to: 0x0d };

const isControl = (char: string) => {
  const code = char.codePointAt(0) ?? FIRST_PRINTABLE;
  return code < FIRST_PRINTABLE && (code < IN_TEXT.from || code > IN_TEXT.to);
};

/** What a file that should be a table or JSON is instead; undefined when it can be one. */
export const notTextKind = (text: string): string | undefined => {
  const start = text.slice(0, LOOKED_AT);
  if (WEB_PAGE.test(start)) {
    return "a web page";
  }
  if (!Array.from(start, isControl).includes(true)) {
    return undefined;
  }
  return start.startsWith("PK")
    ? "a ZIP archive or an Excel file"
    : "a compressed or binary file";
};
