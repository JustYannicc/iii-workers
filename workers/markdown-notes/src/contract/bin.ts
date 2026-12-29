// What a deleted note goes through: the bin, and being erased for good. Listing is a read. Erasing
// takes from the person what nothing brings back, so each call runs only on their approval of
// exactly that call, once, and names one note.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import {
  approvalLine,
  asked,
  count,
  cutList,
  exact,
  line,
  nothing,
  own,
} from "person-approval/line";

import {
  BadPath,
  NoteChanged,
  NoteNotFound,
  Path,
  VaultFailures,
} from "./failures.ts";

const By = Schema.Literals(["device", "agent", "folder"]).annotate({
  description:
    "device: the person, in Obsidian; agent: an agent; folder: it disappeared from the folder on the disk, and nobody can tell who did it",
});

/** What an erasing takes: listed with a note, and said back by the call that erases it. */
const Taken = {
  also: Schema.Array(Schema.String).annotate({
    description:
      "Every other name what goes has had, those the person gave first: older names of the note, and deleted copies of it that go along",
  }),
  check: Schema.String.annotate({
    description:
      "Stands for exactly these names and texts: another one when anything about them has changed",
  }),
  versions: Schema.Int.annotate({
    description:
      "How many texts go. One that another note has or had too, or a waiting conflict needs, stays and is not counted",
  }),
};

export const bin = defineFunction({
  description:
    "The notes that were deleted and can still come back (markdown-notes::restore), the last deleted first: who took each away, and when it goes for good. A note the person deleted on a device goes by itself; one an agent deleted, or that disappeared from the folder, stays until the person has it erased.",
  error: Schema.Union([...VaultFailures]),
  id: "markdown-notes::bin::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    notes: Schema.Array(
      Schema.Struct({
        ...Taken,
        by: By,
        deleted: Schema.String.annotate({
          description: "When, as an ISO 8601 time",
        }),
        goes: Schema.NullOr(Schema.String).annotate({
          description:
            "When it is erased by itself, as an ISO 8601 time; null: never without the person",
        }),
        name: Schema.String.annotate({
          description: "The device's name, or who else",
        }),
        path: Schema.String.annotate({ description: "Where it was" }),
      })
    ),
  }),
  readOnly: true,
});

const Erased = Schema.Struct({
  erased: Schema.Int.annotate({
    description: "How many of its versions were taken out of the vault",
  }),
  kept: Schema.Int.annotate({
    description:
      "How many stay because another note has or had exactly the same text",
  }),
  path: Schema.String,
});

const WHO = {
  agent: own("deleted by an agent"),
  device: own("deleted on a device"),
  folder: own("deleted in the notes folder"),
};

/** The other names, in the line: a note moved or copied first would else go under a name nobody knows. */
const alsoCalled = (also: readonly string[]) =>
  also.length === 0 ? nothing : line` It was also called ${cutList(also)}.`;

/** What no approval helps. */
const isNothing = ({ versions }: { readonly versions: number }) =>
  versions < 1
    ? "nothing of it can be erased: every text it has is another note's too"
    : undefined;

/** The input of eraseNote, and the line the person reads. */
export const erasing = asked(
  Schema.Struct({ ...Taken, by: By, path: Path }),
  ({ also, by, path, versions }) =>
    approvalLine(
      line`Erase the note ${exact(path)}, ${WHO[by]}, for good, with ${count(versions, "version")}.${alsoCalled(also)} This can't be undone.`
    ),
  isNothing
);

export const eraseNote = defineFunction({
  approvalDescribe: describeId({ id: "markdown-notes::bin::erase" }),
  description:
    "Erases a deleted note for good, with every version it ever had, under all its names. Give path, also, by, versions and check as markdown-notes::bin::list has them: the person reads them, and it erases nothing when they are not so any more. Nothing brings it back. Runs only on the person's approval of exactly this call. Chats that read the note still quote it, and backups keep it until they expire.",
  error: Schema.Union([
    ...VaultFailures,
    BadPath,
    NoteChanged,
    NoteNotFound,
    NeedsPersonApproval,
  ]),
  id: "markdown-notes::bin::erase",
  input: erasing.input,
  onBehalf: "deletes_for_good",
  output: Erased,
});

export const describeErase = describeContract({
  ...eraseNote,
  input: erasing.described,
});

export const versions = defineFunction({
  description:
    "What erasing the older versions of a note would take (markdown-notes::versions::forget): how many there are, and every other name they were under. Changes nothing.",
  error: Schema.Union([...VaultFailures, BadPath, NoteNotFound]),
  id: "markdown-notes::versions::list",
  input: Schema.Struct({ path: Path }),
  output: Schema.Struct({
    ...Taken,
    path: Schema.String,
  }),
  readOnly: true,
});

/** The input of forgetVersions, and the line the person reads. */
export const forgetting = asked(
  Schema.Struct({ ...Taken, path: Path }),
  ({ also, path, versions: many }) =>
    approvalLine(
      line`Erase ${count(many, "older version")} of the note ${exact(path)} for good, and keep the note as it is now.${alsoCalled(also)} This can't be undone.`
    ),
  isNothing
);

export const forgetVersions = defineFunction({
  approvalDescribe: describeId({ id: "markdown-notes::versions::forget" }),
  description:
    "Erases every older version of a note for good, under all its names, and keeps the note as it is now: for a password that was in it once. Give path, also, versions and check as markdown-notes::versions::list has them: the person reads them, and it erases nothing when they are not so any more. Nothing brings them back. Runs only on the person's approval of exactly this call.",
  error: Schema.Union([
    ...VaultFailures,
    BadPath,
    NoteChanged,
    NoteNotFound,
    NeedsPersonApproval,
  ]),
  id: "markdown-notes::versions::forget",
  input: forgetting.input,
  onBehalf: "deletes_for_good",
  output: Erased,
});

export const describeForget = describeContract({
  ...forgetVersions,
  input: forgetting.described,
});
