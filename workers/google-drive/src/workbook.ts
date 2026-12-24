// Whether an Excel workbook made a Google Sheet can send what is in it to an address. A workbook is
// a zip of XML, and a formula is the text of an element, so each one can be read and put through
// the check a typed formula gets. What is not known to be harmless counts as a no.
//
// Two programs can read one zip differently: a file named twice, or one only its own header knows.
// So the bytes given are never the ones sent on: `plainWorkbook` answers a new zip of the parts it
// looked at. XML is read to its end, a picture has to begin as one, and a printer's settings, which
// nobody here can read, go out empty.
import { Effect, Option } from "effect";

import { isKnownPart, rootOf, XML_NAME } from "./workbook-kinds.ts";
import { readPart } from "./workbook-part.ts";
import { unzip, zip } from "./zip.ts";
import type { Part } from "./zip.ts";

export const EXCEL =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** All of it unpacked. A real workbook of the 5 MB an upload takes is a few times its size. */
const MOST_UNPACKED = 32 * 1024 * 1024;
const MOST_PARTS = 2000;

/** `_rels/sheet1.xml.rels` holds the relationships of `sheet1.xml`. */
const RELATIONS = /_rels\/(?<part>[^/]*)\.rels$/iu;

const isFolder = (name: string, size: number) =>
  name.endsWith("/") && size === 0;

/** How each kind of picture begins, in hex: `.` stands for any digit. */
const PICTURES: readonly (readonly [RegExp, RegExp])[] = [
  [/\.png$/u, /^89504e470d0a1a0a/u],
  [/\.jpe?g$/u, /^ffd8ff/u],
  [/\.gif$/u, /^47494638(?:37|39)61.{8}/u],
  [/\.bmp$/u, /^424d.{8}00000000/u],
  [/\.tiff?$/u, /^(?:49492a00|4d4d002a)/u],
  [/\.emf$/u, /^01000000.{72}20454d46/u],
  [/\.wmf$/u, /^(?:d7cdc69a|0[12]000900)/u],
];
const isPicture = (name: string, bytes: Uint8Array) => {
  const start = Buffer.from(bytes.subarray(0, 64)).toString("hex");
  return PICTURES.some(
    ([kind, begins]) => kind.test(name) && begins.test(start)
  );
};

/** Whether every part is known, none is there twice, and all of them together are not too much. */
const isWorkbook = (
  list: readonly { readonly name: string; readonly size: number }[]
) => {
  const names = new Set(list.map(({ name }) => name.toLowerCase()));
  let size = 0;
  for (const each of list) {
    size += each.size;
  }
  return (
    names.size === list.length &&
    list.length <= MOST_PARTS &&
    size <= MOST_UNPACKED &&
    names.has("xl/workbook.xml") &&
    [...names].every(isKnownPart)
  );
};

/**
 * The workbook as a new file of the same parts when nothing in it can reach an address; undefined
 * when something can, or when it cannot be read to its end.
 */
export const plainWorkbook = (base64: string) =>
  Effect.gen(function* plainWorkbookOf() {
    // Folders have a line of their own in some zips, and nothing in them.
    const parts = yield* unzip(Buffer.from(base64, "base64"), (list) =>
      isWorkbook(list.filter(({ name, size }) => !isFolder(name, size)))
    );
    if (parts === undefined) {
      return;
    }
    const utf8 = new TextDecoder("utf-8", { fatal: true });
    const links = new Map<string, ReadonlySet<string>>();
    const read: Part[] = [];
    // Relationships first: they say which ids of the part beside them are hyperlinks.
    for (const { bytes, name } of [
      ...parts.filter((each) => RELATIONS.test(each.name)),
      ...parts.filter((each) => !RELATIONS.test(each.name)),
    ]) {
      const lower = name.toLowerCase();
      if (isFolder(name, bytes.length)) {
        continue;
      }
      if (XML_NAME.test(name)) {
        const xml = yield* Effect.try(() => utf8.decode(bytes));
        const { hyperlinks, plain } = yield* readPart(xml, {
          links: links.get(lower),
          root: rootOf(lower),
        });
        if (!plain) {
          return;
        }
        links.set(lower.replace(RELATIONS, "$<part>"), hyperlinks);
        read.push({ bytes, name });
      } else if (lower.endsWith(".bin")) {
        read.push({ bytes: new Uint8Array(), name });
      } else if (isPicture(lower, bytes)) {
        read.push({ bytes, name });
      } else {
        return;
      }
    }
    return (yield* zip(read)).toString("base64");
  }).pipe(
    // Not a zip, not whole, or not XML: nobody has read it.
    Effect.option,
    Effect.map(Option.getOrUndefined)
  );
