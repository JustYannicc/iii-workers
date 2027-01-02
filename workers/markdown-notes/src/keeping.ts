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
const mayWrite = (path: string) =>
  isReserved(path)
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
      yield* mayWrite(path);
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
 * An agent's whole new text for a note it read at `revision`, and what the change stands on. Where
 * the note is still what it was then, that is `head`, and the text has its marks at once. Where it
 * has changed since, git puts the two together and `finishing` sets the marks on what comes out. Until
 * then the text has the mark the note has now, so that line is no clash, and no check: one that waits
 * as a conflict was checked by nobody.
 */
export const edited = (
  { dir, head, values }: Kept,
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
    if (!isKnowledge(values)) {
      return { base: revision, text: content };
    }
    yield* mayWrite(path);
    yield* mustFit(values, content, path);
    const now = yield* textAt(dir, head, path);
    const isSame =
      now !== undefined && now === (yield* textAt(dir, revision, path));
    const mark = isSame
      ? markOf(values)
      : ((now === undefined ? undefined : aboutOf(now)?.written) ?? {
          at: new Date(0).toISOString(),
          by: agentActor(values.agentName),
        });
    return {
      base: isSame && head !== undefined ? head : revision,
      text: byAgent(content, mark, isSame ? now : undefined) ?? content,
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
