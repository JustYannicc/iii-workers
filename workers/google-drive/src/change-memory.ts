/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What kind of change an entry of Drive's change log is. The log says how a file stands, not what
// was done, so this compares Google's own times with when the watch began, and remembers a few
// files: those already told as new, so none is new twice, and those told as trashed, so one that
// is out of the trash again can be told as brought back. Kept in the poll's cursor, so it is
// bounded, and the same page read again from the same cursor gives the same kinds.
import { createHash } from "node:crypto";

import { Schema } from "effect";

import type { FileChanged } from "./contracts.ts";

export const Memory = Schema.Struct({
  // A file made or shared after this time (milliseconds) is new, unless it was told already. It
  // starts as Google's time when the watch began and rises only when `told` is full.
  since: Schema.optionalKey(Schema.Int),
  // The files told as new: a short hash of each id, and when it was made or shared.
  told: Schema.Array(Schema.Tuple([Schema.String, Schema.Int])),
  // The files told as trashed, by the same hash, the latest last.
  trash: Schema.Array(Schema.String),
});
export type Memory = typeof Memory.Type;

/** What the log says of one file. */
export interface Seen {
  readonly createdTime: string | undefined;
  readonly fileId: string;
  /** Deleted, or out of the account's reach. */
  readonly gone: boolean;
  readonly sharedWithMeTime: string | undefined;
  /** When the change was, in milliseconds. */
  readonly time: number;
  readonly trashed: boolean;
}

/** What kind of change it is, and the memory once it is told. */
export interface Told {
  readonly kind: FileChanged["kind"];
  readonly memory: Memory;
}

const MOST_TOLD = 200;
const MOST_TRASHED = 200;
// An app can give a file any time of making. One later than its own change was made up.
const CLOCKS_APART = 60_000;

/** A time Google wrote, in milliseconds; none for what is no time. */
export const timeOf = (text: string | undefined) => {
  const time = Date.parse(text ?? "");
  return Number.isNaN(time) ? undefined : time;
};

const hashOf = (fileId: string) =>
  createHash("sha256").update(fileId).digest("base64url").slice(0, 10);

/** How and when the file came to the account: shared with it, or else made. */
const arrivalOf = ({ createdTime, sharedWithMeTime }: Seen) => {
  const shared = timeOf(sharedWithMeTime);
  if (shared !== undefined) {
    return { kind: "shared", time: shared } as const;
  }
  const created = timeOf(createdTime);
  return created === undefined
    ? undefined
    : ({ kind: "created", time: created } as const);
};

/** The memory with one more file told as new; full, it forgets the oldest and what came before. */
const tell = (memory: Memory, hash: string, time: number): Memory => {
  const told = [...memory.told, [hash, time] as const].toSorted(
    ([, one], [, other]) => one - other
  );
  const [oldest] = told;
  return told.length <= MOST_TOLD || oldest === undefined
    ? { ...memory, told }
    : { ...memory, since: oldest[1], told: told.slice(1) };
};

/** Reads one file of the log against the memory. */
export const kindOf = (before: Memory, seen: Seen): Told => {
  const hash = hashOf(seen.fileId);
  const wasTrashed = before.trash.includes(hash);
  const trash = before.trash.filter((each) => each !== hash);
  if (seen.gone) {
    return { kind: "removed", memory: { ...before, trash } };
  }
  const arrival = arrivalOf(seen);
  const isNew =
    arrival !== undefined &&
    before.since !== undefined &&
    arrival.time > before.since &&
    arrival.time <= seen.time + CLOCKS_APART &&
    !before.told.some(([one, time]) => one === hash && time === arrival.time);
  // Told as whatever it is now: a file made and trashed at once is not new when it comes back.
  const memory = isNew ? tell(before, hash, arrival.time) : before;
  if (seen.trashed) {
    return {
      kind: "trashed",
      memory: { ...memory, trash: [...trash, hash].slice(-MOST_TRASHED) },
    };
  }
  if (wasTrashed) {
    return { kind: "restored", memory: { ...memory, trash } };
  }
  return { kind: isNew ? arrival.kind : "changed", memory };
};
