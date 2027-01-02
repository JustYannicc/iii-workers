// A file's earlier versions.
import { Schema } from "effect";
import { reads } from "google-suite";
import { asking, change } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";
import { approvalLine, line, moment } from "person-approval/line";

import { fileOf, Moment, onFile } from "./asks.ts";
import {
  account,
  Deleted,
  Failure,
  ReadFailure,
  FileId,
  Id,
  NextPage,
  PageInput,
  Person,
} from "./common.ts";
import { FileDetails } from "./files.ts";
import { NotOffered } from "./planned.ts";

export const Revision = Schema.Struct({
  id: Schema.String,
  keep_forever: Schema.NullOr(Schema.Boolean).annotate({
    description:
      "For a file that is not a Google Doc, Sheet or Slides: kept even after Drive would prune it.",
  }),
  mime_type: Schema.String,
  modified_at: Schema.String,
  modified_by: Schema.NullOr(Person),
  original_filename: Schema.NullOr(Schema.String),
  published: Schema.NullOr(Schema.Boolean).annotate({
    description: "For a Google Doc, Sheet or Slides: published to the web.",
  }),
  size: Schema.NullOr(Schema.String).annotate({
    description: "In bytes, as text; null for Google's own formats.",
  }),
});

export const listRevisions = defineFunction({
  title: "List a file's versions",
  ...reads,
  description:
    "Lists the versions of a file of a Google Drive account, oldest first. Their content is bytes and is not read here.",
  error: ReadFailure,
  id: "google-drive::revisions::list",
  input: Schema.Struct({ account, file_id: FileId, ...PageInput(1000, "200") }),
  output: Schema.Struct({
    next_page_token: NextPage,
    revisions: Schema.Array(Revision),
  }),
});

export const getRevision = defineFunction({
  title: "Show a version's details",
  ...reads,
  description: "Reads what is known about one version of a file.",
  error: ReadFailure,
  id: "google-drive::revisions::get",
  input: Schema.Struct({ account, file_id: FileId, id: Id }),
  output: Revision,
});

export const updateRevision = change({
  title: "Keep a version",
  description:
    "Keeps a version of a file with bytes for good, where Drive would delete it 30 days after a newer one. Letting it go again, and publishing a Google Doc, Sheet or Slides or stopping that, is google-drive::revisions::update-any, which asks the person.",
  error: Failure,
  id: "google-drive::revisions::update",
  input: Schema.Struct({
    account,
    file_id: FileId,
    id: Id,
    keep_forever: Schema.Literal(true),
  }),
  output: Revision,
});

/** The version a call names: by when it was made, since its id says nothing to a person. */
const onVersion = {
  ...onFile,
  id: Id,
  modified_at: Moment.annotate({
    description:
      "When the version was made, as google-drive::revisions::list gives it, for the person approving the call. Another time is refused.",
  }),
};
const version = (input: { readonly modified_at: string }) =>
  line`the version of ${moment(input.modified_at)}`;

/**
 * What Google publishes only with every later edit.
 * https://developers.google.com/workspace/drive/api/guides/manage-revisions
 */
const ALWAYS_LATEST: ReadonlySet<string> = new Set([
  "application/vnd.google-apps.drawing",
  "application/vnd.google-apps.presentation",
]);

/** Who reads a published version; without a word about it, Google does not say. */
const readers = (outside: boolean | undefined) =>
  outside === false
    ? line`everyone in the organisation`
    : line`ANYONE on the internet who has its address`;

export const {
  contract: updateAnyRevision,
  describe: describeUpdateAnyRevision,
} = asking({
  title: "Publish a version",
  description:
    "Publishes a version of a Google Doc, Sheet or Slides to the web, or stops publishing it; or no longer keeps a version of a file with bytes, which Drive may then delete for good. Publishing says with publish_auto whether later edits are published too; Google always does that for Slides and Drawings, so there it has to be true.",
  error: Failure,
  id: "google-drive::revisions::update-any",
  input: Schema.Struct({
    ...onVersion,
    keep_forever: Schema.optionalKey(Schema.Literal(false)),
    publish_auto: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Later versions are published too.",
      })
    ),
    published: Schema.optionalKey(Schema.Boolean),
    published_outside_domain: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "false keeps it to the organisation, for a Workspace account.",
      })
    ),
  }).check(
    Schema.makeFilter((input) => {
      if (
        (input.keep_forever === undefined) ===
        (input.published === undefined)
      ) {
        return "give published, for a Google Doc, Sheet or Slides, or keep_forever, for a file with bytes";
      }
      if (input.published === true && input.publish_auto === undefined) {
        return "say with publish_auto whether later versions are published too";
      }
      if (input.publish_auto === false && ALWAYS_LATEST.has(input.mime_type)) {
        return "Google publishes later edits of Slides and Drawings too: publish_auto has to be true";
      }
      return input.published === true ||
        (input.publish_auto === undefined &&
          input.published_outside_domain === undefined)
        ? true
        : "publish_auto and published_outside_domain go with published true";
    })
  ),
  line: (input) => {
    const of = line`${version(input)} of ${fileOf(input)}`;
    if (input.published === undefined) {
      return approvalLine(
        line`No longer keep ${of}: Drive may then DELETE it for good`,
        { account: input.account }
      );
    }
    return approvalLine(
      input.published
        ? line`PUBLISH ${of}, ${input.publish_auto === true ? line`and every later edit` : line`but no later edit`}: ${readers(input.published_outside_domain)} can read it`
        : line`Stop publishing ${of}`,
      { account: input.account }
    );
  },
  output: Revision,
});

export const { contract: restoreRevision, describe: describeRestoreRevision } =
  asking({
    title: "Restore a version",
    description:
      "Makes an earlier version of a file with bytes the current one, by uploading it again as a new version, for everyone who can open the file. Drive keeps the version before for 30 days, or until there are 100 newer ones. A Google Doc, Sheet or Slides fails with NotOffered: Google's API cannot restore their versions.",
    error: Schema.Union([Failure, NotOffered]),
    id: "google-drive::revisions::restore",
    input: Schema.Struct(onVersion),
    line: (input) =>
      approvalLine(
        line`Put ${version(input)} back as the newest of ${fileOf(input)}, for everyone who can open it. Drive keeps the one before for up to 30 days`,
        { account: input.account }
      ),
    output: FileDetails,
  });

export const { contract: deleteRevision, describe: describeDeleteRevision } =
  asking({
    title: "Delete a version",
    description:
      "Deletes a version of a file for good. Only versions of files with bytes (not Google Docs, Sheets or Slides), and never the last one.",
    error: Failure,
    id: "google-drive::revisions::delete",
    input: Schema.Struct(onVersion),
    line: (input) =>
      approvalLine(
        line`DELETE FOR GOOD ${version(input)} of ${fileOf(input)}, for everyone who can open it`,
        { account: input.account }
      ),
    output: Deleted,
  });
