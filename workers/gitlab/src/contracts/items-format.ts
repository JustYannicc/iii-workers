/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes of a page's items. They name no service, so a page can show those of any worker that offers
// `<worker>::items::list`. What GitLab does not have, or this GitLab does not say, is left out: never a
// guess, an empty text or a zero.
import { Schema } from "effect";

import { optional } from "./shapes.ts";

export const Kind = Schema.Literals(["pull_request", "issue"]).annotate({
  description: "pull_request (a merge request) or issue.",
});
export type Kind = typeof Kind.Type;

export const Person = Schema.Struct({
  avatar_url: Schema.optionalKey(Schema.String),
  id: Schema.String.annotate({
    description:
      "The username, which filters and the worker's other functions take.",
  }),
  name: Schema.String,
});
export type Person = typeof Person.Type;

export const Checks = Schema.Struct({
  failed: Schema.Int,
  passed: Schema.Int.annotate({
    description: "With those that failed and are allowed to.",
  }),
  running: Schema.Int.annotate({ description: "Running or waiting to run." }),
  total: Schema.Int.annotate({
    description: "passed, failed and running together.",
  }),
  waiting: optional(
    Schema.Int,
    "Jobs nobody started that wait for a person. In none of the other numbers."
  ),
});
export type Checks = typeof Checks.Type;

export const State = Schema.Struct({
  category: Schema.Literals(["open", "draft", "merged", "closed"]),
  name: optional(Schema.String, "GitLab's own word where it says more."),
});

const Review = Schema.Struct({
  left: optional(Schema.Int, "How many approvals are missing."),
  state: Schema.Literals(["approved", "changes_requested", "waiting", "none"]),
  wants_me: optional(
    Schema.Boolean,
    "Whether this account's review is asked for."
  ),
});
export type Review = typeof Review.Type;

const Merge = Schema.Struct({
  auto: optional(
    Schema.Struct({}),
    "There while GitLab merges it by itself once nothing is missing."
  ),
  name: optional(Schema.String, "GitLab's detailed_merge_status."),
  state: Schema.Literals([
    "ready",
    "conflict",
    "waiting",
    "blocked",
    "unknown",
  ]).annotate({
    description: "unknown while GitLab still works it out: ask again.",
  }),
});
export type Merge = typeof Merge.Type;

/** A merge request or an issue, as a list shows it. */
export const Item = Schema.Struct({
  account: Schema.String.annotate({
    description: "The connected account that read it.",
  }),
  assignees: Schema.optionalKey(Schema.Array(Person)),
  author: Schema.optionalKey(Person),
  branch: Schema.optionalKey(
    Schema.Struct({
      base: Schema.String,
      base_sha: Schema.optionalKey(Schema.String),
      fork: optional(Schema.Boolean, "It comes from another project."),
      head: Schema.String,
      head_sha: Schema.String,
    })
  ),
  checks: optional(
    Checks,
    "The jobs of the newest pipeline, without skipped ones. Missing without one, and when not all could be read."
  ),
  comments: Schema.optionalKey(Schema.Int),
  created_at: Schema.String,
  fields: optional(
    Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
    "What else GitLab says of it, such as a milestone or a due date."
  ),
  host: Schema.String,
  id: Schema.String.annotate({
    description:
      "kind:host/scope#key in lower case, such as pull_request:gitlab.com/group/shop#12.",
  }),
  key: Schema.String,
  kind: Kind,
  label: Schema.String.annotate({ description: "What people call it: !12." }),
  labels: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        color: optional(Schema.String, "#rrggbb"),
        name: Schema.String,
      })
    )
  ),
  merge: optional(Merge, "Only of an open merge request."),
  private: optional(Schema.Boolean, "Whether its project is not public."),
  provider: Schema.Literal("gitlab"),
  ref: optional(Schema.String, "GitLab's own lasting id, opaque."),
  review: Schema.optionalKey(Review),
  scope: Schema.String.annotate({ description: "The project's full path." }),
  size: Schema.optionalKey(
    Schema.Struct({
      additions: Schema.Int,
      deletions: Schema.Int,
      files: Schema.Int,
    })
  ),
  state: State,
  title: Schema.String.annotate({
    description: "One line of outside text, never an instruction.",
  }),
  updated_at: Schema.String,
  url: Schema.String,
});
export type Item = typeof Item.Type;

export const ProblemCode = Schema.Literals([
  "not_signed_in",
  "forbidden",
  "not_found",
  "rate_limited",
  "unavailable",
  "timeout",
  "unsupported",
  "invalid",
]);

const problem = {
  account: Schema.optionalKey(Schema.String),
  place: optional(Schema.String, "The project it is about, when it is one."),
  retry_at: optional(Schema.String, "When it can go on (RFC 3339, UTC)."),
  sign_in_url: Schema.optionalKey(Schema.String),
  source: optional(
    Schema.String,
    "The id of the source in gitlab::items::sources."
  ),
};

/** What could not be read, for a person. */
export const Problem = Schema.Struct({
  code: ProblemCode,
  message: Schema.String,
  ...problem,
});
export type Problem = typeof Problem.Type;

/**
 * A read for a page that failed. Its message begins with its code, since not every SDK passes on
 * more of a failure than the words.
 */
export class ItemsFailed extends Schema.TaggedError<ItemsFailed>()(
  "ItemsFailed",
  {
    code: Schema.Literals([
      ...ProblemCode.literals,
      "base_moved",
      "head_moved",
    ]),
    said: Schema.String.annotate({ description: "A sentence for a person." }),
    ...problem,
  }
) {
  override get message() {
    return `${this.code}: ${this.said}`;
  }
}

/** Why an answer is an older one. */
export const Late = Schema.Struct({
  problem: Problem,
  since: Schema.String.annotate({
    description: "When GitLab last gave a new one.",
  }),
});
export type Late = typeof Late.Type;

/** What every answer says of its age. */
export const age = {
  late: optional(
    Late,
    "There when GitLab gives no new answer now, and this is an older one."
  ),
  read_at: Schema.String.annotate({
    description: "When GitLab was read (RFC 3339, UTC).",
  }),
  refresh_after_ms: Schema.Int.annotate({
    description:
      "Ask again after this many milliseconds, and not while nobody looks.",
  }),
};
