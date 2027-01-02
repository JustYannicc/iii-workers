// The vault's working tree on disk, read: every path a caller gives is checked to stay inside it,
// and no file is read through a symlink. Writes go through the repository (repository.ts), never
// to these files directly. Nothing here reads settings; the handlers do.
import { constants } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import nodePath from "node:path";

import { Effect, Result } from "effect";

import type { Agents } from "./agents-folder.ts";
import {
  BadPath,
  FolderNotSet,
  FolderUnavailable,
  NoteNotFound,
} from "./contracts.ts";
import { gitUnavailable } from "./git.ts";
import { same } from "./links.ts";
import { keptOut } from "./rules.ts";
import { warnOfUnnamed } from "./warned.ts";

export interface Folder {
  /** The folder as set, resolved through symlinks. */
  readonly root: string;
  /** Excluded folders, compared as `same` does. */
  readonly excluded: readonly string[];
  /** Where agents make their notes. */
  readonly agents: Agents;
  /** Whether the notes are in the Open Knowledge Format. */
  readonly isKnowledge: boolean;
}

/** Whether a note is in an excluded folder, so list, search and backlinks leave it out. */
export const isExcluded = (folder: Folder, path: string) =>
  folder.excluded.some((excluded) => same(path).startsWith(`${excluded}/`));

export interface NoteFile {
  readonly path: string;
  readonly modified: string;
  readonly size: number;
}

const codeOf = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string"
    ? error.code
    : "UNKNOWN";

const io = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ catch: (error) => codeOf(error), try: run });

// Open flags are a bit set; neither creates a file, and both refuse a symlink in the note's place.
// oxlint-disable-next-line no-bitwise -- combining open flags
const READ_NO_SYMLINK = constants.O_RDONLY | constants.O_NOFOLLOW;

/** The file system does not let the worker read it. */
const isDenied = (code: string) => code === "EACCES" || code === "EPERM";

const unavailable = (code: string) => new FolderUnavailable({ code });

/** What a file system error on one note means to the caller. */
const noteFailure = (path: string) => (code: string) => {
  if (code === "ELOOP") {
    return new BadPath({ path, reason: "a symlink" });
  }
  return code === "ENOENT" || code === "EISDIR"
    ? new NoteNotFound({ path })
    : unavailable(code);
};

/**
 * The value, or undefined when the file is gone or became a symlink since it was listed; any other
 * failure is FolderUnavailable.
 */
const unlessMissing = <A>(effect: Effect.Effect<A, string>) =>
  effect.pipe(
    Effect.map((value): A | undefined => value),
    Effect.catchIf(
      // ENOTDIR: a file is where a folder of the path would be.
      (code) => code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP",
      () => Effect.succeed(undefined)
    ),
    Effect.mapError(unavailable)
  );

/** The folder from the settings, checked to exist. */
export const openFolder = (
  folder: string,
  excluded: readonly string[],
  agentsFolder: string,
  isKnowledge = false
) =>
  Effect.gen(function* openFolderEffect() {
    if (folder.trim() === "") {
      return yield* new FolderNotSet({ setting: "folder" });
    }
    if (!nodePath.isAbsolute(folder)) {
      return yield* unavailable("NOT_ABSOLUTE");
    }
    const root = yield* io(async () => await realpath(folder)).pipe(
      Effect.mapError(unavailable)
    );
    const info = yield* io(async () => await stat(root)).pipe(
      Effect.mapError(unavailable)
    );
    if (!info.isDirectory()) {
      return yield* unavailable("ENOTDIR");
    }
    const cleaned = excluded
      .map((entry) =>
        nodePath.posix.normalize(entry.replaceAll(/^\/+|\/+$/gu, ""))
      )
      .filter((entry) => entry !== "." && entry !== "")
      .map(same);
    return {
      agents: { name: agentsFolder.normalize("NFC") },
      excluded: cleaned,
      isKnowledge,
      root,
    } satisfies Folder;
  });

/**
 * A path a caller gave, as a file path relative to the vault: no absolute paths, no `..`, no part
 * starting with a dot (Obsidian's settings, .git, .trash), Unicode NFC.
 */
export const filePath = (given: string) =>
  Effect.gen(function* filePathEffect() {
    const bad = (reason: string) => new BadPath({ path: given, reason });
    const trimmed = given.trim().replaceAll("\\", "/");
    if (trimmed === "" || trimmed.includes("\0")) {
      return yield* bad("empty");
    }
    if (trimmed.startsWith("/") || /^[a-z]:/iu.test(trimmed)) {
      return yield* bad("absolute; give it relative to the vault");
    }
    const parts = trimmed
      .split("/")
      .filter((part) => part !== "" && part !== ".");
    if (parts.includes("..")) {
      return yield* bad("leaves the vault");
    }
    if (parts.some((part) => part.startsWith("."))) {
      return yield* bad("a hidden file or folder");
    }
    return parts.join("/").normalize("NFC");
  });

/**
 * A path a device sent, taken exactly as written, since it names a file on the device's disk: no
 * trimming or rewriting, and refused when it is empty, absolute, has an empty part, `..`, a
 * backslash or a part starting with a dot.
 */
export const devicePath = (given: string) =>
  Effect.gen(function* devicePathEffect() {
    const parts = given.split("/");
    const wrong =
      given === "" ||
      given.includes("\0") ||
      given.includes("\\") ||
      parts.some(
        (part) =>
          part === "" || part === "." || part === ".." || part.startsWith(".")
      );
    if (wrong) {
      return yield* new BadPath({
        path: given,
        reason: "not a path inside the vault",
      });
    }
    return given;
  });

/** A note's path: a file path with `.md` added when absent. */
export const notePath = (given: string) =>
  filePath(given).pipe(
    Effect.map((joined) =>
      joined.toLowerCase().endsWith(".md") ? joined : `${joined}.md`
    )
  );

const absolute = (folder: Folder, path: string) =>
  `${folder.root}${nodePath.sep}${path.split("/").join(nodePath.sep)}`;

const inside = (folder: Folder, real: string) =>
  real === folder.root || real.startsWith(`${folder.root}${nodePath.sep}`);

/**
 * Fails with BadPath when the nearest existing part of `path` is a symlink out of the folder, or in
 * a folder the worker cannot reach.
 */
export const staysInside = (folder: Folder, path: string, given: string) =>
  Effect.gen(function* staysInsideEffect() {
    const realOf = (candidate: string) =>
      Effect.gen(function* realOfEffect() {
        const real = yield* Effect.result(
          io(async () => await realpath(absolute(folder, candidate)))
        );
        if (Result.isFailure(real) && isDenied(real.failure)) {
          return yield* new BadPath({
            path: given,
            reason: "its folder cannot be reached",
          });
        }
        return yield* unlessMissing(Effect.fromResult(real));
      });
    let candidate = path;
    let real = yield* realOf(candidate);
    while (real === undefined && nodePath.posix.dirname(candidate) !== ".") {
      candidate = nodePath.posix.dirname(candidate);
      real = yield* realOf(candidate);
    }
    if (real !== undefined && !inside(folder, real)) {
      return yield* new BadPath({
        path: given,
        reason: "leaves the notes folder",
      });
    }
  });

const describe = (folder: Folder, path: string) =>
  io(async () => await stat(absolute(folder, path))).pipe(
    Effect.map((info): NoteFile => ({
      modified: info.mtime.toISOString(),
      path,
      size: info.size,
    }))
  );

/** What stands in a decoded name for bytes that are not UTF-8. */
const NO_UTF8 = "\uFFFD";

/**
 * Every note in the folder, excluded folders included (links still lead into them), skipping
 * hidden files and folders and what a rule keeps out of the vault, and not following symlinks. A
 * folder that cannot be read, or whose name is not UTF-8, counts as empty.
 */
export const allNotes = (folder: Folder) =>
  Effect.gen(function* allNotesEffect() {
    const found: string[] = [];
    const unnamed: string[] = [];
    const visit = (dir: string): Effect.Effect<void, FolderUnavailable> =>
      Effect.gen(function* visitEffect() {
        const entries = yield* io(
          async () =>
            await readdir(dir === "" ? folder.root : absolute(folder, dir), {
              withFileTypes: true,
            })
        ).pipe(
          Effect.catchIf(
            // Gone since it was listed, or listed under a name that is not UTF-8.
            (code) => dir !== "" && (isDenied(code) || code === "ENOENT"),
            (code) =>
              Effect.sync(() => {
                if (code === "ENOENT" && dir.includes(NO_UTF8)) {
                  unnamed.push(dir);
                }
                return [];
              })
          ),
          Effect.mapError(unavailable)
        );
        const folders: string[] = [];
        for (const entry of entries) {
          const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
          if (entry.name.startsWith(".")) {
            continue;
          }
          if (entry.isDirectory()) {
            folders.push(path);
          } else if (
            entry.isFile() &&
            entry.name.toLowerCase().endsWith(".md")
          ) {
            found.push(path);
          }
        }
        yield* Effect.forEach(folders, visit, {
          concurrency: 16,
          discard: true,
        });
      });
    yield* visit("");
    const out = yield* warnOfUnnamed(folder.root, unnamed.toSorted()).pipe(
      Effect.andThen(keptOut(folder.root, found)),
      Effect.mapError(gitUnavailable)
    );
    return found.filter((path) => !out.has(path)).toSorted();
  });

/** One file nobody may read stops only itself: it counts as gone. */
const unlessDenied = <A>(effect: Effect.Effect<A, string>) =>
  unlessMissing(
    Effect.mapError(effect, (code) => (isDenied(code) ? "ENOENT" : code))
  );

/**
 * Size and change time of every note, for the paths given. A note gone since, or in a folder whose
 * files cannot be reached, is left out.
 */
export const describeAll = (folder: Folder, paths: readonly string[]) =>
  Effect.forEach(paths, (path) => unlessDenied(describe(folder, path)), {
    concurrency: 16,
  }).pipe(Effect.map((files) => files.filter((file) => file !== undefined)));

/** A file's text and when it changed, from one open file that refuses a symlink (ELOOP). */
const readText = (folder: Folder, path: string) =>
  io(async () => {
    const handle = await open(absolute(folder, path), READ_NO_SYMLINK);
    try {
      const info = await handle.stat();
      const text = await handle.readFile("utf-8");
      return {
        modified: info.mtime.toISOString(),
        path,
        size: info.size,
        text,
      };
    } finally {
      await handle.close();
    }
  });

/**
 * Fails with BadPath when a folder on the way to `path` is a symlink: the note would have a second
 * name, under which what goes by its place (the agents' folder, an excluded one) says something
 * else. The disk may keep a name in another case or Unicode form than the path has it.
 */
const hasOneName = (folder: Folder, path: string) =>
  Effect.gen(function* hasOneNameEffect() {
    const at = absolute(folder, nodePath.posix.dirname(path));
    const real = yield* unlessMissing(io(async () => await realpath(at)));
    if (real !== undefined && same(real) !== same(nodePath.normalize(at))) {
      return yield* new BadPath({ path, reason: "in a symlinked folder" });
    }
  });

/** A note's text. A note deleted since it was listed reads as NoteNotFound. */
export const readNote = (folder: Folder, path: string) =>
  Effect.gen(function* readNoteEffect() {
    yield* staysInside(folder, path, path);
    yield* hasOneName(folder, path);
    return yield* readText(folder, path).pipe(
      Effect.mapError(noteFailure(path))
    );
  });

/** The texts of many notes at once, skipping notes deleted since they were listed or unreadable. */
export const readAll = (folder: Folder, paths: readonly string[]) =>
  Effect.forEach(
    paths,
    (path) =>
      unlessDenied(
        readText(folder, path).pipe(Effect.map(({ text }) => ({ path, text })))
      ),
    { concurrency: 16 }
  ).pipe(Effect.map((notes) => notes.filter((note) => note !== undefined)));

export const separated = (text: string) =>
  text.endsWith("\n") ? text : `${text}\n`;
