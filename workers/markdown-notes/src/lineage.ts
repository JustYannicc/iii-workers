// Which stored texts belong to which note. Git knows paths and texts, not notes: a rename is one
// path gone and another come, and a note deleted and written anew under its old name is another
// note. This walks main from its start, one landed change after the other, and follows each note
// through the names it had, so a moved note is not a deleted one, and what a deleted note ever said
// can be told from what the others did. Read-only; ids, paths and names, never text.
import { Effect } from "effect";

import { agent, deviceAuthor } from "./context.ts";
import { bringBack, restore } from "./contracts.ts";
import { gitFields, gitText } from "./git.ts";
import { MAIN, TEXT_FROM } from "./repository.ts";

/** Who took a note away, by the address the worker gives each author. */
export type Remover = "agent" | "device" | "folder";

export interface Deletion {
  readonly by: Remover;
  /** The author's name: the device's, the agents', or the notes folder's. */
  readonly name: string;
  readonly time: string;
}

/** A change that landed on main, and who made it. */
export interface Change extends Deletion {
  readonly commit: string;
  /** Its place among them, the oldest first. */
  readonly order: number;
}

/** One text a note had: who gave it that, and where the note was then. */
export interface Version {
  readonly at: Change;
  readonly blob: string;
  readonly path: string;
}

export interface Note {
  /** Where it is, or was last. */
  path: string;
  /** Its text now, or the last it had. */
  blob: string;
  /** Every text it had on main, by blob id. */
  readonly blobs: Set<string>;
  /** Every path it had on main, the last one last. */
  readonly paths: Set<string>;
  /** Those of them that did not come from an agent: what the person knows it by. */
  readonly given: Set<string>;
  /** Each change of it on main, the oldest first; a move is one too. */
  versions: Version[];
  deleted: Deletion | undefined;
}

interface FileChange {
  readonly path: string;
  readonly before: string | undefined;
  readonly after: string | undefined;
}

interface Step {
  readonly by: Change;
  /** Whether it brought a text back: only the worker writes such a message. */
  readonly bringsBack: boolean;
  /** The change that text is from, where the message says it. */
  readonly textFrom: string;
  readonly changes: FileChange[];
}

const RECORD = "\u001E";
const UNIT = "\u001F";
const NONE = /^0+$/u;
/** The blob of an empty file: it says nothing, so two notes that are empty have nothing in common. */
export const EMPTY = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

/**
 * How many bytes a text has to have more of for it to tell a note by. Two notes have the same few
 * lines by chance, such as two days' notes made from one template: they stay two.
 */
const TELLING = 200;

const AGENT = agent("").email;
/** What every device's address ends with. */
const DEVICE = deviceAuthor("", "").email;

const removerOf = (email: string): Remover => {
  if (email.endsWith(DEVICE)) {
    return "device";
  }
  return email === AGENT ? "agent" : "folder";
};

/** How the message of a change begins that brought a text back (`write`, writes.ts). */
const BROUGHT = [
  restore.id,
  bringBack.id,
  // What they were called before, in the changes of a vault from then.
  "obsidian::restore",
  "obsidian::page::bring-back",
].map((id) => `${id} `);

/** What each change that landed on main did to the files, the oldest first. */
const stepsOf = (dir: string) =>
  gitFields(
    dir,
    [
      "log",
      "-z",
      "--reverse",
      "--first-parent",
      "-m",
      "--raw",
      "--no-renames",
      "--no-abbrev",
      `--format=${RECORD}%ae${UNIT}%an${UNIT}%cI${UNIT}%H${UNIT}%s${UNIT}%(trailers:key=${TEXT_FROM},valueonly)`,
      MAIN,
    ],
    { accept: [128] }
  ).pipe(
    Effect.map((fields) => {
      const steps: Step[] = [];
      let raw: readonly string[] | undefined;
      for (const field of fields) {
        const text = field.replace(/^\n+/u, "");
        if (raw !== undefined) {
          // ":<old mode> <new mode> <old blob> <new blob> <status>"
          const [before = "", after = ""] = raw.slice(2, 4);
          steps.at(-1)?.changes.push({
            after: NONE.test(after) ? undefined : after,
            before: NONE.test(before) ? undefined : before,
            path: field,
          });
          raw = undefined;
        } else if (text.startsWith(RECORD)) {
          const [
            email = "",
            name = "",
            time = "",
            commit = "",
            said = "",
            textFrom = "",
          ] = text.slice(1).split(UNIT);
          steps.push({
            by: {
              by: removerOf(email),
              commit: commit.trim(),
              name,
              order: steps.length,
              time: time.trim(),
            },
            bringsBack: BROUGHT.some((begins) => said.startsWith(begins)),
            changes: [],
            textFrom: textFrom.trim(),
          });
        } else if (text.startsWith(":")) {
          raw = text.split(" ");
        }
      }
      return steps;
    })
  );

/** Of the texts that came more than once, those long enough to tell a note by. */
const tellingOf = (dir: string, steps: readonly Step[]) =>
  Effect.gen(function* tellingOfEffect() {
    const once = new Set<string>();
    const again = new Set<string>();
    for (const { after } of steps.flatMap(({ changes }) => changes)) {
      if (after !== undefined) {
        (once.has(after) ? again : once).add(after);
      }
    }
    if (again.size === 0) {
      return again;
    }
    // One that was erased answers "missing", which is no size.
    const sizes = yield* gitText(
      dir,
      ["cat-file", "--batch-check=%(objectname) %(objectsize)"],
      { input: [...again].map((blob) => `${blob}\n`).join("") }
    );
    return new Set(
      sizes.split("\n").flatMap((line) => {
        const [blob = "", size = ""] = line.split(" ");
        return Number(size) > TELLING ? [blob] : [];
      })
    );
  });

/** The names a note had besides `path`, those the person gave first, each lot with the last first. */
export const otherNames = (notes: readonly Note[], path: string) => {
  const names = notes.flatMap(({ paths }) => [...paths].toReversed());
  const given = new Set(notes.flatMap((note) => [...note.given]));
  return [
    ...new Set([
      ...names.filter((name) => given.has(name)),
      ...names.filter((name) => !given.has(name)),
    ]),
  ].filter((name) => name !== path);
};

/**
 * The note that went and has this text: one that went with it is that note, moved; one that went
 * before is that note, brought back to a place of its own, or anywhere if the text tells it. An
 * older text of it tells it only when it was brought back: a note written anew from the same
 * template is another one, and the one that was deleted has to stay in the bin. Two that were deleted
 * at one place may share a text, so the change it is from says which of them came back.
 */
const sameAs = (
  after: string,
  path: string,
  gone: readonly Note[],
  notes: readonly Note[],
  {
    bringsBack,
    telling,
    textFrom,
  }: {
    bringsBack: boolean;
    telling: ReadonlySet<string>;
    textFrom: string;
  }
) => {
  const source = bringsBack
    ? notes.find(({ paths, versions }) =>
        versions.some(
          ({ at, blob }) =>
            at.commit === textFrom && blob === after && paths.has(path)
        )
      )
    : undefined;
  if (source !== undefined) {
    // One that is still there, at another place, goes on there: this is a copy.
    return source.deleted === undefined ? undefined : source;
  }
  const went = ({ blob, deleted }: Note) =>
    after !== EMPTY && blob === after && deleted !== undefined;
  return (
    gone.find(went) ??
    notes.findLast((each) => went(each) && each.paths.has(path)) ??
    (bringsBack && after !== EMPTY
      ? notes.findLast(
          ({ blobs, deleted, paths }) =>
            deleted !== undefined && paths.has(path) && blobs.has(after)
        )
      : undefined) ??
    (telling.has(after) ? notes.findLast(went) : undefined)
  );
};

/** What `note` was called and had, `twin` was called and had before. */
const goesOnAs = (note: Note, twin: Note) => {
  for (const blob of note.blobs) {
    twin.blobs.add(blob);
  }
  const later = [...twin.paths];
  twin.paths.clear();
  for (const path of [...note.paths, ...later]) {
    twin.paths.delete(path);
    twin.paths.add(path);
  }
  for (const path of note.given) {
    twin.given.add(path);
  }
  twin.versions = [...note.versions, ...twin.versions].toSorted(
    (one, other) => one.at.order - other.at.order
  );
};

/** Follows each note through the steps; `telling` are the texts it may be told by at another place. */
const follow = (steps: readonly Step[], telling: ReadonlySet<string>) => {
  const notes: Note[] = [];
  const live = new Map<string, Note>();
  const has = (note: Note, path: string, blob: string, at: Change) => {
    note.path = path;
    note.blob = blob;
    note.blobs.add(blob);
    note.paths.delete(path);
    note.paths.add(path);
    note.versions.push({ at, blob, path });
    if (at.by !== "agent") {
      note.given.add(path);
    }
    note.deleted = undefined;
    live.set(path, note);
  };
  for (const { bringsBack, by, changes, textFrom } of steps) {
    const gone: Note[] = [];
    for (const { after, path } of changes) {
      const note = after === undefined ? live.get(path) : undefined;
      if (note !== undefined) {
        live.delete(path);
        note.deleted = by;
        gone.push(note);
      }
    }
    for (const { after, path } of changes) {
      const note = live.get(path);
      if (after !== undefined && note !== undefined) {
        has(note, path, after, by);
      } else if (after !== undefined) {
        const same = sameAs(after, path, gone, notes, {
          bringsBack,
          telling,
          textFrom,
        });
        const next = same ?? {
          blob: after,
          blobs: new Set<string>(),
          deleted: undefined,
          given: new Set<string>(),
          path,
          paths: new Set<string>(),
          versions: [],
        };
        if (same === undefined) {
          notes.push(next);
        }
        has(next, path, after, by);
      }
    }
    // A move in two steps, the new name first: what is gone goes on under it.
    for (const note of gone) {
      const twin =
        note.deleted === undefined || !telling.has(note.blob)
          ? undefined
          : [...live.values()].findLast(({ blob }) => blob === note.blob);
      if (twin !== undefined) {
        goesOnAs(note, twin);
        notes.splice(notes.indexOf(note), 1);
      }
    }
  }
  return notes;
};

/** Every file main ever had, each once, whatever it was called; the oldest first. */
export const lineageOf = (dir: string) =>
  Effect.gen(function* lineageOfEffect() {
    const steps = yield* stepsOf(dir);
    return follow(steps, yield* tellingOf(dir, steps));
  });
