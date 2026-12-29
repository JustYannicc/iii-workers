// The texts taken out of the vault for good, by their ids, and what Git may still be asked where one
// is missing. A missing object is damage unless this list names it: only then may a tree be written
// or a merge made without it, so a repository that lost something else still says so.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import type { GitFailed } from "./git.ts";
import { git, gitText } from "./git.ts";

/** One id and the time a line. It is never shown: a short text can be guessed from its id. */
export const listAt = (dir: string) =>
  nodePath.join(dir, ".git", "obsidian-erased");

/** The blob id Git gives these bytes. */
export const blobId = (content: Buffer) =>
  createHash("sha1")
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest("hex");

/** The ids of every text erased from this vault. */
export const erasedOf = (dir: string) =>
  Effect.promise(async () => {
    const path = listAt(dir);
    const text = existsSync(path) ? await readFile(path, "utf-8") : "";
    return new Set(
      text.split("\n").flatMap((line) => {
        const [blob = ""] = line.split(" ");
        return /^[0-9a-f]{40}$/u.test(blob) ? [blob] : [];
      })
    );
  });

/** Of `blobs`, those the repository does not have. */
const missingOf = (dir: string, blobs: readonly string[]) =>
  gitText(dir, ["cat-file", "--batch-check=%(objectname)"], {
    input: blobs.map((blob) => `${blob}\n`).join(""),
  }).pipe(
    Effect.map((text) =>
      text
        .split("\n")
        .flatMap((line) =>
          line.endsWith(" missing") ? [line.split(" ")[0] ?? ""] : []
        )
    )
  );

/** Whether something of `blobs` is missing, and all of that was erased. */
const onlyErasedMissing = (dir: string, blobs: readonly string[]) =>
  Effect.gen(function* onlyErasedMissingEffect() {
    const erased = yield* erasedOf(dir);
    if (!blobs.some((blob) => erased.has(blob))) {
      return false;
    }
    const missing = yield* missingOf(dir, blobs);
    return missing.length > 0 && missing.every((blob) => erased.has(blob));
  });

/** The texts of every file at `commit`. */
export const textsAt = (dir: string, commit: string) =>
  gitText(dir, ["ls-tree", "-r", "--format=%(objectname)", commit]).pipe(
    Effect.map((text) => [...new Set(text.split("\n"))].filter(Boolean))
  );

/** Writes the index `env` names as a tree, also when what it names of an older revision was erased. */
export const writeTree = (dir: string, env: Readonly<Record<string, string>>) =>
  gitText(dir, ["write-tree"], { env }).pipe(
    Effect.catchTag("GitFailed", (failure) =>
      Effect.gen(function* writeWithoutErased() {
        const text = yield* gitText(dir, ["ls-files", "-s"], { env });
        const blobs = text.split("\n").map((line) => line.split(" ")[1] ?? "");
        return (yield* onlyErasedMissing(dir, blobs.filter(Boolean)))
          ? yield* gitText(dir, ["write-tree", "--missing-ok"], { env })
          : yield* failure;
      })
    )
  );

/**
 * Runs `otherwise` when `effect` fails because Git could not read a text of one of `commits` that
 * was erased; any other failure stays one.
 */
export const whereErased = <A, B, R>(
  effect: Effect.Effect<A, GitFailed, R>,
  dir: string,
  commits: Effect.Effect<readonly string[], GitFailed>,
  otherwise: () => Effect.Effect<B, GitFailed, R>
): Effect.Effect<A | B, GitFailed, R> =>
  effect.pipe(
    Effect.catchTag("GitFailed", (failure) =>
      Effect.gen(function* whereErasedEffect() {
        const blobs: string[] = [];
        for (const commit of yield* commits) {
          blobs.push(...(yield* textsAt(dir, commit)));
        }
        return (yield* onlyErasedMissing(dir, blobs))
          ? yield* otherwise()
          : yield* failure;
      })
    )
  );

/** Whether the repository has a text. */
export const isThere = (dir: string, blob: string) =>
  git(dir, ["cat-file", "-e", blob], { accept: [1, 128] }).pipe(
    Effect.map(({ exit }) => exit === 0)
  );
