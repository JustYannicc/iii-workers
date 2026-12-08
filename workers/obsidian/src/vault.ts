// The notes folder on disk: every path an agent gives is checked to stay inside it, and every
// write either appends (O_APPEND, so an edit Obsidian or a sync tool makes at the same moment is
// kept) or creates without replacing, and never through a symlink. Nothing here reads settings
// or logs; the handlers do.
import { constants } from "node:fs";
import {
  mkdir,
  open,
  readdir,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import {
  BadPath,
  FolderNotSet,
  FolderUnavailable,
  NoteExists,
  NoteNotFound,
} from "./contracts.ts";
import { same } from "./links.ts";

export interface Folder {
  /** The folder as set, resolved through symlinks. */
  readonly root: string;
  /** Excluded folders, compared as `same` does. */
  readonly excluded: readonly string[];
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
const APPEND_NO_SYMLINK =
  // oxlint-disable-next-line no-bitwise -- combining open flags
  constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW;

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
      (code) => code === "ENOENT" || code === "ELOOP",
      () => Effect.succeed(undefined)
    ),
    Effect.mapError(unavailable)
  );

/** The folder from the settings, checked to exist. */
export const openFolder = (folder: string, excluded: readonly string[]) =>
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
    return { excluded: cleaned, root } satisfies Folder;
  });

/**
 * A path an agent gave, as a note path relative to the folder: no absolute paths, no `..`, no
 * part starting with a dot (Obsidian's settings, .git, .trash), `.md` added when absent.
 */
export const notePath = (given: string) =>
  Effect.gen(function* notePathEffect() {
    const bad = (reason: string) => new BadPath({ path: given, reason });
    const trimmed = given.trim().replaceAll("\\", "/");
    if (trimmed === "" || trimmed.includes("\0")) {
      return yield* bad("empty");
    }
    if (trimmed.startsWith("/") || /^[a-z]:/iu.test(trimmed)) {
      return yield* bad("absolute; give it relative to the notes folder");
    }
    const parts = trimmed
      .split("/")
      .filter((part) => part !== "" && part !== ".");
    if (parts.includes("..")) {
      return yield* bad("leaves the notes folder");
    }
    if (parts.some((part) => part.startsWith("."))) {
      return yield* bad("a hidden file or folder");
    }
    const joined = parts.join("/").normalize("NFC");
    return joined.toLowerCase().endsWith(".md") ? joined : `${joined}.md`;
  });

const absolute = (folder: Folder, path: string) =>
  `${folder.root}${nodePath.sep}${path.split("/").join(nodePath.sep)}`;

const inside = (folder: Folder, real: string) =>
  real === folder.root || real.startsWith(`${folder.root}${nodePath.sep}`);

/** Fails with BadPath when the nearest existing part of `path` is a symlink out of the folder. */
const staysInside = (folder: Folder, path: string, given: string) =>
  Effect.gen(function* staysInsideEffect() {
    const realOf = (candidate: string) =>
      unlessMissing(
        io(async () => await realpath(absolute(folder, candidate)))
      );
    let candidate = path;
    let real = yield* realOf(candidate);
    while (real === undefined && nodePath.posix.dirname(candidate) !== ".") {
      candidate = nodePath.posix.dirname(candidate);
      real = yield* realOf(candidate);
    }
    if (real !== undefined && !inside(folder, real)) {
      yield* new BadPath({ path: given, reason: "leaves the notes folder" });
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

/**
 * Every note in the folder, excluded folders included (links still lead into them), skipping
 * hidden files and folders and not following symlinks.
 */
export const allNotes = (folder: Folder) =>
  Effect.gen(function* allNotesEffect() {
    const found: string[] = [];
    const visit = (dir: string): Effect.Effect<void, FolderUnavailable> =>
      Effect.gen(function* visitEffect() {
        const entries = yield* io(
          async () =>
            await readdir(dir === "" ? folder.root : absolute(folder, dir), {
              withFileTypes: true,
            })
        ).pipe(Effect.mapError(unavailable));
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
    return found.toSorted();
  });

/** Size and change time of every note, for the paths given. A note gone since is left out. */
export const describeAll = (folder: Folder, paths: readonly string[]) =>
  Effect.forEach(paths, (path) => unlessMissing(describe(folder, path)), {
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

/** A note's text. A note deleted since it was listed reads as NoteNotFound. */
export const readNote = (folder: Folder, path: string) =>
  Effect.gen(function* readNoteEffect() {
    yield* staysInside(folder, path, path);
    return yield* readText(folder, path).pipe(
      Effect.mapError(noteFailure(path))
    );
  });

/** The texts of many notes at once, skipping notes deleted since they were listed. */
export const readAll = (folder: Folder, paths: readonly string[]) =>
  Effect.forEach(
    paths,
    (path) =>
      unlessMissing(
        readText(folder, path).pipe(Effect.map(({ text }) => ({ path, text })))
      ),
    { concurrency: 16 }
  ).pipe(Effect.map((notes) => notes.filter((note) => note !== undefined)));

export const separated = (text: string) =>
  text.endsWith("\n") ? text : `${text}\n`;

/**
 * Adds text at the end of an existing note, starting on a new line. One open file for the check,
 * the last byte and the write: no O_CREAT, so a note renamed a moment ago is not recreated, and
 * O_NOFOLLOW, so a symlink put in its place is refused.
 */
export const appendTo = (folder: Folder, path: string, text: string) =>
  Effect.gen(function* appendToEffect() {
    yield* staysInside(folder, path, path);
    const size = yield* io(async () => {
      const handle = await open(absolute(folder, path), APPEND_NO_SYMLINK);
      try {
        const before = await handle.stat();
        if (!before.isFile()) {
          throw Object.assign(new Error("not a file"), { code: "EISDIR" });
        }
        const last = Buffer.alloc(1);
        if (before.size > 0) {
          await handle.read(last, 0, 1, before.size - 1);
        }
        const gap = before.size === 0 || last[0] === 10 ? "" : "\n";
        await handle.write(`${gap}${separated(text)}`);
        const after = await handle.stat();
        return after.size;
      } finally {
        await handle.close();
      }
    }).pipe(Effect.mapError(noteFailure(path)));
    return { created: false, path, size };
  });

/** Creates a note that does not exist, and its folders. Never replaces a note. */
export const createNote = (folder: Folder, path: string, content: string) =>
  Effect.gen(function* createNoteEffect() {
    yield* staysInside(folder, path, path);
    const target = absolute(folder, path);
    const parent = nodePath.posix.dirname(path);
    if (parent !== ".") {
      yield* io(
        async () => await mkdir(absolute(folder, parent), { recursive: true })
      ).pipe(Effect.mapError(unavailable));
      yield* staysInside(folder, parent, path);
    }
    yield* io(async () => {
      await writeFile(target, content, { flag: "wx" });
    }).pipe(
      Effect.mapError((code) =>
        code === "EEXIST" ? new NoteExists({ path }) : unavailable(code)
      )
    );
    const after = yield* describe(folder, path).pipe(
      Effect.mapError(unavailable)
    );
    return { created: true, path, size: after.size };
  });
