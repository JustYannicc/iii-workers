// Whether one XML part of an Excel workbook can reach an address: through a formula, through a
// relationship that is opened by itself, or through an address written where a picture's goes.
// Readers differ in how much they forgive, so what only a careless one would follow is a no too.
import { Effect } from "effect";
import { staysInside } from "google-suite/formulas";
import { SaxesParser } from "saxes";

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
/** A sign written by its number, which some readers turn back into the sign. */
const ESCAPED = /_x[0-9a-f]{4}_/iu;
/** A cell of another workbook, `[1]Sheet1!A1`, or of another program, `cmd|'/c calc'!A0`. */
const ELSEWHERE = /\[[^[\]]+\](?:[\p{L}\p{N}_.]*|[^']*')!|\|[^"]*!/u;

const formulaIsPlain = (text: string) =>
  text.trim() === "" ||
  (!ESCAPED.test(text) &&
    !ELSEWHERE.test(text) &&
    staysInside(`=${text.replaceAll(NEWER, "")}`));

const localName = (name: string) =>
  name.slice(name.indexOf(":") + 1).toLowerCase();

/** A place inside the workbook: no scheme, no other host, nothing escaped. */
const INSIDE = /^(?!.*\/\/)[#\w./ -]*$/u;
/** Attributes a picture or an included file is named in. */
const ADDRESS_ATTRIBUTE = /^(?:althref|href|src)$/u;

const XML_NAME = /\.(?:xml|rels|vml)$/iu;
type Attributes = Readonly<Record<string, string>>;

const RELATION = new Set(["Id", "Target", "TargetMode", "Type"]);
const isNamespace = (key: string) =>
  key === "xmlns" || key.startsWith("xmlns:");

/** A hyperlink waits for a click; anything else a relationship names is opened by itself. */
const isHyperlink = ({ Type = "" }: Attributes) => Type.endsWith("/hyperlink");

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
    isHyperlink(attributes) ||
    (TargetMode === "Internal" &&
      INSIDE.test(Target) &&
      // What is no XML is never read as cells.
      (XML_NAME.test(Target) ||
        /\/(?:image|printerSettings|thumbnail)$/u.test(Type)))
  );
};

/** `[Content_Types].xml` says how a part is read, whatever its name. */
const contentTypeIsPlain = (attributes: Attributes) => {
  const { ContentType = "", Extension, PartName } = attributes;
  return (
    XML_NAME.test(PartName ?? `.${Extension ?? ""}`) ||
    /^image\/|\.printerSettings$/u.test(ContentType)
  );
};

const elementIsPlain = (
  name: string,
  attributes: Attributes,
  links: ReadonlySet<string>
) => {
  const element = localName(name);
  if (element === "relationship" && !relationIsPlain(attributes)) {
    return false;
  }
  if (
    (element === "default" || element === "override") &&
    !contentTypeIsPlain(attributes)
  ) {
    return false;
  }
  return (
    // A data query, kept as text no reader of cells opens.
    element !== "datamashup" &&
    Object.entries(attributes).every(([key, value]) => {
      const own = localName(key);
      return (
        (!FORMULA_ATTRIBUTE.test(own) || formulaIsPlain(value)) &&
        (!ADDRESS_ATTRIBUTE.test(own) || INSIDE.test(value)) &&
        // Only what is clicked may use a hyperlink's id: a picture that does is fetched.
        (element === "relationship" ||
          /^(?:hyperlink|hlink.*)$/u.test(element) ||
          !links.has(value.trim()))
      );
    })
  );
};

/** A formula being read, and whether another element held it. */
interface Formula {
  readonly name: string;
  text: string;
  holds: boolean;
}

/** Read at once: a few milliseconds' worth, so that the worker's other calls go on in between. */
const AT_ONCE = 64 * 1024;

/**
 * Whether every formula in one part stays in the workbook and nothing in it is fetched. `links`
 * are the ids of its hyperlinks, which the part of its relationships answered with. Fails on what
 * is no XML.
 */
export const readPart = Effect.fn("google-drive.readWorkbookPart")(
  function* readPart(xml: string, links: ReadonlySet<string> = new Set()) {
    const found = { plain: true };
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
    parser.on("processinginstruction", () => {
      found.plain = false;
    });
    parser.on("opentag", ({ attributes, name }) => {
      found.plain &&= elementIsPlain(name, attributes, links);
      if (localName(name) === "relationship" && isHyperlink(attributes)) {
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
        formulas.push({ holds: false, name, text: "" });
      }
    });
    const text = (more: string) => {
      const formula = formulas.at(-1);
      if (formula !== undefined) {
        formula.text += more;
      }
    };
    parser.on("text", text);
    parser.on("cdata", text);
    parser.on("closetag", ({ name }) => {
      const formula = formulas.at(-1);
      if (formula?.name === name) {
        formulas.pop();
        found.plain &&= formula.holds
          ? formula.text.trim() === ""
          : formulaIsPlain(formula.text);
      }
    });
    for (let at = 0; found.plain && at < xml.length; at += AT_ONCE) {
      yield* Effect.try(() => parser.write(xml.slice(at, at + AT_ONCE)));
      yield* Effect.yieldNow;
    }
    if (found.plain) {
      yield* Effect.try(() => parser.close());
    }
    return { hyperlinks, plain: found.plain };
  }
);
