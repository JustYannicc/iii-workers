// The Drive fake's change log, as Google describes it: per account, one entry per file, its newest,
// in the order of the changes. It is kept by comparing the account's files before and after each
// write, so every route that changes a file is in it.
// https://developers.google.com/workspace/drive/api/guides/about-changes
import type { Answer } from "connect/testing";

import { resource } from "./fake-files.ts";
import type { Stored } from "./fake-files.ts";
import { ok } from "./fake-kit.ts";
import type { Request } from "./fake-kit.ts";

interface Entry {
  readonly fileId: string;
  /** The change's number: a page token is the number to go on from. */
  readonly number: number;
  readonly time: string;
}
interface Log {
  entries: Entry[];
  next: number;
}

const logs = new Map<string, Log>();
const logOf = (account: string): Log => {
  const log = logs.get(account) ?? { entries: [], next: 100 };
  logs.set(account, log);
  return log;
};

/** The files as they stand, to compare after a write. */
export const standing = (files: readonly Stored[]) =>
  new Map(files.map((file) => [file.id, JSON.stringify(file)]));

/** Puts what a write changed in the account's log, in place of each file's entry from before. */
export const logChanges = (
  account: string,
  before: ReadonlyMap<string, string>,
  files: readonly Stored[]
) => {
  const log = logOf(account);
  const now = standing(files);
  for (const fileId of new Set([...before.keys(), ...now.keys()])) {
    if (before.get(fileId) !== now.get(fileId)) {
      log.entries = log.entries.filter((each) => each.fileId !== fileId);
      log.entries.push({
        fileId,
        number: log.next,
        time: new Date().toISOString(),
      });
      log.next += 1;
    }
  }
};

/** The two reads of the log. Whole files, names included: a worker must not pass those on. */
export const changesOf = (
  { account, path, query = {} }: Request,
  files: readonly Stored[]
): Answer | undefined => {
  const log = logOf(account);
  const headers = { date: new Date().toUTCString() };
  if (path === "/drive/v3/changes/startPageToken") {
    return {
      ...ok({
        kind: "drive#startPageToken",
        startPageToken: String(log.next),
      }),
      headers,
    };
  }
  if (path !== "/drive/v3/changes") {
    return undefined;
  }
  const waiting = log.entries.filter(
    ({ number }) => number >= Number(query.pageToken)
  );
  const size = Number(query.pageSize ?? 100);
  const following = waiting[size];
  return {
    ...ok({
      changes: waiting.slice(0, size).map(({ fileId, time }) => {
        const file = files.find(({ id }) => id === fileId);
        const change = { changeType: "file", fileId, kind: "drive#change" };
        return file === undefined
          ? { ...change, removed: true, time }
          : { ...change, file: resource(file), removed: false, time };
      }),
      kind: "drive#changeList",
      ...(following === undefined
        ? { newStartPageToken: String(log.next) }
        : { nextPageToken: String(following.number) }),
    }),
    headers,
  };
};
