// Whether an Excel workbook made a Google Sheet can send what is in it to an address. A workbook is
// a zip of XML, and a formula is the text of an element, so each one can be read and put through
// the check a typed formula gets. What is not known to be harmless counts as a no.
//
// Two programs can read one zip differently: a file named twice, or one only its own header knows.
// So the bytes given are never the ones sent on: `plainWorkbook` answers a new zip of the parts it
// looked at. XML is read to its end, a picture has to begin as one, and a printer's settings, which
// nobody here can read, go out empty.
import { Effect, Option } from "effect";
import { unzipSync, zipSync } from "fflate";
import type { UnzipFileInfo } from "fflate";

import { readPart } from "./workbook-part.ts";

export const EXCEL =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** All of it unpacked. A real workbook of the 5 MB an upload takes is a few times its size. */
const MOST_UNPACKED = 32 * 1024 * 1024;
const MOST_PARTS = 2000;

/**
 * The parts of a workbook that hold cells, their looks, tables, charts, pictures and notes, and
 * what Office notes of the file itself. Left out, and so a no: macros, data connections and
 * queries, links to other workbooks, pictures from an address (richData), pivot tables' stored
 * sources, embedded files and add-ins.
 */
const KNOWN_PARTS = [
  /^\[content_types\]\.xml$/u,
  /^_rels\/\.rels$/u,
  /^docprops\/(?:(?:app|core|custom)\.xml|thumbnail\.jpeg)$/u,
  /^docmetadata\/labelinfo\.xml$/u,
  /^customxml\/(?:_rels\/)?item(?:props)?\d*\.xml(?:\.rels)?$/u,
  /^xl\/featurepropertybag\/featurepropertybag\.xml$/u,
  /^xl\/(?:workbook|styles|sharedstrings|calcchain|metadata)\.xml$/u,
  /^xl\/_rels\/workbook\.xml\.rels$/u,
  /^xl\/theme\/theme\d*\.xml$/u,
  /^xl\/(?:worksheets|chartsheets)\/(?:_rels\/)?sheet\d*\.xml(?:\.rels)?$/u,
  /^xl\/tables\/table\d*\.xml$/u,
  /^xl\/drawings\/(?:_rels\/)?(?:drawing|vmldrawing|commentsdrawing)\d*\.(?:xml|vml)(?:\.rels)?$/u,
  /^xl\/charts\/(?:_rels\/)?(?:chart|style|colors)\d*\.xml(?:\.rels)?$/u,
  /^xl\/(?:comments\d*|comments\/comment\d*)\.xml$/u,
  /^xl\/(?:threadedcomments|persons)\/[a-z]+\d*\.xml$/u,
  /^xl\/media\/[a-z]+\d*\.(?:png|jpe?g|gif|bmp|emf|wmf|tiff?)$/u,
  /^xl\/printersettings\/printersettings\d*\.bin$/u,
];
const XML = /\.(?:xml|rels|vml)$/u;
/** `_rels/sheet1.xml.rels` holds the relationships of `sheet1.xml`. */
const RELATIONS = /_rels\/(?<part>[^/]*)\.rels$/iu;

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

/** The workbook's parts, or undefined when it holds one that is not known, or too much. */
const partsOf = (bytes: Uint8Array) => {
  const seen = new Set<string>();
  let size = 0;
  let known = true;
  const parts = unzipSync(bytes, {
    filter: ({ name, originalSize, size: packed }: UnzipFileInfo) => {
      if (name.endsWith("/")) {
        return false;
      }
      const lower = name.toLowerCase();
      // Each is only what the zip says of itself.
      size += Math.max(originalSize, packed);
      known &&=
        !seen.has(lower) &&
        seen.size < MOST_PARTS &&
        size <= MOST_UNPACKED &&
        KNOWN_PARTS.some((part) => part.test(lower));
      seen.add(lower);
      return known;
    },
  });
  let unpacked = 0;
  for (const { length } of Object.values(parts)) {
    unpacked += length;
  }
  return known && unpacked <= MOST_UNPACKED && seen.has("xl/workbook.xml")
    ? parts
    : undefined;
};

/**
 * The workbook as a new file of the same parts when nothing in it can reach an address; undefined
 * when something can, or when it cannot be read to its end.
 */
export const plainWorkbook = (base64: string) =>
  Effect.gen(function* plainWorkbookOf() {
    const parts = yield* Effect.try(() =>
      partsOf(Buffer.from(base64, "base64"))
    );
    if (parts === undefined) {
      return;
    }
    const utf8 = new TextDecoder("utf-8", { fatal: true });
    const names = Object.keys(parts);
    const links = new Map<string, ReadonlySet<string>>();
    // Relationships first: they say which ids of the part beside them are hyperlinks.
    for (const name of [
      ...names.filter((each) => RELATIONS.test(each)),
      ...names.filter((each) => !RELATIONS.test(each)),
    ]) {
      const lower = name.toLowerCase();
      const bytes = parts[name] ?? new Uint8Array();
      if (lower.endsWith(".bin")) {
        parts[name] = new Uint8Array();
      } else if (XML.test(lower)) {
        const xml = yield* Effect.try(() => utf8.decode(bytes));
        const { hyperlinks, plain } = yield* readPart(xml, links.get(lower));
        if (!plain) {
          return;
        }
        links.set(lower.replace(RELATIONS, "$<part>"), hyperlinks);
      } else if (!isPicture(lower, bytes)) {
        return;
      }
    }
    return Buffer.from(zipSync(parts, { level: 3 })).toString("base64");
  }).pipe(
    // Not a zip, not whole, or not XML: nobody has read it.
    Effect.option,
    Effect.map(Option.getOrUndefined)
  );
