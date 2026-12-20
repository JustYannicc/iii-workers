/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What GitLab tells a person: their to-do list (mentions, review requests, assignments, failed
// pipelines), activity, and the CI/CD variables of a project, whose values never come back.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Refusal } from "./planned.ts";
import {
  account,
  Failure,
  maybe,
  NumericId,
  optional,
  paging,
  ProjectId,
  User,
  NextPage,
} from "./shapes.ts";

export const Todo = Schema.Struct({
  action_name: Schema.String.annotate({
    description:
      "Why it is there, such as assigned, mentioned, review_requested, build_failed, approval_required.",
  }),
  author: maybe(User),
  body: maybe(Schema.String),
  created_at: Schema.String,
  id: Schema.Int,
  project: maybe(Schema.Struct({ path_with_namespace: Schema.String })),
  state: Schema.String,
  target_type: Schema.String,
  target_url: maybe(Schema.String),
});

export const Event = Schema.Struct({
  action_name: Schema.String,
  author_username: maybe(Schema.String),
  created_at: Schema.String,
  id: Schema.Int,
  project_id: maybe(Schema.Int),
  push_data: maybe(
    Schema.Struct({
      commit_count: Schema.Int,
      commit_title: maybe(Schema.String),
      ref: maybe(Schema.String),
    })
  ),
  target_title: maybe(Schema.String),
  target_type: maybe(Schema.String),
});

export const Variable = Schema.Struct({
  description: maybe(Schema.String),
  environment_scope: Schema.String,
  hidden: Schema.optionalKey(Schema.Boolean),
  key: Schema.String,
  masked: Schema.Boolean,
  protected: Schema.Boolean,
  raw: Schema.optionalKey(Schema.Boolean),
  variable_type: Schema.String,
});

export const listTodos = defineFunction({
  description:
    "Reads the account's GitLab to-do list: what asks for it, such as a review request, a mention, an assignment or a failed pipeline. Pending ones unless asked.",
  error: Failure,
  id: "gitlab::todo::list",
  input: Schema.Struct({
    account,
    state: optional(
      Schema.Literals(["pending", "done"]),
      "pending unless given."
    ),
    ...paging,
  }),
  output: Schema.Struct({
    todos: Schema.Array(Todo),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const doneTodo = defineFunction({
  description: "Marks one GitLab to-do done, or all of them without an id.",
  error: Failure,
  id: "gitlab::todo::done",
  input: Schema.Struct({
    account,
    id: optional(NumericId, "The to-do; all without it."),
  }),
  output: Schema.Struct({ done: Schema.Boolean }),
});

export const listEvents = defineFunction({
  description:
    "Reads GitLab activity, newest first: the account's own, or a project's. after narrows it to recent days.",
  error: Failure,
  id: "gitlab::event::list",
  input: Schema.Struct({
    account,
    after: optional(
      Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
      "Only events after this day, YYYY-MM-DD."
    ),
    project: optional(
      ProjectId,
      "A project's activity instead of the account's."
    ),
    ...paging,
  }),
  output: Schema.Struct({
    events: Schema.Array(Event),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const listVariables = defineFunction({
  description:
    "Lists a GitLab project's CI/CD variables: names, scopes and whether masked or protected. Values never come back.",
  error: Failure,
  id: "gitlab::variable::list",
  input: Schema.Struct({ account, project: ProjectId, ...paging }),
  output: Schema.Struct({
    variables: Schema.Array(Variable),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

const VariableKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_]{1,255}$/u)
);

export const setVariable = defineFunction({
  description:
    "Creates or changes a GitLab project's CI/CD variable that is not a secret, such as a feature switch or a version. Setting a masked one, or changing one that is masked or hidden, fails with NotOffered: its value must come from the secret store.",
  error: Refusal,
  id: "gitlab::variable::set",
  input: Schema.Struct({
    account,
    description: optional(Schema.String, "What it is for."),
    environment_scope: optional(
      Schema.NonEmptyString,
      "Which environments it is for; * (all) unless given."
    ),
    key: VariableKey,
    masked: optional(
      Schema.Boolean,
      "Masked in job logs; refused, see the description."
    ),
    project: ProjectId,
    protected: optional(Schema.Boolean, "Only on protected branches and tags."),
    raw: optional(Schema.Boolean, "$ in it is not expanded."),
    value: Schema.String,
    variable_type: optional(
      Schema.Literals(["env_var", "file"]),
      "env_var unless given."
    ),
  }),
  output: Variable,
});

export const deleteVariable = defineFunction({
  description: "Deletes a GitLab project's CI/CD variable.",
  error: Failure,
  id: "gitlab::variable::delete",
  input: Schema.Struct({
    account,
    environment_scope: optional(
      Schema.NonEmptyString,
      "Which one, when the key has several scopes."
    ),
    key: VariableKey,
    project: ProjectId,
  }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});
