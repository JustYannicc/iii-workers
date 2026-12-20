// The device's vault through Obsidian's public API, on laptop and phone alike: no Node. Text files
// are written with `Vault.process`, which applies the change only against the text the editor
// holds, so an edit typed during a sync is never overwritten; other files through the adapter.
import type { App, TFile } from "obsidian";

import { asText, blobId } from "./bytes.ts";
import type { LocalVault } from "./types.ts";

const hidden = (path: string) =>
  path.split("/").some((part) => part.startsWith("."));

const isText = (file: TFile) =>
  ["md", "canvas", "base", "txt", "csv", "json"].includes(file.extension);

/** The bytes in an ArrayBuffer of their own, as Obsidian's binary writes take them. */
const ownBuffer = (bytes: Uint8Array) => {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
};

/** Makes each missing folder above `path`, top down. */
const ensureFolder = async (
  app: App,
  path: string,
  depth = 1
): Promise<void> => {
  const parts = path.split("/");
  if (depth >= parts.length) {
    return;
  }
  const folder = parts.slice(0, depth).join("/");
  if (app.vault.getAbstractFileByPath(folder) === null) {
    try {
      await app.vault.createFolder(folder);
    } catch (error) {
      // Made by another writer between the check and the call.
      if (app.vault.getAbstractFileByPath(folder) === null) {
        throw error;
      }
    }
  }
  await ensureFolder(app, path, depth + 1);
};

export const obsidianVault = (app: App): LocalVault => {
  const fileAt = (path: string) => app.vault.getFileByPath(path);
  const read = async (path: string) => {
    const file = fileAt(path);
    return file === null
      ? undefined
      : new Uint8Array(await app.vault.readBinary(file));
  };
  return {
    list: () =>
      app.vault
        .getFiles()
        .map((file) => file.path)
        .filter((path) => !hidden(path)),
    read,
    trash: async (path, expected) => {
      const file = fileAt(path);
      const current = await read(path);
      if (
        file === null ||
        current === undefined ||
        (await blobId(current)) !== expected
      ) {
        return false;
      }
      // Obsidian's own trash (.trash), never a delete: the person can always get it back.
      await app.vault.trash(file, false);
      return true;
    },
    write: async (path, bytes, expected) => {
      const file = fileAt(path);
      if (file === null) {
        if (expected !== undefined) {
          return false;
        }
        await ensureFolder(app, path);
        await app.vault.createBinary(path, ownBuffer(bytes));
        return true;
      }
      const current = await read(path);
      if (current === undefined || (await blobId(current)) !== expected) {
        return false;
      }
      const before = asText(current);
      const after = asText(bytes);
      if (isText(file) && before !== null && after !== null) {
        let applied = false;
        await app.vault.process(file, (data) => {
          // The editor's text moved on since the check: leave it, it is pushed next.
          if (data !== before) {
            return data;
          }
          applied = true;
          return after;
        });
        return applied;
      }
      // Bytes Obsidian cannot compare against what is open: the file as it is goes to Obsidian's
      // trash first, so an edit made in the moment since the check can always be got back.
      await app.vault.trash(file, false);
      await app.vault.createBinary(path, ownBuffer(bytes));
      return true;
    },
  };
};
