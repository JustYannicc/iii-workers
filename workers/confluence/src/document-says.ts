// What a text in Atlassian's document format says. The shared package reads what it knows of it; what
// it does not know (an app's block, a picture, a task) is said by its name here, with every word in
// it, and handed back for the line to name.
import { listAt, peopleWithin, shownText, textAt } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

import { isUnseen, PAPER } from "./colours.ts";
import {
  A_TEAM,
  accountsIn,
  markOf,
  nameSaid,
  TEAM_ID,
} from "./storage-holds.ts";
import type { Held } from "./storage-holds.ts";
import type { Problem } from "./storage-tree.ts";

export interface Said {
  readonly words: string;
  readonly pictures: number;
  /** What the line has to name beside the words. */
  readonly holds: readonly Held[];
  /** The account ids it mentions. */
  readonly people: readonly string[];
}

const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);
/** The most nesting read. */
const DEEPEST = 100;
const PICTURES = new Set(["media", "mediaInline"]);
const EXTENSION = /extension$/iu;

const documentOf = (content: readonly Schema.Json[]) => ({
  content,
  type: "doc",
  version: 1,
});

const isTooDeep = (nodes: readonly Schema.Json[], depth = 0): boolean =>
  depth > DEEPEST ||
  nodes.some((node) => isTooDeep(listAt(node, "content"), depth + 1));

/** A node as a line names it: an app's block by its key, anything else by its type. */
const heldOf = (node: Schema.JsonObject): Held => {
  const type = textAt(node, "type") ?? "";
  const key = textAt(node, "attrs", "extensionKey");
  const { attrs, ...rest } = node;
  const { localId: _anew, ...kept } =
    attrs !== undefined && isRecord(attrs) ? attrs : {};
  return {
    kind: EXTENSION.test(type) ? "macro" : "element",
    label: nameSaid(EXTENSION.test(type) ? (key ?? type) : type),
    mark: markOf(JSON.stringify([kept, rest])),
  };
};

/** Every text in `value` but the words of the page: what blocks, links and apps are given. */
const givenIn = (value: Schema.Json): readonly string[] => {
  if (Predicate.isString(value)) {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(givenIn);
  }
  if (!isRecord(value)) {
    return [];
  }
  const { text, ...rest } = value;
  return [
    ...(text === undefined || value.type === "text" ? [] : givenIn(text)),
    ...Object.values(rest).flatMap(givenIn),
  ];
};
const TEAM = /^team$/iu;
const isTeam = (value: Schema.Json): boolean => {
  if (Array.isArray(value)) {
    return value.some(isTeam);
  }
  return (
    isRecord(value) &&
    (TEAM.test(textAt(value, "userType") ?? "") ||
      Object.values(value).some(isTeam))
  );
};

const BLACK = "#000000";
/** The words whose colour cannot be told from what they stand on. */
const unseenIn = (
  nodes: readonly Schema.Json[],
  around: string
): readonly Held[] =>
  nodes.flatMap((node): readonly Held[] => {
    const marks = listAt(node, "marks");
    const colourIn = (type: string) =>
      marks.flatMap((mark) =>
        textAt(mark, "type") === type
          ? (textAt(mark, "attrs", "color") ?? [])
          : []
      )[0];
    const ground =
      colourIn("backgroundColor") ??
      textAt(node, "attrs", "background") ??
      textAt(node, "attrs", "panelColor") ??
      around;
    const label = textAt(node, "text");
    return label !== undefined &&
      isUnseen(colourIn("textColor") ?? BLACK, ground)
      ? [{ kind: "hidden", label, mark: markOf(JSON.stringify(node)) }]
      : unseenIn(listAt(node, "content"), ground);
  });

/** What `document` says, `called` naming somebody by account id; without it, only whether it can. */
export const documentSays = (
  document: Schema.JsonObject,
  called?: (id: string) => string
): Said | Problem => {
  const { content: _content, type, version: _version, ...others } = document;
  const content = listAt(document, "content");
  if (
    type !== "doc" ||
    !Array.isArray(document.content) ||
    Object.keys(others).length > 0
  ) {
    return { problem: "is no document: { type: doc, version, content }" };
  }
  const holds: Held[] = [];
  let pictures = 0;
  let isRead = true;
  const words = (nodes: readonly Schema.Json[]) =>
    shownText(documentOf(nodes), called ?? ((id) => id));

  /** `node` as the shared package can read it, with what it does not know in brackets. */
  const readable = (
    node: Schema.Json,
    depth: number
  ): readonly Schema.Json[] => {
    if (!isRecord(node) || depth > DEEPEST) {
      isRead = false;
      return [];
    }
    if (words([node]) !== undefined) {
      return [node];
    }
    const { content: _inside, ...rest } = node;
    const inside = listAt(node, "content");
    const isBox = Array.isArray(node.content);
    if (node.type === "mention") {
      // Before the names are known, what the text calls somebody cannot be held to anything.
      const id = textAt(node, "attrs", "id");
      isRead &&= called === undefined && id !== undefined && id !== "";
      return [];
    }
    if (node.type === "text" && Predicate.isString(node.text)) {
      const all = listAt(node, "marks");
      const kept = all.filter(
        (mark) =>
          words([{ marks: [mark], text: "x", type: "text" }]) !== undefined
      );
      holds.push(
        ...all.flatMap((mark) =>
          kept.includes(mark)
            ? []
            : [heldOf(isRecord(mark) ? mark : { type: "a mark of no kind" })]
        )
      );
      return [{ marks: kept, text: node.text, type: "text" }];
    }
    const children = inside.flatMap((child) => readable(child, depth + 1));
    const shell = { ...rest, content: children };
    if (isBox && words([shell]) !== undefined) {
      return [shell];
    }
    const held = heldOf(node);
    pictures += PICTURES.has(textAt(node, "type") ?? "") ? 1 : 0;
    holds.push(held);
    const said = textAt(node, "attrs", "text") ?? textAt(node, "attrs", "alt");
    return [
      {
        text: `[${held.label}${said === undefined ? "" : `: ${said}`}]`,
        type: "text",
      },
      ...children,
    ];
  };

  // The depth is held before the shared package walks the document, which has no end of its own.
  if (isTooDeep(content)) {
    return { problem: "has too much inside each other" };
  }
  const says = words(content.flatMap((node) => readable(node, 0)));
  if (!isRead || says === undefined) {
    return { problem: "mentions somebody by another name, or cannot be read" };
  }
  const given = givenIn(document);
  if (isTeam(document) || given.some((each) => TEAM_ID.test(each))) {
    return A_TEAM;
  }
  const written = given.flatMap(accountsIn);
  return {
    holds: [...holds, ...unseenIn(content, PAPER)],
    people: [...new Set([...peopleWithin(document), ...written])],
    pictures,
    words: says,
  };
};
