// The worker's own files in the vault's `.git`. Written as a whole: aside first, then in its place, so
// a crash never leaves half of one, and what is in its place is replaced, never written through. Read
// only where a plain file is.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, rm, writeFile } from "node:fs/promises";

import { Effect } from "effect";

export const replaceFile = (path: string, text: string) =>
  Effect.promise(async () => {
    const aside = `${path}.${randomUUID()}`;
    try {
      await writeFile(aside, text, { flag: "wx", mode: 0o600 });
      await rename(aside, path);
    } catch (error) {
      await rm(aside, { force: true });
      throw error;
    }
  });

// No link is followed, and a pipe does not keep the reader waiting.
// oxlint-disable-next-line no-bitwise -- combining open flags
const PLAIN = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** What a file of the worker's says: nothing where there is none, or something that is no plain file. */
export const ownText = async (path: string) => {
  try {
    const handle = await open(path, PLAIN);
    try {
      const info = await handle.stat();
      return info.isFile() ? await handle.readFile("utf-8") : "";
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT" || code === "ELOOP") {
      return "";
    }
    throw error;
  }
};
