/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Who the account is, its projects, and what is in their repositories.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Commit,
  Diff,
  Failure,
  FilePath,
  GroupId,
  maybe,
  optional,
  paging,
  ProjectId,
  Ref,
  User,
  NextPage,
} from "./shapes.ts";

export const Project = Schema.Struct({
  archived: Schema.optionalKey(Schema.Boolean),
  default_branch: maybe(Schema.String).annotate({
    description: "None for an empty repository.",
  }),
  description: Schema.NullOr(Schema.String),
  enforce_auth_checks_on_uploads: maybe(Schema.Boolean).annotate({
    description:
      "true: only who sees the project opens an uploaded image, video or audio file. Otherwise anyone with its address may.",
  }),
  id: Schema.Int,
  last_activity_at: Schema.String,
  marked_for_deletion_on: maybe(Schema.String).annotate({
    description:
      "The day it was marked for deletion: GitLab deletes it for good some days after. None when it is not.",
  }),
  name: Schema.String,
  open_issues_count: Schema.optionalKey(Schema.Int),
  path_with_namespace: Schema.String,
  squash_option: maybe(Schema.String).annotate({
    description:
      "Whether merging squashes commits: never, always, default_on or default_off.",
  }),
  star_count: Schema.optionalKey(Schema.Int),
  visibility: Schema.optionalKey(Schema.String),
  web_url: Schema.String,
});
export type Project = typeof Project.Type;

export const TreeEntry = Schema.Struct({
  id: Schema.String,
  mode: Schema.String,
  name: Schema.String,
  path: Schema.String,
  type: Schema.Literals(["tree", "blob", "commit"]).annotate({
    description: "tree is a folder, blob a file, commit a submodule.",
  }),
});

export const Branch = Schema.Struct({
  commit: Commit,
  default: Schema.Boolean,
  merged: Schema.Boolean,
  name: Schema.String,
  protected: Schema.Boolean,
  web_url: Schema.optionalKey(Schema.String),
});

const ref = optional(
  Ref,
  "A branch, tag or commit; the default branch unless given."
);

export const viewUser = defineFunction({
  title: "Show who you are in GitLab",
  description: "Reads who the connected GitLab account is.",
  error: Failure,
  id: "gitlab::user::view",
  input: Schema.Struct({ account }),
  output: User,
  readOnly: true,
});

export const listRepos = defineFunction({
  title: "List projects",
  description:
    "Lists GitLab projects: the ones the account is a member of, unless all or a group is asked for, newest activity first. Give search to find one by name.",
  error: Failure,
  id: "gitlab::repo::list",
  input: Schema.Struct({
    account,
    archived: optional(Schema.Boolean, "Only archived, or only not archived."),
    group: optional(GroupId, "Only this group's projects, its subgroups too."),
    member: optional(
      Schema.Boolean,
      "Only projects the account is a member of; true unless a group is given."
    ),
    search: optional(
      Schema.NonEmptyString,
      "Words in the project's name or path."
    ),
    starred: optional(Schema.Boolean, "Only projects the account starred."),
    ...paging,
  }),
  output: Schema.Struct({
    projects: Schema.Array(Project),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const viewRepo = defineFunction({
  title: "Show a project",
  description:
    "Reads one GitLab project: its default branch, description and address.",
  error: Failure,
  id: "gitlab::repo::view",
  input: Schema.Struct({ account, project: ProjectId }),
  output: Project,
  readOnly: true,
});

export const listTree = defineFunction({
  title: "List files and folders",
  description:
    "Lists the files and folders of a GitLab repository at a path, or every file below it with recursive.",
  error: Failure,
  id: "gitlab::repo::tree",
  input: Schema.Struct({
    account,
    path: optional(FilePath, "The folder; the repository's top unless given."),
    project: ProjectId,
    recursive: optional(Schema.Boolean, "Every file and folder below path."),
    ref,
    ...paging,
  }),
  output: Schema.Struct({
    entries: Schema.Array(TreeEntry),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const readFile = defineFunction({
  title: "Read a file",
  description:
    "Reads one file of a GitLab repository. Text comes back as text; anything else as base64.",
  error: Failure,
  id: "gitlab::repo::read",
  input: Schema.Struct({ account, path: FilePath, project: ProjectId, ref }),
  output: Schema.Struct({
    blob_id: Schema.String,
    content: Schema.String,
    encoding: Schema.Literals(["text", "base64"]),
    last_commit_id: Schema.String,
    path: Schema.String,
    ref: Schema.String,
    size: Schema.Int.annotate({ description: "Bytes." }),
  }),
  readOnly: true,
});

export const compareRefs = defineFunction({
  title: "Compare two versions",
  description:
    "Compares two branches, tags or commits of a GitLab repository: the commits between them and the diff.",
  error: Failure,
  id: "gitlab::repo::compare",
  input: Schema.Struct({
    account,
    from: Ref,
    project: ProjectId,
    straight: optional(
      Schema.Boolean,
      "Compare from and to directly instead of from their merge base."
    ),
    to: Ref,
  }),
  output: Schema.Struct({
    commits: Schema.Array(Commit),
    compare_timeout: Schema.optionalKey(Schema.Boolean),
    diffs: Schema.Array(Diff),
  }),
  readOnly: true,
});

export const listBranches = defineFunction({
  title: "List branches",
  description:
    "Lists a GitLab repository's branches, with each one's last commit.",
  error: Failure,
  id: "gitlab::branch::list",
  input: Schema.Struct({
    account,
    project: ProjectId,
    search: optional(Schema.NonEmptyString, "Words in the branch name."),
    ...paging,
  }),
  output: Schema.Struct({
    branches: Schema.Array(Branch),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const listCommits = defineFunction({
  title: "List commits",
  description: "Lists the commits of a GitLab repository, newest first.",
  error: Failure,
  id: "gitlab::commit::list",
  input: Schema.Struct({
    account,
    author: optional(Schema.NonEmptyString, "Only commits by this author."),
    path: optional(FilePath, "Only commits that touch this file or folder."),
    project: ProjectId,
    ref,
    since: optional(Schema.String, "Only commits after this ISO 8601 time."),
    until: optional(Schema.String, "Only commits before this ISO 8601 time."),
    ...paging,
  }),
  output: Schema.Struct({
    commits: Schema.Array(Commit),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const viewCommit = defineFunction({
  title: "Read a commit",
  description: "Reads one commit of a GitLab repository, with its diff.",
  error: Failure,
  id: "gitlab::commit::view",
  input: Schema.Struct({
    account,
    project: ProjectId,
    sha: Ref.annotate({ description: "The commit, or a branch or tag." }),
  }),
  output: Schema.Struct({
    commit: Commit,
    diffs: Schema.Array(Diff),
    more_diffs: Schema.Boolean.annotate({
      description:
        "Whether more changed files might remain after ten requests.",
    }),
  }),
  readOnly: true,
});
