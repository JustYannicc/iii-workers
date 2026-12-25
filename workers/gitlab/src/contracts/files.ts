/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Whole archives of a repository or a job's artifacts. What goes in (attachments, commits,
// branches) is in repo-changes.ts.
import { blanked } from "connect/service-contract";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Refusal } from "./planned.ts";
import {
  account,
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
  description:
    "Downloads all of a GitLab job's artifacts as one zip: base64 bytes.",
  error: Refusal,
  id: "gitlab::job::artifacts",
  input: Schema.Struct({ account, job_id: NumericId, project: ProjectId }),
  output: Archive,
  readOnly: true,
});
