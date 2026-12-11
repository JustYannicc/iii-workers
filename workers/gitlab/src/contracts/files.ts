/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Files in and out: attachments, commits made without a clone (what the Web IDE does), branches,
// and whole archives of a repository or a job's artifacts.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Refusal } from "./planned.ts";
import { Branch } from "./repos.ts";
import {
  account,
  Commit,
  Failure,
  FilePath,
  NumericId,
  optional,
  ProjectId,
  Ref,
} from "./shapes.ts";

const Base64 = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/u));

export const Archive = Schema.Struct({
  base64: Schema.String,
  content_type: Schema.NullOr(Schema.String),
});

export const createUpload = defineFunction({
  description:
    "Attaches a file to a GitLab project, as dropping it on an issue or comment does, and returns the Markdown that shows it. Put that Markdown in an issue, merge request or comment.",
  error: Failure,
  id: "gitlab::upload::create",
  input: Schema.Struct({
    account,
    base64: Base64.annotate({ description: "The file's bytes, base64." }),
    content_type: Schema.String.check(
      Schema.isPattern(/^[\w.+-]+\/[\w.+-]+(?:\s*;\s*[\w.-]+=[\w.-]+)*$/u)
    ).annotate({
      description: "Such as image/png or application/pdf.",
    }),
    filename: Schema.NonEmptyString.check(
      Schema.isPattern(/^[^/\\\0\r\n"]+$/u)
    ).annotate({ description: "The file's name, without folders." }),
    project: ProjectId,
  }),
  output: Schema.Struct({
    alt: Schema.String,
    full_path: Schema.String,
    markdown: Schema.String,
    url: Schema.String,
  }),
});

const Action = Schema.Struct({
  action: Schema.Literals(["create", "update", "delete", "move", "chmod"]),
  base64: optional(
    Schema.Boolean,
    "content is base64, for a file that is not text."
  ),
  content: optional(
    Schema.String,
    "The file's whole new content, for create and update."
  ),
  executable: optional(Schema.Boolean, "For chmod: whether it is executable."),
  file_path: FilePath,
  previous_path: optional(FilePath, "For move: where it was."),
});

export const commitFiles = defineFunction({
  description:
    "Commits changes to files of a GitLab repository without a clone, as the Web IDE does: create, update, delete, move or chmod, in one commit on a branch, which it can start from another.",
  error: Failure,
  id: "gitlab::repo::commit",
  input: Schema.Struct({
    account,
    actions: Schema.Array(Action).check(Schema.isMinLength(1)),
    branch: Ref.annotate({ description: "The branch to commit to." }),
    message: Schema.NonEmptyString.annotate({
      description: "The commit message.",
    }),
    project: ProjectId,
    start_branch: optional(
      Ref,
      "Make branch from this one first, when it does not exist yet."
    ),
  }),
  output: Commit,
});

export const createBranch = defineFunction({
  description:
    "Makes a branch of a GitLab repository from a branch, tag or commit.",
  error: Failure,
  id: "gitlab::branch::create",
  input: Schema.Struct({
    account,
    name: Ref.annotate({ description: "The new branch's name." }),
    project: ProjectId,
    ref: Ref.annotate({ description: "Where it starts." }),
  }),
  output: Branch,
});

export const deleteBranch = defineFunction({
  description:
    "Deletes a branch of a GitLab repository. A protected or default branch refuses.",
  error: Failure,
  id: "gitlab::branch::delete",
  input: Schema.Struct({ account, name: Ref, project: ProjectId }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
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
