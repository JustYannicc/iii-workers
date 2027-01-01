/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes of a page's items. They name no service, so a page can show those of any worker that offers
// `<worker>::items::list`. What a service does not have, or does not say, is left out: never a guess, an
// empty text or a zero. The names and what they mean are the same for every worker.
import { Schema } from "effect";

/** A field that can be missing, and what it says when it is there. */
export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

export const Kind = Schema.Literals(["pull_request", "issue"]).annotate({
  description: "pull_request (GitLab calls it a merge request) or issue.",
});
export type Kind = typeof Kind.Type;

export const Person = Schema.Struct({
  avatar_url: Schema.optionalKey(Schema.String),
  id: Schema.String.annotate({
    description:
      "What filters and the worker's other functions take: a username, or an account's id.",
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
  name: optional(Schema.String, "The service's own word where it says more."),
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
    "There while the service merges it by itself once nothing is missing."
  ),
  name: optional(Schema.String, "The service's own word for it."),
  queue: Schema.optionalKey(
    Schema.Struct({ position: Schema.Int, state: Schema.String })
  ),
  state: Schema.Literals([
    "ready",
    "conflict",
    "waiting",
    "blocked",
    "unknown",
  ]).annotate({
    description: "unknown while the service still works it out: ask again.",
  }),
});
export type Merge = typeof Merge.Type;

/** A pull request or an issue, as a list shows it. */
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
    "The jobs of its newest commit, without skipped ones. Missing without one, and when not all could be read."
  ),
  comments: Schema.optionalKey(Schema.Int),
  created_at: Schema.String,
  fields: optional(
    Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
    "What else the service says of it, such as a milestone or a due date."
  ),
  host: Schema.String,
  id: Schema.String.annotate({
    description:
      "kind:host/scope#key in lower case, such as pull_request:gitlab.com/group/shop#12.",
  }),
  key: Schema.String,
  kind: Kind,
  label: Schema.String.annotate({
    description: "What people call it: !12, SHOP-7.",
  }),
  labels: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        color: optional(Schema.String, "#rrggbb"),
        name: Schema.String,
      })
    )
  ),
  merge: optional(Merge, "Only of an open pull request."),
  private: optional(Schema.Boolean, "Whether its project is not public."),
  provider: Schema.String.annotate({
    description: "The service, by its worker's name.",
  }),
  ref: optional(Schema.String, "The service's own lasting id, opaque."),
  review: Schema.optionalKey(Review),
  scope: Schema.String.annotate({
    description: "The project, as the service names it in an address.",
  }),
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
  waits_for: Schema.NullOr(
    Schema.Literals([
      "conflict",
      "failed_checks",
      "changes_requested",
      "draft",
      "my_review",
      "running_checks",
      "review",
      "behind",
      "queue",
      "checks",
      "ready",
      "blocked",
    ])
  ).annotate({
    description:
      "For row text and sorting. A merge always uses its own fresh read and never this word.",
  }),
});
export type Item = typeof Item.Type;

type Standing = Pick<Item, "kind" | "state" | "checks" | "review" | "merge">;

/** The first reason to show, even when other parts of the row are still being read. */
export const waitsFor = (row: Standing, behind = false): Item["waits_for"] => {
  const { kind, state } = row;
  if (
    kind !== "pull_request" ||
    (state.category !== "open" && state.category !== "draft")
  ) {
    return null;
  }
  return reviewWait(row) ?? mergeWait(row, behind);
};

const reviewWait = ({
  checks,
  merge,
  review,
  state,
}: Standing): Item["waits_for"] => {
  if (merge?.state === "conflict") {
    return "conflict";
  }
  if ((checks?.failed ?? 0) > 0) {
    return "failed_checks";
  }
  if (review?.state === "changes_requested") {
    return "changes_requested";
  }
  if (state.category === "draft") {
    return "draft";
  }
  if (review?.wants_me === true) {
    return "my_review";
  }
  if ((checks?.running ?? 0) > 0) {
    return "running_checks";
  }
  if (review?.state === "waiting") {
    return "review";
  }
  return null;
};

const mergeWait = (
  { merge, review, checks }: Standing,
  behind: boolean
): Item["waits_for"] => {
  if (behind) {
    return "behind";
  }
  if (merge?.queue !== undefined) {
    return "queue";
  }
  if (merge?.state === "waiting") {
    return "checks";
  }
  if (
    merge === undefined &&
    review?.state === "approved" &&
    (checks?.passed ?? 0) > 0
  ) {
    return "ready";
  }
  return merge?.state === "ready" || merge?.state === "blocked"
    ? merge.state
    : null;
};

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
    "The id of the source in the worker's items::sources."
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
    description: "When the service last gave a new one.",
  }),
});
export type Late = typeof Late.Type;

/** What every answer says of its age. */
export const age = {
  late: optional(
    Late,
    "There when the service gives no new answer now, and this is an older one."
  ),
  read_at: Schema.String.annotate({
    description: "When the service was read (RFC 3339, UTC).",
  }),
  refresh_after_ms: Schema.Int.annotate({
    description:
      "Ask again after this many milliseconds, and not while nobody looks.",
  }),
};

/** What a page needs no timer for. */
export const Watches = Schema.Array(Schema.Literals(["item", "list"])).annotate(
  {
    description:
      "What the worker itself looks at again while its items::on-change is observed: item, those an observer names in ids; list, those of its places or accounts. For these nobody else has to ask on a timer.",
  }
);

export const Need = Schema.Struct({
  field: Schema.String.annotate({
    description:
      "The field of the input. With dots it is a field within another: fields.resolution.name is { fields: { resolution: { name } } }, beside what is fixed there.",
  }),
  name: Schema.String,
  of: optional(
    Schema.Literals([
      "boolean",
      "date",
      "number",
      "line",
      "line_comments",
      "people",
      "person",
      "labels",
      "milestone",
    ]),
    "What goes there; a text when it is missing. A date is YYYY-MM-DD. A line is an on, as the worker's items::files gives it; line_comments a list of { on, body }. people and labels are lists of ids, person is one id. The names for people, a person, labels and milestone are in its items::choices."
  ),
  removes: optional(Schema.Boolean, "It takes something away."),
  required: Schema.Boolean,
  value: optional(
    Schema.Union([Schema.Boolean, Schema.String]),
    "What the field starts with."
  ),
  values: optional(
    Schema.Union([
      Schema.Array(Schema.String),
      Schema.Array(
        Schema.Struct({
          id: Schema.Union([Schema.Boolean, Schema.String]),
          name: Schema.String,
        })
      ),
    ]),
    "It takes one of these. A text is what a person reads too; of the others the id goes in and the person reads the name. None is chosen beforehand unless value says so."
  ),
});
export type Need = typeof Need.Type;

const Blocked = Schema.Struct({
  name: optional(Schema.String, "The service's word, or needs_approval."),
  why: Schema.String,
});

const Fixed = Schema.Record(Schema.String, Schema.Json);

/** Something that can be done, and with which call. */
export const Action = Schema.Struct({
  action: Schema.String.annotate({
    description:
      "comment, review, approve, unapprove, merge, auto_merge, stop_auto_merge, update_branch, close, reopen, draft, ready, edit, labels, assignees, reviewers, milestone, move, resolve, rerun or watch; edit and delete in a comment's own can. One can be there twice, each for its own field.",
  }),
  also: optional(
    Schema.Array(Schema.String),
    "What else happens with it, for the person to read before."
  ),
  asks: Schema.Boolean.annotate({
    description:
      "Whether a page asks the person first, and only for what is on the screen.",
  }),
  blocked: optional(Blocked, "It exists, and cannot be done now."),
  choices: optional(
    Schema.Array(
      Schema.Struct({
        blocked: optional(
          Blocked,
          "This one cannot be chosen here, the others can."
        ),
        id: Schema.String,
        input: optional(Fixed, "Its own part of the input."),
        name: Schema.String,
        needs: optional(
          Schema.Array(Need),
          "What else goes in when it is chosen."
        ),
      })
    ),
    "One of these has to be chosen."
  ),
  function_id: Schema.String,
  input: Fixed.annotate({
    description:
      "The part of its input that is fixed: what goes in is what was read here.",
  }),
  needs: optional(Schema.Array(Need), "What else goes into the input."),
});
export type Action = typeof Action.Type;

export const Tie = Schema.Struct({
  item: Schema.Struct({
    id: Schema.String,
    label: Schema.String,
    state: State,
    title: Schema.String,
    url: Schema.String,
  }),
  relation: Schema.Literals([
    "closes",
    "closed_by",
    "blocks",
    "blocked_by",
    "parent",
    "child",
    "relates",
  ]),
});
export type Tie = typeof Tie.Type;
