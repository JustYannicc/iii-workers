import assert from "node:assert/strict";

import { test } from "vitest";

import { blobId, utf8 } from "../plugin/src/bytes.ts";
import { obsidianVault } from "../plugin/src/vault.ts";
import type { ObsidianFiles } from "../plugin/src/vault.ts";

// The plugin's vault adapter against an in-memory stand-in for the part of Obsidian's `app.vault`
// it uses: one object per file, which a rename moves to another path, as Obsidian keeps them.
interface File {
  path: string;
  extension: string;
}

const own = (bytes: Uint8Array) => {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
};

const obsidian = (start: Record<string, Uint8Array>) => {
  const files = new Map<string, { file: File; bytes: Uint8Array }>();
  const folders = new Set<string>();
  const copies = new Map<string, Uint8Array>();
  /** Runs once, the moment a copy is put in the trash folder: someone else acting meanwhile. */
  const onCopy: (() => void)[] = [];
  const add = (path: string, bytes: Uint8Array) => {
    const file = { extension: path.split(".").at(-1) ?? "", path };
    files.set(path, { bytes, file });
    return file;
  };
  for (const [path, bytes] of Object.entries(start)) {
    add(path, bytes);
  }
  const entryOf = (file: File) => {
    const entry = files.get(file.path);
    if (entry?.file !== file) {
      throw new Error(`no file ${file.path}`);
    }
    return entry;
  };
  const api: ObsidianFiles<File> = {
    adapter: {
      exists: async (path) => await Promise.resolve(folders.has(path)),
      mkdir: async (path) => {
        folders.add(path);
        await Promise.resolve();
      },
      writeBinary: async (path, data) => {
        copies.set(path, new Uint8Array(data));
        for (const act of onCopy.splice(0)) {
          act();
        }
        await Promise.resolve();
      },
    },
    createBinary: async (path, data) =>
      await Promise.resolve(add(path, new Uint8Array(data))),
    createFolder: async (path) => {
      folders.add(path);
      return await Promise.resolve({});
    },
    getAbstractFileByPath: (path) =>
      files.get(path)?.file ?? (folders.has(path) ? {} : null),
    getFileByPath: (path) => files.get(path)?.file ?? null,
    getFiles: () => [...files.values()].map(({ file }) => file),
    modifyBinary: async (file, data) => {
      entryOf(file).bytes = new Uint8Array(data);
      await Promise.resolve();
    },
    process: async (file, change) => {
      const entry = entryOf(file);
      const next = change(new TextDecoder().decode(entry.bytes));
      entry.bytes = utf8(next);
      return await Promise.resolve(next);
    },
    readBinary: async (file) => await Promise.resolve(own(entryOf(file).bytes)),
    trash: async (file) => {
      files.delete(entryOf(file).file.path);
      await Promise.resolve();
    },
  };
  /** Renames the file at `from` to `to`, as Obsidian does: the same object, at another path. */
  const rename = (from: string, to: string) => {
    const entry = files.get(from);
    if (entry === undefined) {
      throw new Error(`no file ${from}`);
    }
    files.delete(from);
    entry.file.path = to;
    files.set(to, entry);
  };
  const bytesAt = (path: string) => files.get(path)?.bytes;
  return { add, api, bytesAt, copies, onCopy, rename };
};

test("a file that is not text is replaced in place, with a copy of what it was in the trash folder", async () => {
  const before = Uint8Array.from([1, 2, 3]);
  const at = obsidian({ "a.bin": before });
  const vault = obsidianVault(at.api);
  const written = await vault.write(
    "a.bin",
    Uint8Array.from([9]),
    await blobId(before)
  );
  assert.equal(written, true);
  assert.deepEqual(at.bytesAt("a.bin"), Uint8Array.from([9]));
  assert.deepEqual([...at.copies.values()], [before]);
});

test("a file renamed away while its copy is made is left alone, and so is what took its place", async () => {
  const before = Uint8Array.from([1, 2, 3]);
  const at = obsidian({ "a.bin": before });
  at.onCopy.push(() => {
    // Someone renames the file, edits it, and puts the old bytes back under the old name.
    at.rename("a.bin", "b.bin");
    const moved = at.bytesAt("b.bin");
    moved?.set([7, 7, 7]);
    at.add("a.bin", Uint8Array.from([1, 2, 3]));
  });
  const vault = obsidianVault(at.api);
  const written = await vault.write(
    "a.bin",
    Uint8Array.from([9]),
    await blobId(before)
  );
  assert.equal(written, false);
  assert.deepEqual(at.bytesAt("b.bin"), Uint8Array.from([7, 7, 7]));
  assert.deepEqual(at.bytesAt("a.bin"), Uint8Array.from([1, 2, 3]));
});

test("a file changed while its copy is made is not replaced", async () => {
  const before = Uint8Array.from([1, 2, 3]);
  const at = obsidian({ "a.bin": before });
  at.onCopy.push(() => {
    at.bytesAt("a.bin")?.set([4, 4, 4]);
  });
  const vault = obsidianVault(at.api);
  const written = await vault.write(
    "a.bin",
    Uint8Array.from([9]),
    await blobId(before)
  );
  assert.equal(written, false);
  assert.deepEqual(at.bytesAt("a.bin"), Uint8Array.from([4, 4, 4]));
});

test("a note is written against the editor's text, and left as it is when that moved on", async () => {
  const at = obsidian({ "Note.md": utf8("old\n") });
  const vault = obsidianVault(at.api);
  assert.equal(
    await vault.write("Note.md", utf8("new\n"), await blobId(utf8("old\n"))),
    true
  );
  assert.equal(new TextDecoder().decode(at.bytesAt("Note.md")), "new\n");
  assert.equal(
    await vault.write("Note.md", utf8("newer\n"), await blobId(utf8("old\n"))),
    false
  );
  assert.equal(new TextDecoder().decode(at.bytesAt("Note.md")), "new\n");
});

test("a file goes to the trash only while it is the same file with the same bytes", async () => {
  const before = Uint8Array.from([1, 2, 3]);
  const at = obsidian({ "a.bin": before, "c.bin": Uint8Array.from([5]) });
  const vault = obsidianVault(at.api);
  assert.equal(await vault.trash("c.bin", await blobId(before)), false);
  assert.deepEqual(at.bytesAt("c.bin"), Uint8Array.from([5]));
  assert.equal(await vault.trash("a.bin", await blobId(before)), true);
  assert.equal(at.bytesAt("a.bin"), undefined);
});
