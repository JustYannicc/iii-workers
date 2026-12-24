// Whether an Excel workbook made a Google Sheet can send what is in it to an address. A workbook is
// a zip of XML, and a formula is the text of an element, so each one can be read and put through
// the check a typed formula gets. What is not known to be harmless counts as a no.
//
// Two programs can read one zip differently: a file named twice, or one only its own header knows.
// So the bytes given are never the ones sent on: `plainWorkbook` answers a new zip of exactly the
// parts it read.
import { unzipSync, zipSync } from "fflate";
import type { UnzipFileInfo } from "fflate";
import { staysInside } from "google-suite/formulas";
import { SaxesParser } from "saxes";

export const EXCEL =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** All of it unpacked. A real workbook of the 5 MB an upload takes is a few times its size. */
const MOST_UNPACKED = 32 * 1024 * 1024;
const MOST_PARTS = 2000;

/**
 * The parts of a workbook that hold cells, their looks, tables, charts, pictures and notes. Left
 * out, and so a no: macros, data connections and queries, links to other workbooks, pictures from an address
 * (richData), pivot tables' stored sources, embedded files and add-ins.
 */
const KNOWN_PARTS = [
  /^\[content_types\]\.xml$/u,
  /^_rels\/\.rels$/u,
  /^docprops\/(?:app|core|custom)\.xml$/u,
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
const ENCODING = /^\s*<\?xml[^>]*encoding=["'](?<name>[^"']*)["']/u;
const XML = /\.(?:xml|rels|vml)$/u;

/**
 * The elements whose text Excel reads as a formula: a cell's and a chart's `f`, a rule's
 * `formula`, `formula1` and `formula2`, a table's column formulas, a drawing's `fmlaLink` and
 * others, and a name's `definedName`.
 */
const FORMULA_ELEMENT = /^f$|formula|^fmla|^definedname$/iu;
/** Attributes that hold one: a picture's `macro` or a text box's `textlink`. */
const FORMULA_ATTRIBUTE = /^(?:macro|textlink)$|^fmla/iu;
/** Excel's mark before a function newer than the file format; the function is the same. */
const NEWER = /_xlfn\.|_xlws\./giu;

const formulaIsPlain = (text: string) =>
  text.trim() === "" || staysInside(`=${text.replaceAll(NEWER, "")}`);

const localName = (name: string) => name.slice(name.indexOf(":") + 1);

/** A link to somewhere else that is opened by itself. A hyperlink waits for a click. */
const opensOutside = (attributes: Readonly<Record<string, string>>) => {
  const named = new Map(
    Object.entries(attributes).map(([key, value]) => [
      localName(key).toLowerCase(),
      value,
    ])
  );
  return (
    named.get("targetmode")?.toLowerCase() === "external" &&
    named.get("type")?.endsWith("/hyperlink") !== true
  );
};

/** Whether every formula in one XML part stays in the sheet, and nothing in it is fetched. */
const partIsPlain = (xml: string): boolean => {
  let plain = true;
  let formula: string | undefined;
  let depth = 0;
  const parser = new SaxesParser();
  parser.on("error", (error) => {
    throw error;
  });
  // Entities can put text together out of sight of whoever reads the elements.
  parser.on("doctype", () => {
    plain = false;
  });
  parser.on("opentag", ({ attributes, name }) => {
    if (opensOutside(attributes)) {
      plain = false;
    }
    for (const [key, value] of Object.entries(attributes)) {
      if (FORMULA_ATTRIBUTE.test(localName(key)) && !formulaIsPlain(value)) {
        plain = false;
      }
    }
    if (formula !== undefined) {
      depth += 1;
    } else if (FORMULA_ELEMENT.test(localName(name))) {
      formula = "";
      depth = 0;
    }
  });
  const text = (more: string) => {
    if (formula !== undefined) {
      formula += more;
    }
  };
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("closetag", () => {
    if (formula === undefined) {
      return;
    }
    if (depth > 0) {
      depth -= 1;
      return;
    }
    plain &&= formulaIsPlain(formula);
    formula = undefined;
  });
  parser.write(xml).close();
  return plain;
};

/** The workbook's parts, or undefined when it holds one that is not known, or too much. */
const partsOf = (bytes: Uint8Array) => {
  const seen = new Set<string>();
  let size = 0;
  let known = true;
  const parts = unzipSync(bytes, {
    filter: ({ name, originalSize }: UnzipFileInfo) => {
      if (name.endsWith("/")) {
        return false;
      }
      const lower = name.toLowerCase();
      size += originalSize;
      known &&=
        !seen.has(lower) &&
        seen.size < MOST_PARTS &&
        size <= MOST_UNPACKED &&
        KNOWN_PARTS.some((part) => part.test(lower));
      seen.add(lower);
      return known;
    },
  });
  return known && seen.has("xl/workbook.xml") ? parts : undefined;
};

/**
 * The workbook as a new file of the same parts when nothing in it can reach an address; undefined
 * when something can, or when it cannot be read to its end.
 */
export const plainWorkbook = (base64: string): string | undefined => {
  try {
    const parts = partsOf(Buffer.from(base64, "base64"));
    if (parts === undefined) {
      return undefined;
    }
    const utf8 = new TextDecoder("utf-8", { fatal: true });
    for (const [name, bytes] of Object.entries(parts)) {
      if (XML.test(name.toLowerCase())) {
        const xml = utf8.decode(bytes);
        // Another encoding named inside would have a reader take other letters from the same bytes.
        const named = ENCODING.exec(xml)?.groups?.name;
        if (
          (named !== undefined && named.toLowerCase() !== "utf-8") ||
          !partIsPlain(xml)
        ) {
          return undefined;
        }
      }
    }
    return Buffer.from(zipSync(parts, { level: 6 })).toString("base64");
  } catch {
    // Not a zip, not whole, or not XML: nobody has read it.
    return undefined;
  }
};
