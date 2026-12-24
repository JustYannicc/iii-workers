// A project's CI/CD variables set and deleted. They change what everybody's next pipeline does, and
// a value replaced or deleted is gone (it is never read here), so both ask the person first.
import { Schema } from "effect";

import { after, ending, GITLAB } from "../said.ts";
import { fitted, quoted, whole } from "../words.ts";
import type { Phrase, Say } from "../words.ts";
import { asking, AskFailure } from "./asking.ts";
import { Variable } from "./inbox.ts";
import { MASKED_VALUE, NotOffered } from "./planned.ts";
import { account, NamedProject, optional } from "./shapes.ts";

const VariableKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_]{1,255}$/u)
);

/** Which environments, as the person reads them. */
const scopeOf = (scope: string) =>
  scope === "*" ? "all environments" : `the environments ${whole(scope)}`;

/** Which branches' pipelines get it, what becomes of a $ in it, and who can read it in a log. */
const PROTECTED: Phrase = {
  brief: "PROTECTED BRANCHES ONLY",
  full: "only for protected branches",
};
const UNPROTECTED: Phrase = {
  brief: "FOR EVERY BRANCH",
  full: "NOT protected: every branch gets it",
};
const KEPT: Phrase = { brief: "KEEPS $", full: "$ in it kept" };
const EXPANDED: Phrase = { brief: "EXPANDS $", full: "$ in it expanded" };
const LOGGED: Phrase = { brief: "SHOWN IN LOGS", full: "shown in job logs" };
const REPLACED: Phrase = {
  brief: "; REPLACES A VALUE FOR GOOD",
  full: "; the value it REPLACES is gone for good",
};
const USED: Phrase = {
  brief: "ALL NEXT PIPELINES USE IT",
  full: "Everyone's next pipelines use it",
};

/**
 * One of the same name for all environments, or a group's or the instance's, is used once this is gone.
 * https://docs.gitlab.com/ci/variables/#cicd-variable-precedence
 */
const UNUSED: Phrase = {
  brief: "NEXT PIPELINES TAKE ANOTHER OF THAT NAME, OR NONE",
  full: "Everyone's next pipelines do without it, or take another of that name",
};

/**
 * How a variable reaches a job, said both ways. GitLab takes false for what a call does not say of a
 * new one; one that is there stays as it is.
 */
const flags = (
  {
    description,
    replaces,
    variable_type,
    ...given
  }: {
    readonly description?: string;
    readonly masked?: boolean;
    readonly protected?: boolean;
    readonly raw?: boolean;
    readonly replaces: boolean;
    readonly variable_type?: "env_var" | "file";
  },
  most: number,
  say: Say
) => {
  const left = replaces ? undefined : false;
  const isProtected = given.protected ?? left;
  const raw = given.raw ?? left;
  const masked = given.masked ?? left;
  return after(
    isProtected !== undefined && say(isProtected ? PROTECTED : UNPROTECTED),
    variable_type !== undefined &&
      (variable_type === "file" ? "as a file" : "as a variable"),
    raw !== undefined && say(raw ? KEPT : EXPANDED),
    masked === false && say(LOGGED),
    description !== undefined && `described as ${quoted(description, most)}`
  );
};

export const { contract: setVariable, describe: describeSetVariable } = asking({
  description:
    "Creates or changes a GitLab project's CI/CD variable that is not a secret, such as a feature switch or a version. Setting a masked one, or changing one that is masked or hidden, fails with NotOffered: its value must come from the secret store.",
  error: Schema.Union([AskFailure, NotOffered]),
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
    project: NamedProject,
    protected: optional(
      Schema.Boolean,
      "Only on protected branches and tags. A new one reaches every branch unless given."
    ),
    raw: optional(
      Schema.Boolean,
      "$ in it is not expanded. In a new one it is, unless given."
    ),
    replaces: Schema.Boolean.annotate({
      description:
        "Whether the project has this variable for these environments already (gitlab::variable::list): its value is then gone for good. The person reads it when approving, and nothing changes when it is otherwise.",
    }),
    value: Schema.String,
    variable_type: optional(
      Schema.Literals(["env_var", "file"]),
      "env_var unless given."
    ),
  }),
  line: ({
    account: as,
    environment_scope = "*",
    key,
    project,
    value,
    ...rest
  }) =>
    rest.masked === true
      ? `This will be refused: ${MASKED_VALUE.reason}`
      : fitted(
          (most, say) =>
            `Set the CI/CD variable ${key} of ${say(GITLAB)}${project}, for ${scopeOf(environment_scope)}, to ${quoted(value, most)}${flags(rest, most, say)}${rest.replaces ? say(REPLACED) : ""}${ending(say, USED)}`,
          as
        ),
  output: Schema.Struct({
    ...Variable.fields,
    before: optional(
      Variable,
      "How it was before, when it existed; never its value."
    ),
  }),
});

export const { contract: deleteVariable, describe: describeDeleteVariable } =
  asking({
    description:
      "Deletes a GitLab project's CI/CD variable for good, its value with it.",
    error: AskFailure,
    id: "gitlab::variable::delete",
    input: Schema.Struct({
      account,
      environment_scope: optional(
        Schema.NonEmptyString,
        "Which environments' one, as gitlab::variable::list names its scope; * (all) unless given."
      ),
      key: VariableKey,
      project: NamedProject,
    }),
    line: ({ account: as, environment_scope = "*", key, project }) =>
      fitted(
        (_, say) =>
          `Delete the CI/CD variable ${key} of ${say(GITLAB)}${project}, for ${scopeOf(environment_scope)}, for good, its value with it${ending(say, UNUSED)}`,
        as
      ),
    output: Schema.Struct({
      before: Variable.annotate({
        description: "How it was; its value is gone.",
      }),
      deleted: Schema.Boolean,
    }),
  });
