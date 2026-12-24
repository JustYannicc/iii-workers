// Deleting for good: a file, and everything in a bin.
import { Schema } from "effect";
import { reads } from "google-suite";
import { asking } from "google-suite/asking";
import { fitted, isShown, quoted, whole } from "google-suite/words";
import { defineFunction } from "iii-effect/contract";

import { FileName, fileOf, isFolder, MimeType } from "./asks.ts";
import {
  account,
  Deleted,
  Failure,
  FileId,
  Fingerprint,
  Id,
} from "./common.ts";

export const { contract: deleteFile, describe: describeDeleteFile } = asking({
  description:
    "Deletes a file of a Google Drive account for good, without the bin. A folder takes along what is in it and belongs to the account, or to its shared drive; what others own in it stays. To be able to undo it, use google-drive::files::update with trashed true instead.",
  error: Failure,
  id: "google-drive::files::delete",
  input: Schema.Struct({
    account,
    id: FileId,
    mime_type: MimeType,
    name: FileName,
    others_have_it: Schema.Boolean.annotate({
      description:
        "Whether anybody else has it: shared in google-drive::files::get, or drive_id not null. Said otherwise, the call is refused.",
    }),
  }),
  line: (input) =>
    fitted(
      () =>
        `DELETE FOR GOOD, not to the bin, ${fileOf({ file_name: input.name, mime_type: input.mime_type })}${isFolder(input.mime_type) ? " with EVERYTHING in it that this account or its shared drive owns, shared or not" : ""}${input.others_have_it ? ", for the others who have it too" : ""}`,
      input.account
    ),
  output: Deleted,
});

const drive_id = Schema.optionalKey(
  Id.annotate({ description: "A shared drive; My Drive unless given." })
);
const InBin = {
  files: Schema.Int.annotate({
    description: "How many files are in it, those in a folder there included.",
  }),
  fingerprint: Fingerprint.annotate({
    description: "Of the ids of all of them: other files have another one.",
  }),
  latest: Schema.Array(Schema.String).check(Schema.isMaxLength(3)).annotate({
    description: "The names of the three changed last, or fewer.",
  }),
};

/** The shortest a file's name gets in the line: rather fewer names than ones that say nothing. */
const LEAST_NAME = 20;

/** The names of the latest files, as many as leave the line shown, and how many more there are. */
const binLine = (input: {
  readonly account?: string;
  readonly drive_name?: string;
  readonly files: number;
  readonly latest: readonly string[];
}) => {
  const { drive_name, files, latest } = input;
  const lineOf = (named: number) =>
    fitted((most) => {
      const names = latest
        .slice(0, named)
        .map((name) => quoted(name, Math.max(most, LEAST_NAME)));
      const more =
        files > named
          ? [
              `${files - named} ${named === 0 ? "whose names are in the call" : "more"}`,
            ]
          : [];
      return `DELETE FOR GOOD ${files === 1 ? "the one file" : `all ${files} files`} in the bin of ${drive_name === undefined ? "My Drive" : `the shared drive ${whole(drive_name)}, for everyone in it`}: ${[...names, ...more].join(", ")}. Whoever can still open one loses it`;
    }, input.account);
  let named = latest.length;
  while (named > 0 && !isShown(lineOf(named))) {
    named -= 1;
  }
  return lineOf(named);
};

export const previewEmptyTrash = defineFunction({
  ...reads,
  description:
    "Says what google-drive::files::empty-trash would delete for good, as that function has to be told: how many files, the names of the three changed last, and a fingerprint of all of them. With drive_id, files and fingerprint are also what google-drive::drives::delete has to be told.",
  error: Failure,
  id: "google-drive::files::empty-trash::preview",
  input: Schema.Struct({ account, drive_id }),
  output: Schema.Struct(InBin),
});

export const { contract: emptyTrash, describe: describeEmptyTrash } = asking({
  description:
    "Deletes everything in the bin of a Google Drive account, or of one shared drive, for good. Give files, latest and fingerprint as google-drive::files::empty-trash::preview answers them: when other files are in the bin once the person approved, nothing is deleted. A file put there in the moment between that look and Google's deletion goes too. A bin of more than 10,000 files is refused.",
  error: Failure,
  id: "google-drive::files::empty-trash",
  input: Schema.Struct({
    account,
    drive_id,
    drive_name: Schema.optionalKey(FileName),
    ...InBin,
  }).check(
    Schema.makeFilter(
      (input) =>
        (input.drive_id === undefined) === (input.drive_name === undefined) ||
        "drive_name goes with drive_id"
    ),
    Schema.makeFilter((input) => input.files > 0 || "the bin is empty")
  ),
  line: binLine,
  output: Schema.Struct({ emptied: Schema.Boolean }),
});
