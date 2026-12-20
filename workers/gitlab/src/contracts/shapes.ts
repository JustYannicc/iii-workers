/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes every area shares: how a project, a number and a page are named in an input, and
// the people, commits and diffs that come back. Outputs keep GitLab's own field names, so what a
// person reads in GitLab's API docs holds here; fields not named are dropped.
import { Schema } from "effect";

import { service } from "../service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any GitLab function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
export const { account } = service;

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** A field GitLab leaves out on some instances or versions, and sends as null on others. */
export const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

const PROJECT = /^(?:[0-9]+|[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)$/u;
const GROUP = /^(?:[0-9]+|[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)$/u;
const notDots = (value: string) =>
  value.split("/").every((part) => part !== "." && part !== "..") ||
  "a path may not hold . or .. parts";

export const ProjectId = Schema.String.check(
  Schema.isPattern(PROJECT),
  Schema.makeFilter(notDots)
).annotate({
  description:
    "The project: its full path such as group/subgroup/project, or its numeric id.",
});

export const GroupId = Schema.String.check(
  Schema.isPattern(GROUP),
  Schema.makeFilter(notDots)
).annotate({
  description: "The group: its full path such as group/subgroup, or its id.",
});

/** A file's path in a repository, such as src/index.ts. */
export const FilePath = Schema.NonEmptyString.check(
  Schema.isPattern(/^[^\0\\]+$/u),
  Schema.makeFilter(notDots)
).annotate({ description: "The path in the repository, such as src/a.ts." });

/** A path inside a job's artifacts, such as coverage/index.html: no empty part, so no // or trailing /. */
export const ArtifactPath = FilePath.check(
  Schema.makeFilter(
    (value: string) =>
      value.split("/").every((part) => part !== "") ||
      "an artifact's path has no empty part: no leading, trailing or doubled /"
  )
).annotate({
  description:
    "The file's path inside the artifacts, such as coverage/index.html.",
});

/** A branch, tag or commit. Git allows no .. in one, so none can climb out of a path. */
export const Ref = Schema.NonEmptyString.check(
  Schema.makeFilter(
    (value: string) =>
      (!/\p{Cc}/u.test(value) && !value.includes("..") && value !== ".") ||
      "a ref holds no control characters and no .., and is not ."
  )
);

export const Iid = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
export const NumericId = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const dateOrder = {
  order_by: optional(
    Schema.Literals(["created_at", "updated_at"]),
    "Order by creation time (the default) or last update."
  ),
  sort: optional(
    Schema.Literals(["asc", "desc"]),
    "Oldest first (asc) or newest first (desc, the default)."
  ),
};

export const paging = {
  page: optional(Iid, "Which page, 1 unless given."),
  per_page: optional(
    Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })),
    "How many per page, the per_page setting unless given."
  ),
};

/**
 * The page after the one answered, as GitLab names it; null on the last page. Optional in the
 * contract so a caller built on it still reads an answer from a worker older than the field;
 * this worker always sends it.
 */
export const NextPage = Schema.NullOr(Iid).annotate({
  description:
    "The page to ask for next, or null when this was the last: pass it as page to read on. Always sent; absent only from a worker older than the field.",
});
/** A person, as GitLab names an author, assignee or reviewer. */
export const User = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  username: Schema.String,
  web_url: Schema.String,
});
export type User = typeof User.Type;

export const Commit = Schema.Struct({
  author_email: Schema.optionalKey(Schema.String),
  author_name: Schema.String,
  authored_date: Schema.optionalKey(Schema.String),
  committed_date: Schema.optionalKey(Schema.String),
  id: Schema.String,
  message: Schema.optionalKey(Schema.String),
  parent_ids: Schema.optionalKey(Schema.Array(Schema.String)),
  short_id: Schema.String,
  title: Schema.String,
  web_url: Schema.optionalKey(Schema.String),
});
export type Commit = typeof Commit.Type;

/** One file's change, as a unified diff. */
export const Diff = Schema.Struct({
  a_mode: optional(
    Schema.NullOr(Schema.String),
    "Git file mode before the change."
  ),
  b_mode: optional(
    Schema.NullOr(Schema.String),
    "Git file mode after the change."
  ),
  collapsed: optional(
    Schema.NullOr(Schema.Boolean),
    "When true, GitLab collapsed this file's diff, leaving it empty or incomplete."
  ),
  deleted_file: Schema.Boolean,
  diff: Schema.String,
  new_file: Schema.Boolean,
  new_path: Schema.String,
  old_path: Schema.String,
  renamed_file: Schema.Boolean,
  too_large: optional(
    Schema.NullOr(Schema.Boolean),
    "When true, this file's diff is empty or incomplete because it exceeded GitLab's size limit."
  ),
});
export type Diff = typeof Diff.Type;

export const Note = Schema.Struct({
  author: User,
  body: Schema.String,
  created_at: Schema.String,
  id: Schema.Int,
  position: maybe(
    Schema.Struct({
      new_line: maybe(Schema.Int),
      new_path: maybe(Schema.String),
      old_line: maybe(Schema.Int),
      old_path: maybe(Schema.String),
    })
  ).annotate({ description: "Where in the diff a review comment sits." }),
  resolvable: Schema.optionalKey(Schema.Boolean),
  resolved: Schema.optionalKey(Schema.Boolean),
  system: Schema.Boolean.annotate({
    description: "Written by GitLab itself, such as 'added 1 commit'.",
  }),
});
export type Note = typeof Note.Type;

export const Milestone = Schema.Struct({
  id: Schema.Int,
  title: Schema.String,
});

/** Labels to put on an item, by name. */
export const Labels = Schema.Array(Schema.NonEmptyString);
export const UserIds = Schema.Array(NumericId);
