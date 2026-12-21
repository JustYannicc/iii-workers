import { randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";

export const writeSignalFile = async (
  file: string,
  contents: string,
  signal: AbortSignal
) => {
  const temporary = `${file}.${randomUUID()}`;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let created = false;
  try {
    handle = await open(temporary, "wx", 0o600);
    created = true;
    await handle.writeFile(contents, { signal });
    await handle.close();
    handle = undefined;
    signal.throwIfAborted();
    await rename(temporary, file);
    created = false;
    return true;
  } catch {
    return false;
  } finally {
    try {
      await handle?.close();
    } catch {
      // A best-effort observer cannot affect the writer.
    }
    if (created) {
      try {
        await rm(temporary, { force: true });
      } catch {
        // An incomplete private temporary is never read as a snapshot.
      }
    }
  }
};
