// Taking a stored text out of the vault for good. The commits stay, so every revision, every
// device's place in the history and every other note go on as they were; only the text itself is
// gone from the repository, loose or packed, and whoever asks for it finds nothing. Which texts
// were erased is written down first (`.git/obsidian-erased`), so an erasing that was cut short is
// finished at the next start, a device that was away cannot send one again, and an older copy of
// the vault put back has them taken out again as long as that list is put beside it.
import { existsSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import { erasedOf, isThere, listAt, textsAt } from "./erased.ts";
import { git, gitText } from "./git.ts";
import { EMPTY } from "./lineage.ts";
import type { Note } from "./lineage.ts";
import { headOf } from "./repository.ts";
import { takingOf, weighed } from "./taking.ts";
import { ownText, replaceFile } from "./whole-file.ts";

const packFolder = (dir: string) =>
  nodePath.join(dir, ".git", "objects", "pack");

const indexesOverPacks = async (dir: string) => {
  const files = await readdir(packFolder(dir));
  return files
    .filter((file) => file.startsWith("multi-pack-index"))
    .map((file) => nodePath.join(packFolder(dir), file));
};

const packsOf = async (dir: string) => {
  const at = packFolder(dir);
  const files = existsSync(at) ? await readdir(at) : [];
  return files
    .filter((file) => file.endsWith(".idx"))
    .map((file) => nodePath.join(at, file.slice(0, -4)));
};

const removed = (path: string) =>
  Effect.promise(async () => {
    await rm(path, { force: true, recursive: true });
  });

/** Takes objects out of the repository, whether each is a file of its own or in a pack. */
const takeOut = (dir: string, blobs: ReadonlySet<string>) =>
  Effect.gen(function* takeOutEffect() {
    const packs = yield* Effect.promise(async () => await packsOf(dir));
    const holding: string[] = [];
    for (const pack of packs) {
      const index = yield* gitText(dir, ["show-index"], {
        input: yield* Effect.promise(async () => await readFile(`${pack}.idx`)),
      });
      const ids = index.split("\n").map((line) => line.split(" ")[1] ?? "");
      if (ids.some((id) => blobs.has(id))) {
        // A pack cannot lose one object: what else it holds goes into a new one first.
        const others = ids.filter((id) => id !== "" && !blobs.has(id));
        if (others.length > 0) {
          yield* git(
            dir,
            [
              "pack-objects",
              "-q",
              nodePath.join(nodePath.dirname(pack), "pack"),
            ],
            { input: others.map((id) => `${id}\n`).join("") }
          );
        }
        holding.push(pack);
      }
    }
    if (holding.length > 0) {
      // An index over all packs, from a `git gc` somebody ran, still names what the old ones had.
      const over = yield* Effect.promise(
        async () => await indexesOverPacks(dir)
      );
      for (const index of over) {
        yield* removed(index);
      }
    }
    for (const pack of holding) {
      // A pack is named by its objects, so the new one never has the old one's name.
      for (const ending of ["idx", "rev", "bitmap", "mtimes", "pack"]) {
        yield* removed(`${pack}.${ending}`);
      }
    }
    for (const blob of blobs) {
      yield* removed(
        nodePath.join(dir, ".git", "objects", blob.slice(0, 2), blob.slice(2))
      );
    }
  });

/**
 * The texts nothing refers to. A merge that clashes writes a file with both sides' lines, and a
 * write that was refused has stored its text by then: neither is in any revision, and both may hold
 * what is to be erased.
 */
const straysOf = (dir: string) =>
  Effect.gen(function* straysOfEffect() {
    const all = yield* gitText(dir, [
      "cat-file",
      "--batch-all-objects",
      "--batch-check=%(objecttype) %(objectname)",
    ]);
    const used = yield* gitText(dir, [
      "rev-list",
      "--objects",
      "--all",
      "--indexed-objects",
      "--missing=allow-any",
    ]);
    const reached = new Set(used.split("\n").map((line) => line.slice(0, 40)));
    return all
      .split("\n")
      .flatMap((line) => (line.startsWith("blob ") ? [line.slice(5)] : []))
      .filter((blob) => !reached.has(blob));
  });

/** Erases texts, but for the empty one and any the vault's files have now. Run it inside `exclusively`. */
export const eraseTexts = (dir: string, wanted: ReadonlySet<string>) =>
  Effect.uninterruptible(
    Effect.gen(function* eraseTextsEffect() {
      const head = yield* headOf(dir);
      const present = new Set(
        head === undefined ? [] : yield* textsAt(dir, head)
      );
      const blobs = new Set(
        [...wanted].filter((blob) => blob !== EMPTY && !present.has(blob))
      );
      const known = yield* erasedOf(dir);
      const fresh = [...blobs].filter((blob) => !known.has(blob));
      if (fresh.length > 0) {
        const time = new Date().toISOString();
        const before = yield* Effect.promise(
          async () => await ownText(listAt(dir))
        );
        yield* replaceFile(
          listAt(dir),
          `${before}${fresh.map((blob) => `${blob} ${time}\n`).join("")}`
        );
      }
      const stored: string[] = [];
      for (const blob of blobs) {
        if (yield* isThere(dir, blob)) {
          stored.push(blob);
        }
      }
      const strays = blobs.size === 0 ? [] : yield* straysOf(dir);
      if (stored.length + strays.length > 0) {
        yield* takeOut(dir, new Set([...stored, ...strays]));
      }
      return stored.length;
    })
  );

/** Takes out again what the list names and the repository has: after a crash, or an older copy put back. */
export const eraseAgain = (dir: string) =>
  Effect.gen(function* eraseAgainEffect() {
    const known = yield* erasedOf(dir);
    return known.size === 0 ? 0 : yield* eraseTexts(dir, known);
  });

const DAY_MS = 86_400_000;

/** When a deleted note goes for good by itself, or null when only a person can say so. */
export const goesAt = (note: Note, days: number) =>
  note.deleted?.by === "device"
    ? new Date(Date.parse(note.deleted.time) + days * DAY_MS).toISOString()
    : null;

/** Erases what the person deleted on a device longer ago than `days`. Run it inside `exclusively`. */
export const emptyBin = (dir: string, days: number, now: Date) => {
  const isDue = (note: Note) => {
    const at = goesAt(note, days);
    return at !== null && at <= now.toISOString();
  };
  return Effect.gen(function* emptyBinEffect() {
    const all = yield* weighed(dir);
    const erased = new Set(all.erased);
    let gone = 0;
    for (const note of all.notes) {
      if (isDue(note) && !erased.has(note.blob)) {
        const { texts } = takingOf({ ...all, erased }, note, "take", isDue);
        gone += (yield* eraseTexts(dir, texts)) > 0 ? 1 : 0;
        for (const blob of texts) {
          erased.add(blob);
        }
      }
    }
    return gone;
  });
};
