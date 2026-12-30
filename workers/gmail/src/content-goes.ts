import type { Block } from "./content-blocks.ts";
import { isTooMuch, timesIn } from "./content-lines.ts";
import type { Effort, Lines } from "./content-lines.ts";
// What a new text takes out of a draft for good that whoever writes it easily leaves out without
// noticing: a signature, a quoted mail, links and pictures. How the text looks is for the caller to
// say with html, and body alone takes that out as well. What is taken over stays, though it is written
// otherwise.
import { contentOfHtml, contentOfText } from "./content.ts";
import type { Content } from "./content.ts";
import { kindsIn, kindsSaid } from "./formatting.ts";
import type { Kind } from "./formatting.ts";

/** A message's texts. Without an HTML the text is what is read of it. */
export interface Texts {
  readonly html?: string | null | undefined;
  readonly text: string;
}

const isSignature = ([{ kind }]: readonly [Block, Lines]) =>
  kind === "signature";

/**
 * Tells of a block whether it stands in the new content: as such a block there, or as often as the
 * old one has its lines, since a short signature may also be a line of the text. One that nobody had
 * the time to look for counts as gone.
 */
const takenOver = (old: Content, next: Content) => {
  const effort: Effort = { compared: 0 };
  const signatures = [...next.blocks].filter(isSignature);
  const others = [...next.blocks].filter((each) => !isSignature(each));
  return (each: readonly [Block, Lines]) => {
    if (isTooMuch(effort)) {
      return false;
    }
    const [, lines] = each;
    const isBlockThere = (isSignature(each) ? signatures : others).some(
      ([, there]) => !isTooMuch(effort) && timesIn(lines, there, effort) > 0
    );
    if (isBlockThere || isTooMuch(effort)) {
      return isBlockThere;
    }
    const before = timesIn(lines, old.lines, effort);
    const now = timesIn(lines, next.lines, effort);
    return !isTooMuch(effort) && now >= Math.max(1, before);
  };
};

/** What of `old` is not in `next`; with `isTextAlone`, only what kindsIn does not count already. */
const lostOf = (old: Content, next: Content, isTextAlone: boolean) => {
  const isTakenOver = takenOver(old, next);
  const isOpen = (isCounted: boolean) => !(isTextAlone && isCounted);
  const blocks = [...old.blocks].filter(
    ([{ isMarked }, { text }]) => isOpen(isMarked) && text !== ""
  );
  const gone = new Set(
    blocks.flatMap((each) => (isTakenOver(each) ? [] : [each[0]]))
  );
  // What is in a block that goes is said with it.
  const isBeside = (block: Block | null) =>
    block === null || !(gone.has(block) || (isTextAlone && block.isMarked));
  const counted = new Set(
    old.links.flatMap(({ isCounted, to }) => (isOpen(isCounted) ? [] : [to]))
  );
  const links = old.links.filter(
    ({ block, to }) => isBeside(block) && !counted.has(to) && !next.said.has(to)
  );
  const shown = new Set(next.pictures.map(({ to }) => to));
  const pictures = old.pictures.filter(
    ({ block, isCounted, to }) =>
      isBeside(block) && isOpen(isCounted) && !shown.has(to)
  );
  return [
    ...[...gone].map(({ kind }) => kind),
    ...[...new Set(links.map(({ to }) => to))].map(() => "links" as const),
    ...[...new Set(pictures.map(({ to }) => to))].map(
      () => "pictures" as const
    ),
  ];
};

/**
 * What the texts `next` take out of a draft's, as `goes` of FormattingGoes says it; empty for nothing.
 * `old.text` is only what stands in no HTML of the draft. With `isTextAlone` nobody said how the new
 * text looks.
 */
export const goneWith = (
  old: Texts,
  next: Texts,
  isTextAlone: boolean
): readonly string[] => {
  const html = old.html ?? null;
  const found =
    html !== null && isTextAlone ? kindsIn(html) : new Map<Kind, number>();
  const add = (kind: Kind) => found.set(kind, (found.get(kind) ?? 0) + 1);
  const newHtml = next.html ?? null;
  const now =
    newHtml === null ? contentOfText(next.text) : contentOfHtml(newHtml);
  const before = [
    ...(html === null ? [] : [contentOfHtml(html)]),
    contentOfText(old.text),
  ];
  for (const content of before) {
    // Too many tags to be read: nobody can say what is in them.
    for (const kind of content === null || now === null
      ? (["other"] as const)
      : lostOf(content, now, isTextAlone && html !== null)) {
      add(kind);
    }
  }
  return kindsSaid(found);
};
