// The files a copy passes through on this host: a book in the clear, its cover. Only the worker's
// own user may read them, whatever the umask says: the folder is 0700 and every file 0600, set
// explicitly after creation, since the mode given at creation is only ever narrowed by the umask.
import { chmod, mkdtemp, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import type { Writable } from "node:stream";

export const PRIVATE_FOLDER_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

/** A fresh folder under the host's temporary folder that only this user may open. */
export const privateFolder = async (prefix: string) => {
  const path = await mkdtemp(nodePath.join(tmpdir(), prefix));
  await chmod(path, PRIVATE_FOLDER_MODE);
  return path;
};

/** A file only this user may read, its mode set before the first byte; the stream closes it. */
export const privateWriteStream = async (path: string): Promise<Writable> => {
  const handle = await open(path, "w", PRIVATE_FILE_MODE);
  try {
    await handle.chmod(PRIVATE_FILE_MODE);
  } catch (error) {
    await handle.close();
    throw error;
  }
  return handle.createWriteStream();
};

/** Write `data` to a file only this user may read. */
export const writePrivateFile = async (path: string, data: Uint8Array) => {
  const handle = await open(path, "w", PRIVATE_FILE_MODE);
  try {
    await handle.chmod(PRIVATE_FILE_MODE);
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
};
