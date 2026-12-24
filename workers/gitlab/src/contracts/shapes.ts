/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes every area shares: how a project, a number and a page are named in an input, and
// the people, commits and diffs that come back. Outputs keep GitLab's own field names, so what a
// person reads in GitLab's API docs holds here; fields not named are dropped.
import { Schema } from "effect";

import { isGroup, isNamedProject, isProject, isPlainBranch } from "../paths.ts";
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

/** A part that names no file: a dot or two, each encoded or not, as whatever decodes it again reads them. */
const DOTS = /^(?:\.|%2e){1,2}$/iu;
export const isDots = (part: string) => DOTS.test(part);
const notDots = (value: string) =>
  !value.split("/").some(isDots) || "a path may not hold . or .. parts";

export const ProjectId = Schema.String.check(
  Schema.makeFilter(
    (value: string) =>
      isProject(value) ||
      "a project is its full path such as group/project, or its numeric id"
  )
).annotate({
  description:
    "The project: its full path such as group/subgroup/project, or its numeric id.",
});

/** The same for a function that asks: a number says nothing to the person approving it. */
export const NamedProject = Schema.String.check(
  Schema.makeFilter(
    (value: string) =>
      isNamedProject(value) ||
      "name the project by its full path such as group/project (path_with_namespace of gitlab::repo::view), not by its number: the person approving reads it"
  )
).annotate({
  description:
    "The project's full path such as group/subgroup/project, never its number: the person reads it when approving.",
});

export const GroupId = Schema.String.check(
  Schema.makeFilter(
    (value: string) =>
      isGroup(value) ||
      "a group is its full path such as group/subgroup, or its numeric id"
  )
).annotate({
  description: "The group: its full path such as group/subgroup, or its id.",
});

/** What a file's answer says when connect blanked something in it. */
export const blanked = optional(
  Schema.Literal(true),
  "The account's own token stood in the file and was blanked, so it is not quite as GitLab has it."
);

/** A file's path in a repository, such as src/index.ts. */
export const FilePath = Schema.NonEmptyString.check(
  Schema.isPattern(/^[^\p{Cc}\p{Cs}\\]+$/u),
  Schema.makeFilter(notDots)
).annotate({ description: "The path in the repository, such as src/a.ts." });

/** A path inside a job's artifacts, such as coverage/index.html: no empty part, so no // or trailing /. */
export const ArtifactPath = FilePath.check(
  Schema.makeFilter(
    (value: string) =>
      value.split("/").every((part) => part !== "") ||
      "a file's path has no empty part: no leading, trailing or doubled /"
  )
).annotate({
  description:
    "The file's path inside the artifacts, such as coverage/index.html.",
});

/** A branch, tag or commit. Git allows no .. in one, so none can climb out of a path. */
export const Ref = Schema.NonEmptyString.check(
  Schema.makeFilter(
    (value: string) =>
      (!/[\p{Cc}\p{Cs}]/u.test(value) &&
        !value.includes("..") &&
        !/^\/|\/\/|\/$/u.test(value) &&
        !isDots(value)) ||
      "a ref holds no control characters, no .. and no empty part between slashes, and is not ."
  )
);

const plainName = Schema.makeFilter(
  (value: string) =>
    isPlainBranch(value) ||
    "give the branch's plain name: main, not refs/heads/main"
);
/** The same for a function that asks, where one branch has one name: it is compared, and read. */
export const PlainRef = Ref.check(plainName);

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

/** Optional so callers can decode answers from workers older than the field. */
export const NextPage = Schema.NullOr(Iid).annotate({
  description:
    "Pass this number as page and keep per_page unchanged. Follow the next link first, then X-Next-Page. Otherwise a full page gives the following number and a short or empty page gives null. Older workers may omit this field.",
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
export const Labels = Schema.Array(
  Schema.NonEmptyString.check(
    Schema.makeFilter(
      (label: string) =>
        !label.includes(",") ||
        "a label's name holds no comma, where GitLab ends one label and begins the next: give each on its own"
    )
  )
);
/** Somebody's username, without the @. */
export const Username = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u)
);
/** People by username, which the person approving reads. */
export const Usernames = Schema.Array(Username);

/** A commit by its whole hash, as GitLab compares it with the head. */
export const Sha = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u)
);

/** What a thing is called now, for the person approving a change of it. */
const asNow = (what: string) => ({
  description: `The ${what} as it is now. The person reads it when approving, and nothing changes when it is another.`,
});
export const nameNow = (what: string) =>
  Schema.NonEmptyString.annotate(asNow(what));
export const refNow = (what: string) =>
  Schema.NonEmptyString.check(plainName).annotate(asNow(what));
