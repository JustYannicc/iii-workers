// What a text of Confluence's has beside plain paragraphs: how many tables, mentions and so on, each
// picture and attached file by its name, and the places inline comments are tied to, which live in the
// text too. Plain text can hold none of it, and a new text that has less of it loses the rest.
import { listAt, quoted, textAt, whole } from "atlassian";
import type { LineOf } from "atlassian";
import type { Schema } from "effect";
import { quotedText } from "person-approval/line";

import { MACRO, PLAIN_BODIES } from "./storage-known.ts";
import { isElement, storageTree } from "./storage-tree.ts";
import type { StorageElement, StorageNode } from "./storage-tree.ts";

/** Each kind, one and several of it, in the order they are said. */
const KINDS = {
  table: "tables",
  picture: "pictures",
  mention: "mentions",
  macro: "macros",
  task: "tasks",
  "attached file": "attached files",
  "place of an inline comment": "places of inline comments",
  heading: "headings",
  list: "lists",
  link: "links",
  quote: "quotes",
  "column layout": "column layouts",
  date: "dates",
  emoji: "emoji",
  line: "lines",
  "styled passage": "styled passages",
  "hidden text": "hidden texts",
  "other element": "other elements",
} as const;
type Kind = keyof typeof KINDS;
const isKind = (word: string): word is Kind => word in KINDS;
const KNOWN = Object.keys(KINDS).filter(isKind);

const TAGS: ReadonlyMap<string, Kind> = new Map<string, Kind>([
  ["a", "link"],
  ["ac:emoticon", "emoji"],
  ["ac:image", "picture"],
  ["ac:layout", "column layout"],
  ["ac:task", "task"],
  [MACRO, "macro"],
  ["blockquote", "quote"],
  ["hr", "line"],
  ["ol", "list"],
  ["table", "table"],
  ["time", "date"],
  ["ul", "list"],
  ...["h1", "h2", "h3", "h4", "h5", "h6"].map((tag): [string, Kind] => [
    tag,
    "heading",
  ]),
  ...[
    "b",
    "code",
    "del",
    "em",
    "i",
    "ins",
    "pre",
    "s",
    "small",
    "span",
    "strong",
    "sub",
    "sup",
    "u",
  ].map((tag): [string, Kind] => [tag, "styled passage"]),
]);
/** The parts other elements are made of, which are counted with them. */
const PARTS = new Set([
  "ac:layout-cell",
  "ac:layout-section",
  "ac:link-body",
  "ac:plain-text-body",
  "ac:plain-text-link-body",
  "ac:rich-text-body",
  "ac:task-body",
  "ac:task-list",
  "br",
  "col",
  "colgroup",
  "li",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
]);
const SETTINGS = /^(?:ac:parameter|ac:task-(?:id|status|uuid)|ri:.*)$/u;
const MARKER = "ac:inline-comment-marker";
/** What Confluence itself writes on a paragraph, and changes nothing of it. */
const NOTHING_SAID = new Set(["ac:local-id", "local-id"]);

/** A picture and a file by their names: another of the same number can be another one. */
const NAMED = {
  comment: "place of an inline comment",
  file: "attached file",
  picture: "picture",
} as const satisfies Readonly<Record<string, Kind>>;
type Named = keyof typeof NAMED;

/** One kind for each thing found; the place of an inline comment once, with the words it is on. */
interface Found {
  readonly kinds: Kind[];
  readonly names: Record<"file" | "picture", string[]>;
  readonly places: Map<string, string>;
}
/** What stands for the name of a picture or a file that has none, so that it is never another one. */
const NAMELESS = "?";
const IMAGE = "ac:image";
const FILE = "ri:attachment";
const nameOr = (name: string | undefined) =>
  name === undefined || name === "" ? NAMELESS : name;
/** What a picture shows, right under it: a file of the page by its name, or an address. */
const sourceOf = ({ children }: StorageElement) => {
  const sources = children
    .filter(isElement)
    .flatMap(
      ({ attributes }) =>
        attributes.get("ri:filename") ?? attributes.get("ri:value") ?? []
    );
  return nameOr(sources.at(0));
};
const isLinkToFile = ({ children, tag }: StorageElement) =>
  tag === "ac:link" &&
  children.some((child) => isElement(child) && child.tag === FILE);
const wordsIn = (node: StorageNode): string => {
  if (isElement(node)) {
    return node.children.map(wordsIn).join("");
  }
  return node.as === "text" ? node.text : "";
};
const addPlace = ({ places }: Found, ref: string, words: string) =>
  places.set(ref, `${places.get(ref) ?? ""}${words}`);

const mentionsSomebody = (node: StorageNode): boolean =>
  isElement(node) &&
  (node.tag === "ri:user" || node.children.some(mentionsSomebody));

const kindOf = (element: StorageElement): Kind | undefined => {
  const { attributes, tag } = element;
  if (tag === "ac:link") {
    return mentionsSomebody(element) ? "mention" : "link";
  }
  if (tag === "p") {
    return [...attributes.keys()].every((name) => NOTHING_SAID.has(name))
      ? undefined
      : "styled passage";
  }
  return TAGS.get(tag) ?? (PARTS.has(tag) ? undefined : "other element");
};

const lookThrough = (node: StorageNode, inside: string, found: Found) => {
  if (!isElement(node)) {
    if (node.as !== "text" && !PLAIN_BODIES.has(inside)) {
      found.kinds.push("hidden text");
    }
    return;
  }
  if (SETTINGS.test(node.tag)) {
    // A link leads to a file, and a macro shows one that stands among its settings.
    const file =
      node.tag === FILE
        ? node.attributes.get("ri:filename")
        : node.children
            .filter(isElement)
            .find(({ tag }) => tag === FILE)
            ?.attributes.get("ri:filename");
    if (file !== undefined && inside !== IMAGE) {
      found.names.file.push(nameOr(file));
    }
    return;
  }
  if (node.tag === MARKER) {
    addPlace(found, node.attributes.get("ac:ref") ?? "", wordsIn(node));
  } else {
    const kind = kindOf(node);
    if (kind === "picture") {
      found.names.picture.push(sourceOf(node));
    } else if (kind !== undefined && !isLinkToFile(node)) {
      found.kinds.push(kind);
    }
  }
  for (const child of node.children) {
    lookThrough(child, node.tag, found);
  }
};

const NODES: ReadonlyMap<string, Kind> = new Map<string, Kind>([
  ["blockCard", "link"],
  ["blockquote", "quote"],
  ["bodiedExtension", "macro"],
  ["bulletList", "list"],
  ["codeBlock", "macro"],
  ["date", "date"],
  ["embedCard", "link"],
  ["emoji", "emoji"],
  ["expand", "macro"],
  ["extension", "macro"],
  ["heading", "heading"],
  ["inlineCard", "link"],
  ["inlineExtension", "macro"],
  ["layoutSection", "column layout"],
  ["media", "picture"],
  ["mediaInline", "picture"],
  ["mention", "mention"],
  ["nestedExpand", "macro"],
  ["orderedList", "list"],
  ["panel", "macro"],
  ["rule", "line"],
  ["status", "macro"],
  ["table", "table"],
  ["taskItem", "task"],
]);

const markOn = (node: Schema.Json, type: string, ...path: string[]) =>
  listAt(node, "marks").flatMap((mark) =>
    textAt(mark, "type") === type ? (textAt(mark, ...path) ?? "") : []
  )[0];

const lookThroughDocument = (
  nodes: readonly Schema.Json[],
  found: Found
): void => {
  let before: string | undefined;
  for (const node of nodes) {
    const kind = NODES.get(textAt(node, "type") ?? "");
    const address = textAt(node, "attrs", "url");
    if (kind === "picture" && address !== undefined) {
      found.names.picture.push(nameOr(address));
    } else if (kind !== undefined) {
      found.kinds.push(kind);
    }
    const place = markOn(node, "annotation", "attrs", "id");
    if (place !== undefined) {
      addPlace(found, place, textAt(node, "text") ?? "");
    }
    // One link over words of several styles is several pieces of text.
    const link = markOn(node, "link", "attrs", "href");
    if (link !== undefined && link !== before) {
      found.kinds.push("link");
    }
    before = link;
    if (
      listAt(node, "marks").some(
        (mark) => !["annotation", "link"].includes(textAt(mark, "type") ?? "")
      )
    ) {
      found.kinds.push("styled passage");
    }
    lookThroughDocument(listAt(node, "content"), found);
  }
};

/** How much of the words a comment is on an entry keeps, in whole characters. */
const MOST_WORDS = 60;
const characters = new Intl.Segmenter("en", { granularity: "grapheme" });
const startOf = (words: string) => {
  let start = "";
  let count = 0;
  for (const { segment } of characters.segment(words)) {
    count += 1;
    if (count > MOST_WORDS) {
      break;
    }
    start += segment;
  }
  return start;
};
const several = (count: number, kind: Kind) =>
  `${count} ${count === 1 ? kind : KINDS[kind]}`;
/** What was found as entries a call carries: `2 tables`, `picture plan.png`, `comment 1f2e on the roof`. */
const entries = ({ kinds, names, places }: Found): readonly string[] => [
  ...KNOWN.flatMap((kind) => {
    const count = kinds.filter((each) => each === kind).length;
    return count === 0 ? [] : [several(count, kind)];
  }),
  ...names.picture.map((name) => `picture ${name}`),
  ...names.file.map((name) => `file ${name}`),
  ...[...places].map(
    ([ref, words]) => `comment ${ref === "" ? "?" : ref} on ${startOf(words)}`
  ),
];
const nothing = (): Found => ({
  kinds: [],
  names: { file: [], picture: [] },
  places: new Map(),
});

/** What a storage-format text has beside paragraphs; undefined for one that cannot be read. */
export const formattingOf = (
  storage: string
): readonly string[] | undefined => {
  const tree = storageTree(storage);
  if ("problem" in tree) {
    return;
  }
  const found = nothing();
  for (const node of tree) {
    lookThrough(node, "", found);
  }
  return entries(found);
};

/** The same of a text in Atlassian's document format. */
export const formattingOfDocument = (document: Schema.Json) => {
  const found = nothing();
  lookThroughDocument(listAt(document, "content"), found);
  return entries(found);
};

const COUNTED = /^(?<count>\d{1,6}) (?<what>[a-z ]+)$/u;
const BY_NAME = /^(?<what>comment|file|picture) (?<name>.+)$/su;
/** A comment's own number, by which it is told from another on the same words. */
const PLACE = /^(?<ref>\S+) on (?<words>.*)$/su;
const isNamed = (word: string | undefined): word is Named =>
  word !== undefined && word in NAMED;
const kindSaid = (words: string) =>
  KNOWN.find((kind) => kind === words || KINDS[kind] === words);

interface Entries {
  readonly counts: Map<Kind, number>;
  readonly names: { readonly name: string; readonly what: Named }[];
}
const NO_ENTRIES: Entries = { counts: new Map(), names: [] };
/** What some entries say; undefined when one says nothing this file writes. */
const read = (said: readonly string[]): Entries | undefined => {
  const found: Entries = { counts: new Map(), names: [] };
  for (const entry of said) {
    const counted = COUNTED.exec(entry)?.groups;
    const named = BY_NAME.exec(entry)?.groups;
    const kind = kindSaid(counted?.what ?? "");
    if (kind !== undefined) {
      found.counts.set(kind, Number(counted?.count));
    } else if (
      isNamed(named?.what) &&
      (named.what !== "comment" || PLACE.test(named.name ?? ""))
    ) {
      found.names.push({ name: named.name ?? "", what: named.what });
    } else {
      return;
    }
  }
  return found;
};
export const isFormatting = (said: readonly string[]) =>
  read(said) !== undefined;

const sum = ({ counts, names }: Entries) => {
  const all = new Map(counts);
  for (const { what } of names) {
    all.set(NAMED[what], (all.get(NAMED[what]) ?? 0) + 1);
  }
  return KNOWN.flatMap((kind) => {
    const count = all.get(kind) ?? 0;
    return count === 0 ? [] : [several(count, kind)];
  });
};
/** How many of each kind some entries are, without a name or a word of the text. */
export const summed = (said: readonly string[]): readonly string[] => {
  const found = read(said);
  return found === undefined ? [] : sum(found);
};

/** The number a comment's place has, or the name of a file. */
const keyOf = (what: Named, name: string) =>
  `${what} ${what === "comment" ? (PLACE.exec(name)?.groups?.ref ?? name) : name}`;

/** Styles are one passage or several by how the text is cut up, so only the last of them counts. */
const ONLY_THE_LAST = "styled passage";
const FILES: ReadonlySet<Named> = new Set(["file", "picture"]);
/**
 * What a text that had `before` no longer has once it has `after`: how many of a kind the new one has
 * fewer, and by name each picture, file and comment that is not in it.
 */
export const lost = (
  before: readonly string[],
  after: readonly string[]
): Entries => {
  const had = read(before) ?? NO_ENTRIES;
  const has = read(after) ?? NO_ENTRIES;
  const counts = new Map<Kind, number>();
  for (const [kind, count] of had.counts) {
    const now = has.counts.get(kind) ?? 0;
    const gone = kind === ONLY_THE_LAST && now > 0 ? 0 : count - now;
    if (gone > 0) {
      counts.set(kind, gone);
    }
  }
  const left = has.names.map(({ name, what }) => keyOf(what, name));
  const names = had.names.filter(({ name, what }) => {
    const at = left.indexOf(keyOf(what, name));
    if (at !== -1) {
      left.splice(at, 1);
    }
    return at === -1;
  });
  // Only Atlassian's document format has pictures by their number, since it gives a file no name: as
  // many as it has may be the same.
  let unnamed = has.counts.get("picture") ?? 0;
  const gone = names.filter(({ what }) => {
    const isThere = FILES.has(what) && unnamed > 0;
    unnamed -= isThere ? 1 : 0;
    return !isThere;
  });
  return { counts, names: gone };
};

const byName = ({ name, what }: Entries["names"][number], most: number) => {
  const words = PLACE.exec(name)?.groups?.words;
  if (what === "comment") {
    return `the place of the comment on ${quoted(words ?? "", most, quotedText)}`;
  }
  return name === NAMELESS
    ? `1 ${NAMED[what]} without a name`
    : `${what} ${whole(name)}`;
};
/** What a new text loses, for a line; only how many of each kind where the line counts. */
export const losing = (
  gone: Entries,
  { counted, most }: Pick<LineOf<string>, "counted" | "most">
): readonly string[] =>
  counted
    ? sum(gone)
    : [
        ...sum({ counts: gone.counts, names: [] }),
        ...gone.names.map((each) => byName(each, most)),
      ];
