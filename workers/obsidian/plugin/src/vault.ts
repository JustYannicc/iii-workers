// The device's vault through Obsidian's public API, on laptop and phone alike: no Node. Text files
// are written with `Vault.process`, which applies the change only against the text the editor
// holds, so an edit typed during a sync is never overwritten; other files through the adapter.
// Every write and trash acts only while the file at the path is still the same file (Obsidian
// keeps one object per file, and a rename moves the object) and still holds what was checked.
import { asText, blobId } from "./bytes.ts";
import type { LocalVault } from "./types.ts";

/** A file as Obsidian names it: its path (which a rename changes) and its extension. */
export interface FileRef {
  readonly path: string;
  readonly extension: string;
}

/** What of Obsidian's `app.vault` the device's vault uses; Obsidian's own has all of it. */
export interface ObsidianFiles<F extends FileRef> {
  readonly getFiles: () => F[];
  readonly getFileByPath: (path: string) => F | null;
  /** Any file or folder at the path; only whether there is one is read. */
  readonly getAbstractFileByPath: (path: string) => object | null;
  readonly readBinary: (file: F) => Promise<ArrayBuffer>;
  readonly trash: (file: F, system: boolean) => Promise<void>;
  readonly createBinary: (path: string, data: ArrayBuffer) => Promise<object>;
  readonly createFolder: (path: string) => Promise<object>;
  readonly process: (
    file: F,
    change: (data: string) => string
  ) => Promise<string>;
  readonly modifyBinary: (file: F, data: ArrayBuffer) => Promise<void>;
  readonly adapter: {
    readonly exists: (path: string) => Promise<boolean>;
    readonly mkdir: (path: string) => Promise<void>;
    readonly writeBinary: (path: string, data: ArrayBuffer) => Promise<void>;
  };
}

const hidden = (path: string) =>
  path.split("/").some((part) => part.startsWith("."));

const isText = (file: FileRef) =>
  ["md", "canvas", "base", "txt", "csv", "json"].includes(file.extension);

/** The bytes in an ArrayBuffer of their own, as Obsidian's binary writes take them. */
const ownBuffer = (bytes: Uint8Array) => {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
};

const TRASH = ".trash";

export const obsidianVault = <F extends FileRef>(
  files: ObsidianFiles<F>
): LocalVault => {
  const fileAt = (path: string) => files.getFileByPath(path);
  const bytesOf = async (file: F) =>
    new Uint8Array(await files.readBinary(file));
  const read = async (path: string) => {
    const file = fileAt(path);
    return file === null ? undefined : await bytesOf(file);
  };

  /** The file at `path` with the bytes it holds, when it is still `file` and holds `expected`. */
  const stillAt = async (path: string, file: F, expected: string) => {
    if (fileAt(path) !== file || file.path !== path) {
      return;
    }
    const current = await bytesOf(file);
    return (await blobId(current)) === expected ? current : undefined;
  };

  /** Puts a copy of `bytes` in Obsidian's trash folder, named for the file and the moment. */
  const keepCopy = async (path: string, bytes: Uint8Array) => {
    if (!(await files.adapter.exists(TRASH))) {
      await files.adapter.mkdir(TRASH);
    }
    const stamp = new Date().toISOString().replaceAll(":", "-");
    await files.adapter.writeBinary(
      `${TRASH}/${path.replaceAll("/", " - ")} (replaced ${stamp})`,
      ownBuffer(bytes)
    );
  };

  /** Makes each missing folder above `path`, top down. */
  const ensureFolder = async (path: string, depth = 1): Promise<void> => {
    const parts = path.split("/");
    if (depth >= parts.length) {
      return;
    }
    const folder = parts.slice(0, depth).join("/");
    if (files.getAbstractFileByPath(folder) === null) {
      try {
        await files.createFolder(folder);
      } catch (error) {
        // Made by another writer between the check and the call.
        if (files.getAbstractFileByPath(folder) === null) {
          throw error;
        }
      }
    }
    await ensureFolder(path, depth + 1);
  };

  return {
    list: () =>
      files
        .getFiles()
        .map((file) => file.path)
        .filter((path) => !hidden(path)),
    read,
    trash: async (path, expected) => {
      const file = fileAt(path);
      if (
        file === null ||
        (await stillAt(path, file, expected)) === undefined
      ) {
        return false;
      }
      // Obsidian's own trash (.trash), never a delete: the person can always get it back.
      await files.trash(file, false);
      return true;
    },
    write: async (path, bytes, expected) => {
      const file = fileAt(path);
      if (file === null) {
        if (expected !== undefined) {
          return false;
        }
        await ensureFolder(path);
        await files.createBinary(path, ownBuffer(bytes));
        return true;
      }
      const current =
        expected === undefined
          ? undefined
          : await stillAt(path, file, expected);
      if (current === undefined) {
        return false;
      }
      const before = asText(current);
      const after = asText(bytes);
      if (isText(file) && before !== null && after !== null) {
        let applied = false;
        await files.process(file, (data) => {
          // The editor's text moved on since the check, or the file moved: leave it.
          if (data !== before || file.path !== path) {
            return data;
          }
          applied = true;
          return after;
        });
        return applied;
      }
      // Bytes Obsidian cannot compare against what is open: a copy of the file as it was checked
      // goes to Obsidian's trash folder, the file is checked again (still the same file, at the
      // same path, with the same bytes), and only then replaced in place. A change saved in the
      // instant between that check and the replace is the one thing that can be lost, and the copy
      // still holds the version before it.
      await keepCopy(path, current);
      if ((await stillAt(path, file, expected ?? "")) === undefined) {
        return false;
      }
      await files.modifyBinary(file, ownBuffer(bytes));
      return true;
    },
  };
};
