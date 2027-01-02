/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Search across GitLab, a group or a project, and releases.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Issue } from "./issues.ts";
import { MergeRequest } from "./mrs.ts";
import { Project } from "./repos.ts";
import {
  account,
  Commit,
  Failure,
  GroupId,
  maybe,
  optional,
  paging,
  ProjectId,
  Ref,
  User,
  NextPage,
} from "./shapes.ts";

const where = {
  account,
  group: optional(GroupId, "Search only this group, its subgroups too."),
  project: optional(ProjectId, "Search only this project."),
  query: Schema.NonEmptyString.annotate({ description: "What to look for." }),
  ...paging,
};
const within = Schema.makeFilter(
  ({ group, project }: { group?: string; project?: string }) =>
    group === undefined || project === undefined
      ? true
      : "give group or project, not both"
);

export const CodeHit = Schema.Struct({
  data: Schema.String.annotate({
    description: "The matching lines and a few around them.",
  }),
  path: Schema.String,
  project_id: Schema.Int,
  ref: Schema.String,
  startline: Schema.Int.annotate({ description: "The line data starts at." }),
});

export const searchCode = defineFunction({
  title: "Search code",
  description:
    "Searches the code of GitLab repositories. Within a project it works on every GitLab; across a group or all of GitLab only where the instance has advanced or exact code search.",
  error: Failure,
  id: "gitlab::search::code",
  input: Schema.Struct({
    ...where,
    ref: optional(
      Schema.NonEmptyString,
      "Within a project: search this branch or tag."
    ),
  }).check(within),
  output: Schema.Struct({
    hits: Schema.Array(CodeHit),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const searchIssues = defineFunction({
  title: "Search issues",
  description: "Searches GitLab issues by words in their title or description.",
  error: Failure,
  id: "gitlab::search::issues",
  input: Schema.Struct(where).check(within),
  output: Schema.Struct({
    issues: Schema.Array(Issue),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const searchMrs = defineFunction({
  title: "Search merge requests",
  description:
    "Searches GitLab merge requests by words in their title or description.",
  error: Failure,
  id: "gitlab::search::mrs",
  input: Schema.Struct(where).check(within),
  output: Schema.Struct({
    merge_requests: Schema.Array(MergeRequest),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const searchRepos = defineFunction({
  title: "Search projects",
  description: "Searches GitLab projects by name, across GitLab or in a group.",
  error: Failure,
  id: "gitlab::search::repos",
  input: Schema.Struct({
    account,
    group: optional(GroupId, "Search only this group, its subgroups too."),
    query: Schema.NonEmptyString.annotate({ description: "What to look for." }),
    ...paging,
  }),
  output: Schema.Struct({
    projects: Schema.Array(Project),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const searchCommits = defineFunction({
  title: "Search commits",
  description:
    "Searches commit messages. Within a project it works on every GitLab; across a group or all of GitLab only with advanced search.",
  error: Failure,
  id: "gitlab::search::commits",
  input: Schema.Struct(where).check(within),
  output: Schema.Struct({
    commits: Schema.Array(Commit),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const Release = Schema.Struct({
  author: maybe(User),
  created_at: Schema.String,
  description: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  released_at: Schema.String,
  tag_name: Schema.String,
  upcoming_release: Schema.optionalKey(Schema.Boolean),
});

export const listReleases = defineFunction({
  title: "List releases",
  description: "Lists a GitLab project's releases, newest first.",
  error: Failure,
  id: "gitlab::release::list",
  input: Schema.Struct({ account, project: ProjectId, ...paging }),
  output: Schema.Struct({
    releases: Schema.Array(Release),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const viewRelease = defineFunction({
  title: "Read a release",
  description: "Reads one GitLab release by its tag, with its notes.",
  error: Failure,
  id: "gitlab::release::view",
  input: Schema.Struct({
    account,
    project: ProjectId,
    tag: Ref.annotate({ description: "The release's tag." }),
  }),
  output: Release,
  readOnly: true,
});
