/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Whole archives of a repository or a job's artifacts, and what a branch's latest pipeline left. What
// goes in (attachments, commits, branches) is in repo-changes.ts.
import { blanked } from "connect/service-contract";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Refusal } from "./planned.ts";
import {
  account,
  ArtifactPath,
  FilePath,
  NumericId,
  optional,
  ProjectId,
  Ref,
} from "./shapes.ts";

export const Archive = Schema.Struct({
  blanked,
  base64: Schema.String,
  content_type: Schema.NullOr(Schema.String),
});

export const downloadRepo = defineFunction({
  title: "Download a repository",
  description:
    "Downloads a GitLab repository at a ref as one archive, as its Code → Download button does: base64 bytes.",
  error: Refusal,
  id: "gitlab::repo::archive",
  input: Schema.Struct({
    account,
    format: optional(Schema.Literals(["zip", "tar.gz"]), "zip unless given."),
    path: optional(FilePath, "Only this folder."),
    project: ProjectId,
    ref: optional(Ref, "The default branch unless given."),
  }),
  output: Archive,
  readOnly: true,
});

export const downloadArtifacts = defineFunction({
  title: "Download everything a job made",
  description:
    "Downloads all of a GitLab job's artifacts as one zip: base64 bytes.",
  error: Refusal,
  id: "gitlab::job::artifacts",
  input: Schema.Struct({ account, job_id: NumericId, project: ProjectId }),
  output: Archive,
  readOnly: true,
});

/** A file as it came: text as text, anything else as base64. */
export const FileContent = Schema.Struct({
  blanked,
  content: Schema.String,
  content_type: Schema.NullOr(Schema.String),
  encoding: Schema.Literals(["text", "base64"]),
});

export const latestArtifacts = defineFunction({
  title: "Download what the latest job made",
  description:
    "Downloads what a job left behind in the latest pipeline of a branch or tag that passed: one file of its artifacts, or all of them as one zip. Text comes back as text; anything else as base64. By a job's number: gitlab::job::artifact and gitlab::job::artifacts.",
  error: Refusal,
  id: "gitlab::job::latest-artifacts",
  input: Schema.Struct({
    account,
    job: Schema.NonEmptyString.annotate({ description: "The job's name." }),
    path: optional(
      ArtifactPath,
      "One file inside the artifacts, such as coverage/index.html; all of them as one zip unless given."
    ),
    project: ProjectId,
    ref: Ref.annotate({
      description:
        "The branch or tag, not a commit: its latest pipeline that passed is taken.",
    }),
  }),
  output: FileContent,
  readOnly: true,
});
