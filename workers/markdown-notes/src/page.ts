// The page's side of the history: every file with its versions, followed through its names, and
// bringing one back as a new version in the person's name.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { current, deviceAuthor, vaultIo } from "./context.ts";
import {
  bringBack,
  checkNote,
  NoteExists,
  NoteNotFound,
  NotInFormat,
  onChange,
  pageNotes,
  pageText,
  pageVersions,
  RevisionNotFound,
} from "./contracts.ts";
import { erasedOf } from "./erased.ts";
import { absorbFolder } from "./folder.ts";
import { git } from "./git.ts";
import { isKnowledge } from "./keeping.ts";
import { aboutOf, byPerson, isReserved, personActor } from "./knowledge.ts";
import { EMPTY, lineageOf } from "./lineage.ts";
import type { Deletion, Note } from "./lineage.ts";
import { exclusively, fileAt } from "./repository.ts";
import { write } from "./writes.ts";

/** The person, at the page: a device of theirs, as the history sees it. */
const PERSON = deviceAuthor("console", "iii");

/** A file by the change that made it: its name may change, that never does. */
const idOf = ({ versions: [first] }: Note) =>
  first === undefined ? "" : `${first.at.commit}:${first.path}`;

const madeBy = ({ by, name, time }: Deletion) => ({ by, name, time });

const lastOf = (note: Note) => note.deleted ?? note.versions.at(-1)?.at;

/** The files as they are now, what was changed in the folder by hand taken in first. */
const files = (dir: string) =>
  vaultIo(exclusively(absorbFolder(dir).pipe(Effect.andThen(lineageOf(dir)))));

const byId = (notes: readonly Note[], id: string) => {
  const note = notes.find((each) => idOf(each) === id);
  return note === undefined
    ? Effect.fail(new NoteNotFound({ path: id.slice(id.indexOf(":") + 1) }))
    : Effect.succeed(note);
};

/** The version of `note` that `commit` made. */
const madeAt = (note: Note, commit: string) => {
  const version = note.versions.findLast(({ at }) => at.commit === commit);
  return version === undefined
    ? Effect.fail(new RevisionNotFound({ revision: commit }))
    : Effect.succeed(version);
};

/** More than this is no note to read on a page. */
const MOST_SHOWN = 1_048_576;

const textOf = (bytes: Buffer | undefined) => {
  if (bytes === undefined || bytes.length > MOST_SHOWN) {
    return null;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};

const blobOf = (dir: string, blob: string) =>
  git(dir, ["cat-file", "blob", blob], { accept: [128] }).pipe(
    Effect.map(({ exit, stdout }) => (exit === 0 ? stdout : undefined))
  );

export const pageNotesLive = implement(pageNotes, () =>
  Effect.gen(function* pageNotesHandler() {
    const log = yield* EvlogLogger;
    const { dir, values } = yield* current;
    const notes = (yield* files(dir)).flatMap((note) => {
      const last = lastOf(note);
      return last === undefined ||
        (isKnowledge(values) && isReserved(note.path))
        ? []
        : [
            {
              ...madeBy(last),
              deleted: note.deleted !== undefined,
              id: idOf(note),
              path: note.path,
              versions: note.versions.length,
            },
          ];
    });
    log.set({ notes: { notes: notes.length } });
    return {
      notes: notes.toSorted((one, other) => other.time.localeCompare(one.time)),
    };
  })
);

export const pageVersionsLive = implement(pageVersions, ({ id }) =>
  Effect.gen(function* pageVersionsHandler() {
    const log = yield* EvlogLogger;
    const { dir, values } = yield* current;
    const note = yield* byId(yield* files(dir), id);
    const erased = yield* erasedOf(dir);
    log.set({
      notes: { path: note.path, versions: note.versions.length },
    });
    const isThere = note.deleted === undefined;
    const text =
      isThere && isKnowledge(values)
        ? textOf(yield* vaultIo(blobOf(dir, note.blob)))
        : null;
    return {
      checked: text === null ? null : (aboutOf(text)?.checked ?? null),
      deleted: note.deleted === undefined ? null : madeBy(note.deleted),
      path: note.path,
      versions: note.versions
        .map(({ at, blob, path }) => ({
          ...madeBy(at),
          commit: at.commit,
          erased: blob !== EMPTY && erased.has(blob),
          now: isThere && at === note.versions.at(-1)?.at,
          path,
          same: isThere && blob === note.blob,
        }))
        .toReversed(),
    };
  })
);

export const pageTextLive = implement(pageText, ({ commit, id }) =>
  Effect.gen(function* pageTextHandler() {
    const log = yield* EvlogLogger;
    const { dir } = yield* current;
    const note = yield* byId(yield* files(dir), id);
    const { blob, path } = yield* madeAt(note, commit);
    log.set({ notes: { path, revision: commit } });
    return { text: textOf(yield* vaultIo(blobOf(dir, blob))) };
  })
);

export const bringBackLive = implement(bringBack, ({ commit, id }) =>
  write(
    "markdown-notes::page::bring-back",
    ({ dir, head }) =>
      Effect.gen(function* planBringBack() {
        const note = yield* byId(yield* lineageOf(dir), id);
        const { blob } = yield* madeAt(note, commit);
        const bytes = yield* blobOf(dir, blob);
        if (bytes === undefined) {
          return yield* new RevisionNotFound({ revision: commit });
        }
        const isGone = note.deleted !== undefined;
        // Another file may have taken its place since: it keeps it.
        if (
          isGone &&
          head !== undefined &&
          (yield* fileAt(dir, head, note.path)) !== undefined
        ) {
          return yield* new NoteExists({ path: note.path });
        }
        return {
          created: isGone,
          edits: [{ content: bytes, path: note.path }],
          path: note.path,
          size: bytes.length,
          textFrom: commit,
        };
      }),
    PERSON
  )
);

export const checkNoteLive = implement(checkNote, ({ commit, id }) =>
  write(
    "markdown-notes::page::check",
    ({ dir, values }) =>
      Effect.gen(function* planCheck() {
        const note = yield* byId(yield* lineageOf(dir), id);
        if (note.deleted !== undefined) {
          return yield* new NoteNotFound({ path: note.path });
        }
        // What came after the version they saw, they have not checked.
        if (note.versions.at(-1)?.at.commit !== commit) {
          return yield* new RevisionNotFound({ revision: commit });
        }
        const text = textOf(yield* blobOf(dir, note.blob));
        const checked =
          text === null || !isKnowledge(values)
            ? undefined
            : byPerson(text, {
                at: new Date().toISOString(),
                by: personActor(values.personName),
              });
        if (checked === undefined) {
          return yield* new NotInFormat({ path: note.path });
        }
        const bytes = Buffer.from(checked);
        return {
          created: false,
          edits: [{ content: bytes, path: note.path }],
          path: note.path,
          size: bytes.length,
        };
      }),
    PERSON
  )
);

export const onChangeLive = implement(onChange, (change) =>
  Effect.succeed(change)
);

export const paged = [
  pageNotesLive,
  pageVersionsLive,
  pageTextLive,
  bringBackLive,
  checkNoteLive,
  onChangeLive,
] as const;
