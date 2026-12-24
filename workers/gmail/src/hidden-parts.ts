// Whether a mail has a place for something only some mail programs show: a comment that Outlook
// reads, a template, a page in the page, an alternative beside the text and the HTML. What stands
// there is not read, since nobody could be sure to have read all of it, and the draft in Gmail does
// not show it either: such a mail is not sent here. It is looked for in the source as it is written
// and generously, so a mail that only looks as if it had one is refused too.
import { isAttachment, partsOf, typeOf } from "./body.ts";
import type { Part } from "./google.ts";

/** The document types mail begins with; anything else after <! is a comment to some program. */
const DOCTYPE =
  /<!doctype\s+html(?:\s+public\s+"[^"<>]*"(?:\s+"[^"<>]*")?)?\s*>/giu;

/**
 * Tags whose inside a program shows or not, as it knows them, or that can lead elsewhere than they
 * say: in an svg, another tag may change where a link leads. What is found is what is said.
 */
const TAGS =
  /<[\s/]*(?<tag>embed|frame|frameset|iframe|math|noembed|noframes|object|plaintext|select|svg|template|textarea|xmp)(?![a-z\d])/giu;

/** Tags whose text is not the mail's, with more than text in them, or in quotes of their own. */
const ASIDE =
  /<(?<tag>script|style|title)(?![a-z\d])(?:[^<>"']|"[^<>"]*"|'[^<>']*')*(?:<|"[^<>"]*[<>]|'[^<>']*[<>]|>[^<]*<(?!\/\k<tag>(?![a-z\d])))/giu;

const PLACES = [
  [/<!/u, "<! (a comment or a condition)"],
  // A browser takes these for comments too.
  [/<\?/u, "<?"],
  [/<\/[^a-z]/iu, "</ without a tag"],
  [/srcdoc\s*=/iu, "srcdoc"],
] as const;

/** More than anybody writes in one tag, and few enough to be read at once. */
const MOST_ATTRIBUTES = 1000;

/** Whether a tag has more attributes than that, told apart as a browser does. */
const hasEndlessTag = (html: string) => {
  const tag = /<\/?[a-z][^\s/>]*/giu;
  const attribute =
    /[\s/]*[^\s/>][^\s/>=]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>][^\s>]*))?/uy;
  while (tag.test(html)) {
    attribute.lastIndex = tag.lastIndex;
    for (let count = 1; attribute.test(html); count += 1) {
      if (count > MOST_ATTRIBUTES) {
        return true;
      }
      // What looks like a tag inside this one is none.
      tag.lastIndex = attribute.lastIndex;
    }
  }
  return false;
};

/** Said of HTML that readHtml gives up on. */
export const TOO_MUCH = "tags too deep in each other, or too many";

/** What of an HTML only some mail programs would show, by the places for it. */
export const hiddenIn = (html: string): readonly string[] => {
  const rest = html.replaceAll(DOCTYPE, "");
  return [
    ...new Set([
      ...PLACES.flatMap(([place, name]) => (place.test(rest) ? [name] : [])),
      ...[...rest.matchAll(TAGS)].map(
        ({ groups }) => `<${(groups?.tag ?? "").toLowerCase()}>`
      ),
      ...[...rest.matchAll(ASIDE)].map(
        ({ groups }) => `tags in <${(groups?.tag ?? "").toLowerCase()}>`
      ),
      ...(hasEndlessTag(rest) ? ["a tag with a thousand attributes"] : []),
    ]),
  ];
};

const TEXTS = new Set(["text/html", "text/plain"]);
/** Texts some programs show instead of the HTML, wherever in the mail they stand. */
const OTHER_TEXTS = new Set([
  "application/xhtml+xml",
  "text/watch-html",
  "text/x-amp-html",
]);

/** The parts of a mail some programs show instead of its text or HTML, by their type. */
export const otherTextsIn = (payload: Part): readonly string[] => {
  const found: string[] = [];
  const pending = [payload];
  for (let part = pending.pop(); part !== undefined; part = pending.pop()) {
    const type = typeOf(part);
    if (OTHER_TEXTS.has(type) && !isAttachment(part)) {
      found.push(type);
    }
    const children = partsOf(part);
    if (type === "multipart/alternative") {
      const seen = new Set<string>();
      for (const child of children) {
        const own = typeOf(child);
        // What is made of several parts stands where the HTML does: with its pictures or files.
        const kind = own.startsWith("multipart/") ? "text/html" : own;
        // Of two of one kind a program shows one, and nobody knows which.
        if (!TEXTS.has(kind) || seen.has(kind) || isAttachment(child)) {
          found.push(own);
        }
        seen.add(kind);
      }
    }
    pending.push(...children);
  }
  return [...new Set(found)];
};
