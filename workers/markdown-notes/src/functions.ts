// The handlers. Each puts the note's path and what it counted on its wide event, never a note's
// text or a search's words: notes are private, and wide events are kept and searched.
import nodePath from "node:path";

import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { isUnchecked } from "./agents-folder.ts";
import { current } from "./context.ts";
import { backlinks, list, NoteNotFound, read, search } from "./contracts.ts";
import { aboutOf, isReserved } from "./knowledge.ts";
import { indexNotes, linkName, linksIn, same } from "./links.ts";
import { hasTag, propertiesOf, tagsOf } from "./markdown.ts";
import {
  allNotes,
  describeAll,
  isExcluded,
  notePath,
  readAll,
  readNote,
} from "./vault.ts";
import type { Folder, NoteFile } from "./vault.ts";

/** The notes list, search and backlinks look at: all but those in excluded folders. */
export const visible = (folder: Folder, paths: readonly string[]) =>
  paths.filter(
    (path) =>
      !isExcluded(folder, path) && !(folder.isKnowledge && isReserved(path))
  );

export const titleOf = (path: string) =>
  nodePath.posix.basename(path, nodePath.posix.extname(path));
/** A note as the lists show it; `text` is what it says, for the check a person left in it. */
export const summary = (folder: Folder, file: NoteFile, text: string) => ({
  ...file,
  title: titleOf(file.path),
  unchecked:
    isUnchecked(folder.agents, file.path) ||
    (folder.isKnowledge && aboutOf(text)?.checked !== true),
});

/** The text of each of these notes by its path, read only where the check in it is asked for. */
const textsOf = (folder: Folder, paths: readonly string[]) =>
  (folder.isKnowledge ? readAll(folder, paths) : Effect.succeed([])).pipe(
    Effect.map((notes) => new Map(notes.map(({ path, text }) => [path, text])))
  );
const cut = (text: string) =>
  text.length > 200 ? `${text.slice(0, 199)}…` : text;

interface Lines {
  readonly path: string;
  readonly lines: readonly { line: number; text: string }[];
}

/** Each note with its summary added, in the given order; a note gone since is left out. */
export const withSummaries = (folder: Folder, notes: readonly Lines[]) =>
  Effect.gen(function* withSummariesEffect() {
    const paths = notes.map(({ path }) => path);
    const files = yield* describeAll(folder, paths);
    const texts = yield* textsOf(folder, paths);
    const byPath = new Map(files.map((file) => [file.path, file]));
    return notes.flatMap(({ lines, path }) => {
      const file = byPath.get(path);
      return file === undefined
        ? []
        : [{ ...summary(folder, file, texts.get(path) ?? ""), lines }];
    });
  });

/**
 * The note a path or a [[link]] name means: the exact path when it exists, else the note the
 * name resolves to as a link from the top of the folder. Notes in excluded folders count: a link
 * still leads there.
 */
export const find = (folder: Folder, given: string) =>
  Effect.gen(function* findEffect() {
    const path = yield* notePath(linkName(given));
    const paths = yield* allNotes(folder);
    const index = indexNotes(paths);
    const found =
      index.exact(path) ??
      index.resolve({ markdown: false, target: path.slice(0, -3) }, "");
    if (found === undefined) {
      return yield* new NoteNotFound({ path: given });
    }
    return { index, path: found, paths };
  });

export const listLive = implement(list, ({ folder: under, limit = 100 }) =>
  Effect.gen(function* listHandler() {
    const log = yield* EvlogLogger;
    const { folder } = yield* current;
    let paths = visible(folder, yield* allNotes(folder));
    if (under !== undefined && under.trim() !== "") {
      const prefix = same((yield* notePath(under)).slice(0, -3));
      paths = paths.filter((path) => same(path).startsWith(`${prefix}/`));
    }
    const files = (yield* describeAll(folder, paths)).toSorted(
      (a, b) =>
        b.modified.localeCompare(a.modified) || a.path.localeCompare(b.path)
    );
    log.set({
      notes: {
        folder: under,
        listed: Math.min(limit, files.length),
        total: files.length,
      },
    });
    const shown = files.slice(0, limit);
    const texts = yield* textsOf(
      folder,
      shown.map(({ path }) => path)
    );
    return {
      notes: shown.map((file) =>
        summary(folder, file, texts.get(file.path) ?? "")
      ),
      total: files.length,
    };
  })
);

/** How often `word` occurs in `text`, counting up to 50. */
const occurrences = (text: string, word: string) => {
  let count = 0;
  for (
    let at = text.indexOf(word);
    at !== -1 && count < 50;
    at = text.indexOf(word, at + word.length)
  ) {
    count += 1;
  }
  return count;
};

/** The first three lines holding any of the words. */
const matchingLines = (text: string, words: readonly string[]) => {
  const lines: { line: number; text: string }[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    const lower = line.toLowerCase();
    if (words.some((word) => lower.includes(word))) {
      lines.push({ line: index + 1, text: cut(line.trim()) });
      if (lines.length === 3) {
        break;
      }
    }
  }
  return lines;
};

export const searchLive = implement(search, ({ limit, query }) =>
  Effect.gen(function* searchHandler() {
    const log = yield* EvlogLogger;
    const { folder, values } = yield* current;
    const words = [
      ...new Set(
        query
          .toLowerCase()
          .split(/\s+/u)
          .filter((word) => word !== "")
      ),
    ];
    log.set({
      notes: { search: { length: query.length, words: words.length } },
    });
    const notes = yield* readAll(
      folder,
      visible(folder, yield* allNotes(folder))
    );
    const wanted = words.filter(
      (word) => word.startsWith("#") && word.length > 1
    );
    const plain = words.filter((word) => !wanted.includes(word));
    const scored = notes.flatMap(({ path, text }) => {
      const name = path.toLowerCase();
      const body = text.toLowerCase();
      if (!plain.every((word) => name.includes(word) || body.includes(word))) {
        return [];
      }
      const noted = wanted.length === 0 ? [] : tagsOf(text);
      if (!wanted.every((word) => hasTag(noted, word.slice(1)))) {
        return [];
      }
      const score = words.reduce(
        (sum, word) =>
          sum + (name.includes(word) ? 10 : 0) + occurrences(body, word),
        0
      );
      return [{ path, score, text }];
    });
    // Lines are picked only for the notes returned.
    const best = scored
      .toSorted((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      .slice(0, limit ?? values.searchLimit)
      .map(({ path, text }) => ({ lines: matchingLines(text, words), path }));
    const matches = yield* withSummaries(folder, best);
    log.set({
      notes: {
        search: { matched: scored.length, returned: matches.length },
      },
    });
    return { matches, total: scored.length };
  })
);

export const readLive = implement(read, ({ path: given }) =>
  Effect.gen(function* readHandler() {
    const log = yield* EvlogLogger;
    const { folder, head } = yield* current;
    const { index, path } = yield* find(folder, given);
    log.set({ notes: { path, revision: head } });
    const note = yield* readNote(folder, path);
    const links: string[] = [];
    const unresolved: string[] = [];
    for (const link of linksIn(note.text)) {
      const target = index.resolve(link, path);
      if (target === undefined) {
        unresolved.push(link.target);
      } else {
        links.push(target);
      }
    }
    const unique = [...new Set(links)];
    log.set({
      notes: {
        links: unique.length,
        size: note.size,
        unresolved: unresolved.length,
      },
    });
    return {
      ...summary(folder, note, note.text),
      content: note.text,
      links: unique,
      properties: propertiesOf(note.text),
      // The working tree is main once its own changes are absorbed, so this is the text's revision.
      revision: head ?? "",
      tags: tagsOf(note.text),
      unresolved: [...new Set(unresolved)],
    };
  })
);

export const backlinksLive = implement(backlinks, ({ path: given }) =>
  Effect.gen(function* backlinksHandler() {
    const log = yield* EvlogLogger;
    const { folder } = yield* current;
    const { index, path, paths } = yield* find(folder, given);
    log.set({ notes: { path } });
    const notes = yield* readAll(
      folder,
      visible(folder, paths).filter((other) => other !== path)
    );
    // Any link to the note names it, as written or URL-encoded in a Markdown link: a note that
    // does not is not parsed.
    const title = same(titleOf(path));
    const names = [title, same(encodeURIComponent(titleOf(path)))];
    const linking = notes.flatMap(({ path: from, text }) => {
      const lower = same(text);
      if (!names.some((name) => lower.includes(name))) {
        return [];
      }
      const at = [
        ...new Set(
          linksIn(text)
            .filter((link) => index.resolve(link, from) === path)
            .map((link) => link.line)
        ),
      ];
      if (at.length === 0) {
        return [];
      }
      const lines = text.split("\n");
      return [
        {
          lines: at.map((line) => ({
            line,
            text: cut((lines[line - 1] ?? "").trim()),
          })),
          path: from,
        },
      ];
    });
    const found = yield* withSummaries(folder, linking);
    log.set({ notes: { backlinks: found.length } });
    return { backlinks: found, path };
  })
);

export const reads = [listLive, searchLive, readLive, backlinksLive] as const;
