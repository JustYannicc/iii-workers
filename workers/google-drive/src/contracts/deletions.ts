// Deleting for good: a file, and everything in a bin.
import { Schema } from "effect";
import { reads } from "google-suite";
import { asking } from "google-suite/asking";
import { fitted, quoted, whole } from "google-suite/words";
import { defineFunction } from "iii-effect/contract";

import { FileName, fileOf, isFolder, MimeType } from "./asks.ts";
import { account, Deleted, Failure, FileId, Id } from "./common.ts";

export const { contract: deleteFile, describe: describeDeleteFile } = asking({
  description:
    "Deletes a file of a Google Drive account for good, without the bin; a folder takes everything in it along. To be able to undo it, use google-drive::files::update with trashed true instead.",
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
        `DELETE FOR GOOD, not to the bin, ${fileOf({ file_name: input.name, mime_type: input.mime_type })}${isFolder(input.mime_type) ? " with EVERYTHING in it" : ""}${input.others_have_it ? ", for the others who have it too" : ""}`,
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
  latest: Schema.Array(Schema.String).annotate({
    description: "The names of the three changed last, or fewer.",
  }),
};

export const previewEmptyTrash = defineFunction({
  ...reads,
  description:
    "Says what google-drive::files::empty-trash would delete for good, as that function has to be told: how many files, and the names of the three changed last.",
  error: Failure,
  id: "google-drive::files::empty-trash::preview",
  input: Schema.Struct({ account, drive_id }),
  output: Schema.Struct(InBin),
});

export const { contract: emptyTrash, describe: describeEmptyTrash } = asking({
  description:
    "Deletes everything in the bin of a Google Drive account, or of one shared drive, for good. Give files and latest as google-drive::files::empty-trash::preview answers them: when the bin holds something else by then, nothing is deleted. A bin of more than 10,000 files is refused.",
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
  line: (input) =>
    fitted((most) => {
      const names = input.latest.map((name) => quoted(name, most)).join(", ");
      const more = input.files - input.latest.length;
      return `DELETE FOR GOOD all ${input.files} files in the bin of ${input.drive_name === undefined ? "My Drive" : `the shared drive ${whole(input.drive_name)}, for everyone in it`}: ${names}${more > 0 ? ` and ${more} more` : ""}. Whoever can still open one loses it`;
    }, input.account),
  output: Schema.Struct({ emptied: Schema.Boolean }),
});
