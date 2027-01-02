// The marks on notes in the Open Knowledge Format, where the setting asks for it: what an agent
// writes gets its mark as it is written, and where Git put a text together (an edit of an older
// version, a settled conflict) the marks are set on what came out, before it lands. A text brought back or
// moved stays what it was, its marks included: they were made on exactly that text.
import { Effect } from "effect";

import { BadPath, NotInFormat } from "./contract/failures.ts";
import {
  ABOUT_ALL,
  aboutOf,
  agentActor,
  byAgent,
  isReserved,
} from "./knowledge.ts";
import { changedBetween, fileAt, treeWith } from "./repository.ts";
import type { Edit, Finish } from "./repository.ts";
import type { Settings } from "./settings.ts";
import { together } from "./together.ts";

export const isKnowledge = ({ format }: Settings) => format === "knowledge";

/** The vault a change goes into, and what it says now. */
interface Kept {
  readonly dir: string;
  readonly head: string | undefined;
  readonly values: Settings;
}

const markOf = ({ agentName }: Settings) => ({
  at: new Date().toISOString(),
  by: agentActor(agentName),
});

const isNote = (path: string) => /\.md$/iu.test(path) && !isReserved(path);

const textAt = (dir: string, commit: string | undefined, path: string) =>
  commit === undefined
    ? Effect.succeed(undefined)
    : fileAt(dir, commit, path).pipe(
        Effect.map((bytes) => bytes?.toString("utf-8"))
      );

/** Fails for a file the format keeps for itself. */
export const mayWrite = (values: Settings, path: string) =>
  isKnowledge(values) && isReserved(path)
    ? Effect.fail(
        new BadPath({
          path,
          reason:
            "the format keeps this name for itself; give the note another",
        })
      )
    : Effect.void;

/** The version of the format, written once into the top folder. */
const aboutAll = (dir: string, head: string | undefined) =>
  textAt(dir, head, "index.md").pipe(
    Effect.map((there): Edit[] =>
      there === undefined
        ? [{ content: Buffer.from(ABOUT_ALL), path: "index.md" }]
        : []
    )
  );

/**
 * An agent's edits on `head` as they are kept. A text that is no note of the format, such as one of
 * the person's that an agent adds to, stays as it is; so does a text brought back or moved.
 */
export const marked = (
  { dir, head, values }: Kept,
  edits: readonly Edit[],
  /** Whether the agent wrote any of it, and did not only move it or bring it back. */
  isWritten: boolean
) =>
  Effect.gen(function* markedEffect() {
    if (!isKnowledge(values)) {
      return edits;
    }
    const mark = markOf(values);
    const kept: Edit[] = [];
    for (const { content, path } of edits) {
      yield* mayWrite(values, path);
      const text =
        content === null || !isWritten || !isNote(path)
          ? undefined
          : byAgent(
              content.toString("utf-8"),
              mark,
              yield* textAt(dir, head, path)
            );
      kept.push({
        content: text === undefined ? content : Buffer.from(text),
        path,
      });
    }
    return [...kept, ...(yield* aboutAll(dir, head))];
  });

/** Fails for a whole text by an agent that is no note of the format, where the setting wants one. */
export const mustFit = (values: Settings, text: string, path: string) =>
  isKnowledge(values) && !isReserved(path) && aboutOf(text) === undefined
    ? Effect.fail(new NotInFormat({ path }))
    : Effect.void;

/**
 * What an agent's whole new text for a note it read at `revision` makes of the note as it is now,
 * marked, or undefined when that is not to be had here: the note has gone or moved, has no header, or
 * both changed the same lines. Its marks are made the same on all three sides first, or they would
 * clash where the texts do not.
 */
const onTop = (
  { dir, values }: Kept,
  content: string,
  before: string | undefined,
  now: string | undefined
) =>
  Effect.gen(function* onTopEffect() {
    const mark = markOf(values);
    if (now === undefined || before === undefined || now === before) {
      return now === undefined ? undefined : byAgent(content, mark, now);
    }
    const last = aboutOf(now)?.written ?? mark;
    const [mine, old, theirs] = [now, before, content].map((text) =>
      byAgent(text, last, now)
    );
    if (mine === undefined || old === undefined || theirs === undefined) {
      return;
    }
    const merged = yield* together(dir, { before: old, mine, theirs });
    return merged === undefined ? undefined : byAgent(merged, mark, now);
  });

/**
 * An agent's whole new text for a note it read at `revision`, and what the change stands on. Mostly
 * that is `head`, and the text has its marks at once, also where the note has changed since and both
 * fit together. Else git decides what becomes of it, and `finishing` sets the marks on what lands. It
 * goes there with no check: one that waits as a conflict was checked by nobody.
 */
export const edited = (
  kept: Kept,
  {
    content,
    path,
    revision,
  }: {
    readonly content: string;
    readonly path: string;
    readonly revision: string;
  }
) =>
  Effect.gen(function* editedEffect() {
    const { dir, head, values } = kept;
    if (!isKnowledge(values)) {
      return { base: revision, text: content };
    }
    yield* mayWrite(values, path);
    yield* mustFit(values, content, path);
    const now = yield* textAt(dir, head, path);
    const before = yield* textAt(dir, revision, path);
    const text = yield* onTop(kept, content, before, now);
    if (text !== undefined && head !== undefined) {
      return { base: head, text };
    }
    const last = aboutOf(now ?? before ?? "")?.written ?? markOf(values);
    return {
      base: revision,
      text: byAgent(content, last, undefined) ?? content,
    };
  });

/**
 * Sets the marks where git put an agent's change together with what came meanwhile, before it lands:
 * a check the person made since would else stand on words of the agent's. Every note the change
 * leaves otherwise than the vault has it is the agent's as it is now.
 */
export const finishing =
  (dir: string, values: Settings): Finish =>
  (head, tree) =>
    Effect.gen(function* finishingEffect() {
      if (!isKnowledge(values)) {
        return tree;
      }
      const mark = markOf(values);
      const edits: Edit[] = [];
      const paths = yield* changedBetween(dir, head, tree);
      for (const path of paths.filter(isNote)) {
        const text = yield* textAt(dir, tree, path);
        const kept =
          text === undefined
            ? undefined
            : byAgent(text, mark, yield* textAt(dir, head, path));
        if (kept !== undefined) {
          edits.push({ content: Buffer.from(kept), path });
        }
      }
      return edits.length === 0 ? tree : yield* treeWith(dir, tree, edits);
    });
