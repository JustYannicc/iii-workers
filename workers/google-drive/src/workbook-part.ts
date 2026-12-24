// Whether one XML part of an Excel workbook can reach an address: through a formula, through a
// relationship that is opened by itself, or through an address written where a picture's goes.
// Readers differ in how much they forgive, so what only a careless one would follow is a no too.
import { Effect } from "effect";
import { LONGEST_FORMULA, staysInside } from "google-suite/formulas";
import { SaxesParser } from "saxes";

import { HYPERLINKS, isKnownRelation, isKnownType } from "./workbook-kinds.ts";

/**
 * The elements whose text Excel reads as a formula: a cell's and a chart's `f`, a rule's
 * `formula`, `formula1` and `formula2`, a table's column formulas, a drawing's `fmlaLink` and
 * others, and a name's `definedName`.
 */
const FORMULA_ELEMENT = /^f$|formula(?!s$)|^fmla|^definedname$/iu;
/**
 * Attributes that hold one: a picture's `macro`, a text box's `textlink`, a form control's cells.
 */
const FORMULA_ATTRIBUTE =
  /^(?:formula|link|linkedcell|listfillrange|macro|textlink)$|^fmla/iu;
/** Excel's mark before a function newer than the file format; the function is the same. */
const NEWER = /_xlfn\.|_xlws\./giu;
/** A sign written by its number, which some readers turn back into the sign. */
const ESCAPED = /_x[0-9a-f]{4}_/iu;
/** Text, or the name of a tab in its quotes. */
const QUOTED = /"(?:[^"]|"")*"|'(?:[^']|'')*'/gu;
/** Signs no tab's name may have: it is another workbook's, or an address. */
const NO_TAB = /[[\]\\/]|^'[a-z]:/iu;
/** A cell of another workbook by its number, `[1]Sheet1!A1`, or by its name. */
const OTHER_BOOK = /\][^[\](){},;+\-*/^&=<>\s]*!/u;

/** Whether it names another workbook, or another program: `cmd|'/c calc'!A0`. */
const namesOthers = (formula: string) => {
  let isOther = false;
  const rest = formula.replaceAll(QUOTED, (quoted) => {
    isOther ||= quoted.startsWith("'") && NO_TAB.test(quoted);
    return quoted.slice(0, 1).repeat(2);
  });
  return isOther || rest.includes("|") || OTHER_BOOK.test(rest);
};

const formulaIsPlain = (text: string) =>
  text.trim() === "" ||
  (text.length <= LONGEST_FORMULA &&
    !ESCAPED.test(text) &&
    !namesOthers(text) &&
    staysInside(`=${text.replace(/^\s*=/u, "").replaceAll(NEWER, "")}`));

const localName = (name: string) =>
  name.slice(name.indexOf(":") + 1).toLowerCase();
/** No name has two prefixes, and readers differ in what is left of one that does. */
const isTwicePrefixed = (name: string) => /:.*:/u.test(name);

/** A place inside the workbook: no scheme, no other host, nothing escaped. */
const INSIDE = /^(?!.*\/\/)[#\w./ -]*$/u;
/** Attributes a picture or an included file is named in. */
const ADDRESS_ATTRIBUTE = /^(?:althref|href|src)$/u;

type Attributes = Readonly<Record<string, string>>;

const RELATION = new Set(["Id", "Target", "TargetMode", "Type"]);
const isNamespace = (key: string) =>
  key === "xmlns" || key.startsWith("xmlns:");

const relationIsPlain = (attributes: Attributes) => {
  const {
    Id = "",
    Target = "",
    TargetMode = "Internal",
    Type = "",
  } = attributes;
  // The same name with a prefix or in other letters: which of the two counts is each reader's own.
  if (
    !/^[\w.-]+$/u.test(Id) ||
    !Object.keys(attributes).every(
      (key) => RELATION.has(key) || isNamespace(key)
    ) ||
    !["External", "Internal"].includes(TargetMode)
  ) {
    return false;
  }
  return (
    // A hyperlink waits for a click; anything else a relationship names is opened by itself.
    HYPERLINKS.has(Type) ||
    (TargetMode === "Internal" &&
      INSIDE.test(Target) &&
      isKnownRelation(Type, Target))
  );
};

/** `[Content_Types].xml` says how a part is read, whatever its name. */
const contentTypeIsPlain = ({
  ContentType = "",
  Extension = "",
  PartName,
}: Attributes) => isKnownType(ContentType, PartName ?? `.${Extension}`);

interface Part {
  /** One of the old kind, in VML. */
  readonly isDrawing: boolean;
  readonly links: ReadonlySet<string>;
}

const attributeIsPlain = (
  element: string,
  [key, value]: readonly [string, string],
  { isDrawing, links }: Part
) => {
  const own = localName(key);
  const isFormula =
    FORMULA_ATTRIBUTE.test(own) ||
    // The ends of a colour scale and of a data bar.
    (element === "cfvo" && own === "val");
  return (
    !isTwicePrefixed(key) &&
    (!isFormula || formulaIsPlain(value)) &&
    (!ADDRESS_ATTRIBUTE.test(own) || INSIDE.test(value)) &&
    // An old drawing may be read as a page, in which more attributes than these can fetch. What a
    // picture shows, in words, is only read.
    (!isDrawing ||
      isNamespace(key) ||
      own === "alt" ||
      !value.includes("//")) &&
    // Where every other address in the part would start from.
    key !== "xml:base" &&
    // In a style's text a sign can be written by its number, or a word be cut by a note.
    (own !== "style" || !/url\s*\(|\\|\/\*/iu.test(value)) &&
    // Only what is clicked may use a hyperlink's id: a picture that does is fetched.
    (element === "relationship" ||
      /^(?:hyperlink|hlink.*)$/u.test(element) ||
      !links.has(value.trim()))
  );
};

const elementIsPlain = (name: string, attributes: Attributes, part: Part) => {
  const element = localName(name);
  if (
    isTwicePrefixed(name) ||
    (part.isDrawing && element === "style") ||
    (element === "relationship" && !relationIsPlain(attributes)) ||
    ((element === "default" || element === "override") &&
      !contentTypeIsPlain(attributes))
  ) {
    return false;
  }
  return (
    // A data query, kept as text no reader of cells opens.
    element !== "datamashup" &&
    Object.entries(attributes).every((attribute) =>
      attributeIsPlain(element, attribute, part)
    )
  );
};

/** A formula being read, and whether another element held it. */
interface Formula {
  readonly name: string;
  text: string;
  holds: boolean;
  /** Its text came as CDATA: nothing may follow. */
  isCdata: boolean;
}

/**
 * Deeper, or with more attributes, than any workbook's elements are. Each costs memory and time
 * before anything can be said of it, so the reading stops there.
 */
const DEEPEST = 100;
const MOST_ATTRIBUTES = 100;
class TooMuchError extends Error {
  override readonly name = "TooMuchError";
}

/** Read at once: some 25 milliseconds' worth, so that the worker's other calls go on in between. */
const AT_ONCE = 256 * 1024;
/**
 * So many of these without the start or end of an element, some 1 MB, are one text or value far
 * longer than a cell's 32,767 characters. The parser keeps such a one in many small pieces.
 */
const LONGEST_PIECES = 4;

/**
 * Whether every formula in one part stays in the workbook and nothing in it is fetched. `links`
 * are the ids of its hyperlinks, which the part of its relationships answered with, and `root` is
 * the element it has to begin with. Fails on what is no XML.
 */
export const readPart = Effect.fn("google-drive.readWorkbookPart")(
  function* readPart(
    xml: string,
    {
      links = new Set(),
      root,
    }: { links?: ReadonlySet<string> | undefined; root: string | undefined }
  ) {
    const found = { plain: true };
    let depth = 0;
    let attributesHere = 0;
    let piecesSince = 0;
    const part = { isDrawing: root === "xml", links };
    // What a formula's text is around any of these is each reader's own.
    const between = () => {
      piecesSince = 0;
      found.plain &&= formulas.length === 0;
    };
    const hyperlinks = new Set<string>();
    const formulas: Formula[] = [];
    const parser = new SaxesParser();
    parser.on("error", (error) => {
      throw error;
    });
    // Another encoding named inside would have a reader take other letters from the same bytes.
    parser.on("xmldecl", ({ encoding = "utf-8", version = "1.0" }) => {
      found.plain &&= encoding.toLowerCase() === "utf-8" && version === "1.0";
    });
    // Entities can put text together out of sight of whoever reads the elements, and an instruction
    // can name a file to fetch.
    parser.on("doctype", () => {
      found.plain = false;
    });
    parser.on("processinginstruction", ({ target }) => {
      between();
      // SharePoint's note of what kind of document its properties are of.
      found.plain &&= target === "mso-contentType";
    });
    parser.on("opentagstart", () => {
      attributesHere = 0;
      piecesSince = 0;
      depth += 1;
      if (depth > DEEPEST) {
        throw new TooMuchError("elements within elements");
      }
    });
    parser.on("attribute", () => {
      attributesHere += 1;
      if (attributesHere > MOST_ATTRIBUTES) {
        throw new TooMuchError("attributes on one element");
      }
    });
    parser.on("comment", between);
    parser.on("opentag", (tag) => {
      const { attributes, name } = tag;
      // The parser keeps an element until it ends, and each value in as many pieces as it had lines.
      tag.attributes = {};
      found.plain &&=
        elementIsPlain(name, attributes, part) &&
        (depth > 1 || root === undefined || localName(name) === root);
      if (
        localName(name) === "relationship" &&
        HYPERLINKS.has(attributes.Type ?? "")
      ) {
        hyperlinks.add(attributes.Id ?? "");
      }
      const outer = formulas.at(-1);
      // Readers differ in what an element inside a formula does to its text. The one Excel writes
      // is an `f` alone in a rule's own element.
      if (outer !== undefined) {
        found.plain &&=
          formulas.length === 1 &&
          !outer.holds &&
          localName(name) === "f" &&
          localName(outer.name) !== "f";
        outer.holds = true;
      }
      if (FORMULA_ELEMENT.test(localName(name))) {
        formulas.push({ holds: false, isCdata: false, name, text: "" });
      }
    });
    const text = (more: string) => {
      const formula = formulas.at(-1);
      if (formula !== undefined) {
        found.plain &&= !formula.isCdata;
        formula.text += more;
      }
    };
    parser.on("text", text);
    parser.on("cdata", (all) => {
      const formula = formulas.at(-1);
      if (formula !== undefined) {
        // Apache POI writes a long formula so, whole. In pieces, what the text is around them is
        // each reader's own.
        found.plain &&= formula.text === "" && !formula.holds;
        text(all);
        formula.isCdata = true;
      }
    });
    parser.on("closetag", ({ name }) => {
      depth -= 1;
      piecesSince = 0;
      const formula = formulas.at(-1);
      if (formula?.name === name) {
        formulas.pop();
        found.plain &&= formula.holds
          ? formula.text.trim() === ""
          : formulaIsPlain(formula.text);
      }
    });
    const read = (piece: string) => {
      piecesSince += 1;
      if (piecesSince > LONGEST_PIECES) {
        throw new TooMuchError("one text");
      }
      parser.write(piece);
    };
    for (let at = 0; found.plain && at < xml.length; at += AT_ONCE) {
      const piece = xml.slice(at, at + AT_ONCE);
      yield* Effect.try(() => {
        read(piece);
      });
      yield* Effect.yieldNow;
    }
    if (found.plain) {
      yield* Effect.try(() => parser.close());
    }
    return { hyperlinks, plain: found.plain };
  }
);
