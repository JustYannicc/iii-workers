// What stands in a storage-format text beside its words, which a line has to name: macros and
// elements it cannot show, words hidden from readers, and whom it mentions. All of the tree is looked
// through, the inside of what is not known too.
import { createHash } from "node:crypto";

import { quoted } from "atlassian";

import { isUnseen, PAPER } from "./colours.ts";
import { MACRO, PLAIN_BODIES, strangeOn } from "./storage-known.ts";
import { isElement } from "./storage-tree.ts";
import type { Problem, StorageElement, StorageNode } from "./storage-tree.ts";

/** One thing a line cannot show, or that readers are not shown. */
export interface Held {
  readonly kind: "element" | "hidden" | "macro";
  /** What it is called; of hidden words, the words. */
  readonly label: string;
  /** A fingerprint of all of it, which tells one that was changed from one left as it is. */
  readonly mark: string;
}

const LENGTH_OF_A_MARK = 12;
export const markOf = (what: string) =>
  createHash("sha256").update(what).digest("hex").slice(0, LENGTH_OF_A_MARK);

/** Ids Confluence gives anew when a page is saved: they are not a change of what stands there. */
const GIVEN_ANEW = new Set(["ac:local-id", "ac:macro-id", "local-id"]);
/**
 * The fingerprint of each node of a tree, each made of its children's: written out inside each other
 * they would grow with every level.
 */
const marker = () => {
  const done = new Map<StorageNode, string>();
  const mark = (node: StorageNode): string => {
    const before = done.get(node);
    if (before !== undefined) {
      return before;
    }
    const made = markOf(
      JSON.stringify(
        isElement(node)
          ? [
              node.tag,
              [...node.attributes]
                .filter(([name]) => !GIVEN_ANEW.has(name))
                .toSorted(([one], [other]) => (one < other ? -1 : 1)),
              node.children.map(mark),
            ]
          : [node.as, node.text]
      )
    );
    done.set(node, made);
    return made;
  };
  return mark;
};

const textOf = (node: StorageNode): string =>
  isElement(node) ? node.children.map(textOf).join("") : node.text;

const PLAIN_NAME = /^[\w.:-]{1,40}(?: [\w.:-]{1,40}){0,3}$/u;
const MOST_OF_A_NAME = 40;
/** A name the caller wrote: one that could pass for words of the line stands in quotes. */
export const nameSaid = (name: string) =>
  PLAIN_NAME.test(name) ? name : quoted(name, MOST_OF_A_NAME);

/** Styles that keep a text from whoever reads the page. */
const HIDING =
  /(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|(?:opacity|font-size|max-height|height|width)\s*:\s*0(?![.\d]*[1-9]))/iu;

const isHidden = (element: StorageElement) =>
  element.tag === "ac:placeholder" ||
  HIDING.test(element.attributes.get("style") ?? "") ||
  element.attributes.has("hidden") ||
  (element.tag === MACRO &&
    element.children.some(
      (child) =>
        isElement(child) &&
        child.tag === "ac:parameter" &&
        child.attributes.get("ac:name") === "hidden" &&
        textOf(child).trim() !== "false"
    ));

const nameOf = ({ attributes, tag }: StorageElement) =>
  tag === MACRO
    ? (attributes.get("ac:name") ?? "")
    : [tag, ...strangeOn(attributes).map(([name]) => name)].join(" ");

const COLOUR = /(?:^|;)\s*color\s*:\s*(?<colour>[^;]+)/iu;
const GROUND = /(?:^|;)\s*background(?:-color)?\s*:\s*(?<colour>[^;]+)/iu;
/** What the words in an element look like: their colour, and what they stand on. */
interface Look {
  readonly colour: string;
  readonly ground: string;
}
const PLAIN: Look = { colour: "#000000", ground: PAPER };
const lookIn = (
  { attributes, children, tag }: StorageElement,
  around: Look
): Look => {
  const style = attributes.get("style") ?? "";
  const panel =
    tag === MACRO
      ? children.find(
          (child): child is StorageElement =>
            isElement(child) && child.attributes.get("ac:name") === "bgColor"
        )
      : undefined;
  return {
    colour: COLOUR.exec(style)?.groups?.colour ?? around.colour,
    ground:
      GROUND.exec(style)?.groups?.colour ??
      attributes.get("data-highlight-colour") ??
      (panel === undefined ? around.ground : textOf(panel)),
  };
};

/** Everything of `tree` a line has to name, in the order it stands there. */
export const heldIn = (
  tree: readonly StorageNode[],
  unknown: ReadonlySet<StorageElement>
): readonly Held[] => {
  const markedAs = marker();
  const look = (
    node: StorageNode,
    inside: string,
    around: Look
  ): readonly Held[] => {
    const mark = () => markedAs(node);
    if (!isElement(node)) {
      const isRead =
        node.as === "text" || (node.as === "raw" && PLAIN_BODIES.has(inside));
      return isRead || node.text.trim() === ""
        ? []
        : [{ kind: "hidden", label: node.text, mark: mark() }];
    }
    const here = lookIn(node, around);
    const isOther =
      here.colour !== around.colour || here.ground !== around.ground;
    const hides =
      isHidden(node) ||
      (isOther &&
        isUnseen(here.colour, here.ground) &&
        textOf(node).trim() !== "");
    const kind = node.tag === MACRO ? "macro" : "element";
    return [
      ...(unknown.has(node) && node.tag !== "ac:placeholder"
        ? [{ kind, label: nameSaid(nameOf(node)), mark: mark() } as const]
        : []),
      ...(hides
        ? [
            {
              kind: "hidden",
              label: node.children.map(textOf).join(""),
              mark: mark(),
            } as const,
          ]
        : []),
      ...node.children.flatMap((child) => look(child, node.tag, here)),
    ];
  };
  return tree.flatMap((node) => look(node, "", PLAIN));
};

const ACCOUNT = /(?:^|:)(?:data-)?account-?id$/iu;
/** Names Confluence once knew people by, which nobody can look up any more. */
const OLD_NAME = /(?:^|:)user-?(?:key|name)$/iu;
/** An account id of Atlassian's newer kind, which nothing else looks like. */
const NEWER = /\b\d{6}:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gu;
/** One of the older kind: 24 digits that begin with when it was made, as many programs' ids do. */
const OLDER = /\b[5-7][0-9a-f]{23}\b/gu;
const ADDRESS = /(?:\b[a-z][\w+.-]*:\/\/|^\/)[^\s"'<>\\]+/giu;
/**
 * The account ids in what a macro, a link or an app is given. An older one in an address is left out:
 * a link tells nobody, and there it is nearly always another program's id.
 */
export const accountsIn = (text: string): readonly string[] => [
  ...(text.match(NEWER) ?? []),
  ...(text.replaceAll(ADDRESS, " ").match(OLDER) ?? []),
];

const NOBODY: Problem = {
  problem: "it mentions somebody otherwise than by ri:account-id",
};

/** Everyone in a team is told by a mention of it, and no name here says who that is. */
export const A_TEAM: Problem = {
  problem: "it mentions a team, and no line can say whom that tells",
};
const TEAM = /(?:^|:)(?:data-)?team(?:-?id)?$/iu;
/** A team's address at Atlassian. */
export const TEAM_ID = /identity::?team\/|::team\//iu;
const isTeam = ({ attributes, tag }: StorageElement) =>
  TEAM.test(tag) ||
  [...attributes].some(
    ([name, value]) => TEAM.test(name) || TEAM_ID.test(value)
  );

/** An `ac:adf-…` element that stands for a mention: its account id is the text of a part of it. */
const mentionedByPart = ({ attributes, children }: StorageElement) =>
  [...attributes.values()].includes("mention")
    ? children.flatMap((child) =>
        isElement(child) && [...child.attributes.values()].includes("id")
          ? [textOf(child).trim()]
          : []
      )
    : undefined;

/** The account ids `tree` mentions, in its order; or that it mentions somebody nobody could name. */
export const peopleIn = (
  tree: readonly StorageNode[]
): readonly string[] | Problem => {
  const found: string[] = [];
  let isNamed = true;
  let hasTeam = false;
  const look = (node: StorageNode, inside: string) => {
    if (!isElement(node)) {
      // Words of the page are words; what a macro or an app is given can be an id it turns into one.
      if (inside === "ac:parameter" || inside.startsWith("ac:adf-")) {
        found.push(...accountsIn(node.text));
        hasTeam ||= TEAM_ID.test(node.text);
      }
      return;
    }
    const ids = [...node.attributes].flatMap(([name, value]) =>
      ACCOUNT.test(name) ? [value] : accountsIn(value)
    );
    hasTeam ||= isTeam(node);
    const byPart = mentionedByPart(node);
    isNamed &&=
      ids.every((id) => id !== "") &&
      ![...node.attributes.keys()].some((name) => OLD_NAME.test(name)) &&
      (node.tag !== "ri:user" || node.attributes.has("ri:account-id")) &&
      (byPart === undefined || (byPart.length === 1 && byPart[0] !== ""));
    found.push(...ids, ...(byPart ?? []));
    for (const child of node.children) {
      look(child, node.tag);
    }
  };
  for (const node of tree) {
    look(node, "");
  }
  if (hasTeam) {
    return A_TEAM;
  }
  return isNamed ? [...new Set(found)] : NOBODY;
};
