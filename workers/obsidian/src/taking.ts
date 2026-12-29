// What erasing a note would take, and what of it stays. The person is told of it before they say yes,
// and the call says it back: nothing goes that they were not told of. Read-only.
import { createHash } from "node:crypto";

import { Effect } from "effect";

import { erasedOf } from "./erased.ts";
import { gitFields, gitText } from "./git.ts";
import { EMPTY, lineageOf, otherNames } from "./lineage.ts";
import type { Note } from "./lineage.ts";

/** Every text any commit put at a path, on main or beside it: a device's push, a change that waits. */
const besideMain = (dir: string) =>
  gitFields(dir, [
    "log",
    "-z",
    "--all",
    "-m",
    "--raw",
    "--no-renames",
    "--no-abbrev",
    "--format=",
  ]).pipe(
    Effect.map((fields) => {
      const found: { blob: string; path: string }[] = [];
      for (let at = 0; at + 1 < fields.length; at += 2) {
        // ":<old mode> <new mode> <old blob> <new blob> <status>"
        const after = (fields[at] ?? "").trim().split(" ")[3] ?? "";
        found.push({ blob: after, path: fields[at + 1] ?? "" });
      }
      return found.filter(({ blob }) => !/^0+$/u.test(blob));
    })
  );

/** The texts of the files each waiting conflict changed, and what it changed them from. */
const waitingTexts = (dir: string) =>
  Effect.gen(function* waitingTextsEffect() {
    const refs = yield* gitText(dir, [
      "for-each-ref",
      "--format=%(objectname)",
      "refs/conflicts/",
    ]);
    const texts: string[] = [];
    for (const commit of refs.split("\n").filter(Boolean)) {
      const fields = yield* gitFields(dir, [
        "diff-tree",
        "-r",
        "-z",
        "--no-renames",
        `${commit}^`,
        commit,
      ]);
      for (const field of fields.filter((each) => each.startsWith(":"))) {
        texts.push(...field.split(" ").slice(2, 4));
      }
    }
    return texts;
  });

/** What an erasing is weighed by, read once. */
interface Weighed {
  readonly notes: readonly Note[];
  readonly beside: readonly { readonly blob: string; readonly path: string }[];
  /** The texts a waiting conflict needs until the person has chosen. */
  readonly waiting: ReadonlySet<string>;
  readonly erased: ReadonlySet<string>;
}

export const weighed = (dir: string) =>
  Effect.gen(function* weighedEffect() {
    return {
      beside: yield* besideMain(dir),
      erased: yield* erasedOf(dir),
      notes: yield* lineageOf(dir),
      waiting: new Set(yield* waitingTexts(dir)),
    } satisfies Weighed;
  });

/** What erasing a note would take, as the person is told of it and as the call says it back. */
export interface Taking {
  /** Every other name it had, and those of deleted copies that go with it. */
  readonly also: readonly string[];
  /** The same for exactly the same names and texts, and for nothing else. */
  readonly check: string;
  /** How many of its texts stay. */
  readonly kept: number;
  readonly texts: ReadonlySet<string>;
}

/**
 * What erasing `note` takes: every text it ever had, under any of its names, and what was only ever
 * beside main at them. `current` keeps the text it has now. A text stays, and is counted, when a
 * waiting conflict needs it or another note has or had it. A deleted note that has no text but this
 * one's is a copy: it goes along, where `goesAlong` lets it, since each would else keep the other.
 */
export const takingOf = (
  { beside, erased, notes, waiting }: Weighed,
  note: Note,
  current: "keep" | "take",
  goesAlong: (copy: Note) => boolean = () => true
): Taking => {
  const own = new Set(note.blobs);
  own.delete(EMPTY);
  if (current === "keep") {
    own.delete(note.blob);
  }
  const copies: Note[] = [];
  const others = new Set<string>();
  for (const each of notes) {
    const left = [...each.blobs].filter(
      (blob) => blob !== EMPTY && !erased.has(blob)
    );
    if (each === note || left.length === 0) {
      continue;
    }
    if (
      each.deleted !== undefined &&
      left.every((blob) => own.has(blob) && !waiting.has(blob)) &&
      goesAlong(each)
    ) {
      copies.push(each);
    } else {
      for (const blob of left) {
        others.add(blob);
      }
    }
  }
  const paths = new Set([note, ...copies].flatMap((each) => [...each.paths]));
  for (const { blob, path } of beside) {
    // The note's text now is no older version, whoever else sent it.
    const stays = blob === EMPTY || (current === "keep" && blob === note.blob);
    if (paths.has(path) && !stays && !others.has(blob)) {
      own.add(blob);
    }
  }
  const going = [...own].filter((blob) => !erased.has(blob));
  const texts = going.filter((blob) => !others.has(blob) && !waiting.has(blob));
  const also = otherNames([note, ...copies], note.path);
  const check = createHash("sha256")
    .update(
      JSON.stringify([
        current,
        note.path,
        note.deleted ?? note.blob,
        also,
        texts.toSorted(),
      ])
    )
    .digest("hex")
    .slice(0, 32);
  return {
    also,
    check,
    kept: going.length - texts.length,
    texts: new Set(texts),
  };
};
