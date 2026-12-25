import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll } from "vitest";

const hour = 3_600_000;

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Somebody else's process: it runs, and we may not signal it.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

/**
 * Removes the folders that earlier test runs left in `parent`: named by `temporaryFolder`, their
 * process gone, and unchanged for an hour. One that can't be removed stays, whoever left it.
 */
const clearLeftovers = (prefix: string, parent: string) => {
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    const pid = /-(?<pid>\d+)-[A-Za-z0-9]{6}$/u.exec(entry.name)?.groups?.pid;
    if (
      pid === undefined ||
      !entry.isDirectory() ||
      !entry.name.startsWith(`${prefix}-${pid}-`) ||
      isRunning(Number(pid))
    ) {
      continue;
    }
    const folder = path.join(parent, entry.name);
    try {
      if (Date.now() - statSync(folder).mtimeMs > hour) {
        rmSync(folder, { force: true, maxRetries: 2, recursive: true });
      }
    } catch {
      // Somebody else's, or another run is removing it right now: no reason to fail a test.
    }
  }
};

/**
 * A folder in `parent` for one test file's data, named after its process: made on first use and
 * removed after the file's last test. Not on the process's `exit`: Vitest ends its processes with
 * SIGTERM, which skips that. Two runs never get to that removal: a killed one, and one that skips
 * every test of a file that uses its folder while loading. So making a folder first clears what
 * such runs left behind.
 */
export const temporaryFolder = (
  prefix: string,
  parent: () => string = tmpdir
) => {
  let folder: string | undefined;
  afterAll(() => {
    if (folder !== undefined) {
      rmSync(folder, { force: true, maxRetries: 2, recursive: true });
    }
  });
  return () => {
    if (folder === undefined) {
      clearLeftovers(prefix, parent());
      folder = mkdtempSync(path.join(parent(), `${prefix}-${process.pid}-`));
    }
    return folder;
  };
};
