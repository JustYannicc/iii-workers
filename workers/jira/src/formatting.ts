// What of a text's formatting goes when another text takes its place, by kind. Some of it goes with
// the reader's eye only: bold, a divider, a list whose lines the new text repeats. The rest says
// something the new text does not (a table, an address behind words), so the call has to name it.
// What no line can show, such as a picture, never gets here: it stays (keep.ts). Node and mark types
// are Atlassian's: https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/
import { fromAdf, listAt, textAt } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

import type { Formatting } from "./contracts/shared.ts";
import { mentionedIn } from "./rich-text.ts";

/** Nodes words can't stand for, whatever they say. */
const MEANS = new Map<string, Formatting>([
  ["blockquote", "quotes"],
  ["codeBlock", "code blocks"],
  ["panel", "panels"],
  ["status", "status labels"],
  ["table", "tables"],
]);
const CARDS = new Set(["blockCard", "embedCard", "inlineCard"]);
const LISTS = new Set(["bulletList", "orderedList"]);
/** Marks that say something, too. */
const SAYS = new Map<string, Formatting>([
  ["strike", "struck-out text"],
  ["subsup", "raised or lowered text"],
]);

// What before or after a piece makes it a part of something longer: of a word, a name, an address.
const LEADS_IN = /(?:[\p{L}\p{N}_.@-]|(?<!:\/)\/)$/u;
const GOES_ON = /^(?:[\p{L}\p{N}_]|[/?#=&%.~:@+-]+[\p{L}\p{N}])/u;

/** How often `text` has `piece` as a whole, not as a part of something longer. */
const timesIn = (text: string, piece: string) => {
  if (piece === "") {
    return 0;
  }
  const around = text.split(piece);
  return around
    .slice(1)
    .filter(
      (after, index) =>
        !LEADS_IN.test(around[index] ?? "") && !GOES_ON.test(after)
    ).length;
};
const repeats = (text: string, piece: string) => timesIn(text, piece) > 0;

/** Whether `text` has this address, written as people write one: https:// and a last slash are free. */
const hasAddress = (text: string, address: string) =>
  repeats(
    text,
    address.replace(/^(?:https?:\/\/|mailto:)/u, "").replace(/\/$/u, "")
  );

/** How a line begins that has a number: `1. `, `2) `, behind a bullet too. `1.5 litres` has none. */
const NUMBERED = /^[^\p{L}\p{N}]*\d+[.)](?!\d)/u;
/** A line as its words: no capitals, bullets or full stops. */
const lineOf = (line: string) => ({
  isNumbered: NUMBERED.test(line),
  words: line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [],
});
type Line = ReturnType<typeof lineOf>;
/** The lines of a text that say something. */
const linesOf = (text: string) =>
  text
    .split("\n")
    .map(lineOf)
    .filter(({ words }) => words.length > 0);

const lettersOf = (word: string) =>
  Array.from(word, (letter) => letter)
    .toSorted()
    .join("");
/**
 * Whether one word is the other with a slip mended: more than half is the same from both ends, or
 * the same letters stand in another order.
 */
const isAlike = (one: string, other: string) => {
  const longest = Math.max(one.length, other.length);
  const shortest = Math.min(one.length, other.length);
  let start = 0;
  while (start < shortest && one[start] === other[start]) {
    start += 1;
  }
  let end = 0;
  while (end < shortest - start && one.at(-1 - end) === other.at(-1 - end)) {
    end += 1;
  }
  return (start + end) * 2 > longest || lettersOf(one) === lettersOf(other);
};

/** Whether a line has most of another one's words. */
const hasMostOf = ({ words }: Line, other: Line) =>
  words.filter((word) => other.words.some((each) => isAlike(word, each)))
    .length *
    2 >
  words.length;

/** A line to be found again; with `isCounted` only one that has a number will do. */
interface Sought extends Line {
  readonly isCounted?: boolean;
}
/**
 * Whether a text keeps at least half of `lines`, each as a line of its own with most of its words.
 * An edit changes, adds or drops a line; a text that keeps fewer is another text.
 */
const keepsHalf = (lines: readonly Sought[], text: readonly Line[]) => {
  // One new line stands for one old one, so lines run together, or said once for three, are gone.
  const left = [...text];
  const kept = lines.filter((line) => {
    const at = left.findIndex(
      (other) =>
        (line.isCounted !== true || other.isNumbered) && hasMostOf(line, other)
    );
    return at !== -1 && left.splice(at, 1).length > 0;
  });
  return kept.length * 2 >= lines.length;
};

/** The new text, as far as saying again what the old one held goes. */
interface Said {
  readonly lines: readonly Line[];
  readonly mentioned: ReadonlySet<string>;
  readonly text: string;
}
/** One thing a text holds beside its words. */
interface Item {
  readonly kind: Formatting;
  /** What makes it itself: another text that has the same has it still. */
  readonly exact: string;
  /** Whether another of its kind is it, changed: a table with a new row, not a link elsewhere. */
  readonly canChange: boolean;
  /** Whether a text that has it no longer says the same. */
  readonly isSaid: (next: Said) => boolean;
  /** The words it is about, for what says something of just these: struck out, raised or lowered. */
  readonly marked?: { readonly how: string; readonly words: string };
}
/** A text without its words under one kind of mark. */
type Bare = ReadonlyMap<Formatting, string>;

const never = () => false;
const always = () => true;

/** The lines of a list, those inside it too; of a numbered one each item's first is counted. */
const linesIn = (list: Schema.Json, isCounted: boolean): readonly Sought[] =>
  listAt(list, "content").flatMap((item) =>
    linesOf(fromAdf(item) ?? "").map((line, at) => ({
      ...line,
      isCounted: isCounted && at === 0,
    }))
  );

/** The words of a node that stands among words: a text, or what a mention, a date or a status shows. */
const wordsAt = (node: Schema.Json) =>
  listAt(node, "content").length === 0
    ? (textAt(node, "text") ?? textAt(node, "attrs", "text") ?? "")
    : "";

/** Everything a document holds beside its words, in the order it stands there, and whom it mentions. */
const readHeld = (document: Schema.Json) => {
  const items: Item[] = [];
  const names = new Map<string, string>();
  const bare = new Map<Formatting, string>();
  const headings: Line[] = [];
  const hasHeadings = (next: Said) => keepsHalf(headings, next.lines);
  const add = (
    kind: Formatting,
    node: Schema.Json,
    isSaid: Item["isSaid"] = never
  ) =>
    items.push({ canChange: true, exact: JSON.stringify(node), isSaid, kind });
  const addItself = (
    kind: Formatting,
    exact: string,
    isSaid: Item["isSaid"] = never
  ) => items.push({ canChange: false, exact, isSaid, kind });
  const addLink = (address: string) =>
    addItself("links", address, ({ text }) => hasAddress(text, address));

  const visitMark = (mark: Schema.Json) => {
    const type = textAt(mark, "type") ?? "";
    if (type === "link") {
      addLink(textAt(mark, "attrs", "href") ?? "");
    } else if (!SAYS.has(type)) {
      add(type === "code" ? "inline code" : "text styles", mark, always);
    }
  };
  /** The words one after the other that are struck out, or raised the same way, as one. */
  const visitRuns = (nodes: readonly Schema.Json[]) => {
    for (const [type, kind] of SAYS) {
      let run = "";
      let of = "";
      const end = () => {
        if (run !== "") {
          const exact = JSON.stringify([of, run]);
          items.push({
            canChange: false,
            exact,
            isSaid: never,
            kind,
            marked: { how: of, words: run },
          });
        }
        run = "";
      };
      for (const node of nodes) {
        const mark = listAt(node, "marks").find(
          (each) => textAt(each, "type") === type
        );
        const how = textAt(mark, "attrs", "type") ?? "";
        if (mark === undefined || how !== of) {
          end();
        }
        of = how;
        const words = wordsAt(node);
        run += mark === undefined ? "" : words;
        bare.set(
          kind,
          `${bare.get(kind) ?? ""}${mark === undefined ? words : "\n"}`
        );
      }
      end();
      bare.set(kind, `${bare.get(kind) ?? ""}\n`);
    }
  };
  const visitList = (node: Schema.Json, isInside: boolean) => {
    if (isInside) {
      // Reading shows its lines beside the others: what belongs to what is only here.
      add("nested lists", node);
      return;
    }
    const isNumbered = textAt(node, "type") === "orderedList";
    const lines = linesIn(node, isNumbered);
    // Reading shows no numbers: a text has them only if it counts itself, and that begins at 1.
    const isFromOne = Number(textAt(node, "attrs", "order") ?? "1") <= 1;
    add(
      isNumbered ? "numbered lists" : "lists",
      node,
      (next) => isFromOne && keepsHalf(lines, next.lines)
    );
  };
  const visit = (node: Schema.Json, isInList: boolean) => {
    const type = textAt(node, "type") ?? "";
    const means = MEANS.get(type);
    if (means !== undefined) {
      add(means, node);
    } else if (CARDS.has(type)) {
      addLink(textAt(node, "attrs", "url") ?? "");
    } else if (type === "mention") {
      const id = textAt(node, "attrs", "id") ?? "";
      const name = fromAdf(node) ?? "";
      names.set(id, name);
      // Whoever is mentioned once is told all the same.
      addItself(
        "mentions",
        id,
        (next) => next.mentioned.has(id) || repeats(next.text, name)
      );
    } else if (type === "date") {
      const day = fromAdf(node) ?? "";
      addItself("dates", day, ({ text }) => repeats(text, day));
    } else if (type === "emoji" && !hasCharacter(node)) {
      addItself("emoji", fromAdf(node) ?? "");
    } else if (type === "rule") {
      add("dividers", node, always);
    } else if (type === "heading") {
      headings.push(...linesOf(fromAdf(node) ?? ""));
      add("headings", node, hasHeadings);
    } else if (LISTS.has(type)) {
      visitList(node, isInList);
    }
    for (const mark of listAt(node, "marks")) {
      visitMark(mark);
    }
    const content = listAt(node, "content");
    visitRuns(content);
    for (const child of content) {
      visit(child, isInList || LISTS.has(type));
    }
  };
  visit(document, false);
  return { bare, items, names };
};
/** Whether an emoji is a character; else it is a picture of the site's own, known by its name. */
const hasCharacter = (node: Schema.Json) =>
  !/^(?::|$)/u.test(textAt(node, "attrs", "text") ?? "");

/** The new text by what it says and by what it has: a plain one only words and mentions. */
const readNext = (next: Schema.Json, names: ReadonlyMap<string, string>) => {
  if (!Predicate.isString(next)) {
    const { bare, items } = readHeld(next);
    const of = (kind: Formatting) =>
      items.flatMap((item) => (item.kind === kind ? [item.exact] : []));
    const words = fromAdf(next) ?? "";
    const said: Said = {
      lines: linesOf(words),
      mentioned: new Set(of("mentions")),
      // An address behind words is there for whoever looks for it.
      text: [words, ...of("links")].join("\n"),
    };
    return { bare, items, said };
  }
  const mentioned = mentionedIn(next);
  const items = mentioned.map((id): Item => ({
    canChange: false,
    exact: id,
    isSaid: always,
    kind: "mentions",
  }));
  // A person is named in the old lines as reading shows them, and here as [~accountid:…].
  let named = next;
  for (const [id, name] of names) {
    named = named.replaceAll(`[~accountid:${id}]`, () => name);
  }
  const said: Said = {
    lines: linesOf(named),
    mentioned: new Set(mentioned),
    text: next,
  };
  const bare: Bare = new Map();
  return { bare, items, said };
};

/** What one text does to another. */
export interface Loss {
  /** What would be gone and says something the new text does not. */
  readonly means: ReadonlySet<Formatting>;
  /** All that would be gone, the look included. */
  readonly all: ReadonlySet<Formatting>;
}

/** What of `document` is gone once `next`, plain words or a document, stands in its place. */
export const lossOf = (document: Schema.Json, next: Schema.Json): Loss => {
  const held = readHeld(document);
  const { bare, items, said } = readNext(next, held.names);
  const left = [...items];
  /**
   * Whether words struck out or raised are the old ones reworded, as a line is: most of them are
   * there. They are not when the old ones stand in the new text without it: then it moved.
   */
  const isReworded = ({ kind, marked }: Item, other: Item) => {
    const words = marked?.words.trim() ?? "";
    return (
      marked !== undefined &&
      marked.how === other.marked?.how &&
      hasMostOf(lineOf(words), lineOf(other.marked.words)) &&
      timesIn(bare.get(kind) ?? "", words) <=
        timesIn(held.bare.get(kind) ?? "", words)
    );
  };
  /** Those of `old` that nothing left in the new text is; what is one of them is used up. */
  const without = (old: readonly Item[], is: (a: Item, b: Item) => boolean) =>
    old.filter((item) => {
      const at = left.findIndex((other) => is(item, other));
      return at === -1 || left.splice(at, 1).length === 0;
    });
  // First what stands there as it was, then what is there changed: of two tables that are now one,
  // the one that is left is not taken for the other.
  const gone = without(
    without(
      held.items,
      (item, other) => item.kind === other.kind && item.exact === other.exact
    ),
    (item, other) =>
      item.kind === other.kind && (item.canChange || isReworded(item, other))
  );
  return {
    all: new Set(gone.map(({ kind }) => kind)),
    means: new Set(
      gone.flatMap(({ isSaid, kind }) => (isSaid(said) ? [] : [kind]))
    ),
  };
};
