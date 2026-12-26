// How a project merges: by which method, what a merge needs, and what its commits say.
import { Schema } from "effect";

import {
  ALL_MERGES,
  LOOSENS_MERGES,
  NEEDS_REBASE,
  NO_PIPELINE_NO_MERGE,
} from "../phrases.ts";
import { after, closes, ending, GITLAB, tells } from "../said.ts";
import { fitted, quoted } from "../words.ts";
import { asking, AskFailure, changesNothing } from "./asking.ts";
import { account, maybe, NamedProject, optional } from "./shapes.ts";

const Method = Schema.Literals(["merge", "rebase_merge", "ff"]);
const Squash = Schema.Literals([
  "never",
  "always",
  "default_on",
  "default_off",
]);
/** GitLab takes no longer one. */
const Template = Schema.String.check(Schema.isMaxLength(500));

/** What GitLab has now; one it leaves out it does not tell. */
export const MergeSettings = Schema.Struct({
  allow_merge_on_skipped_pipeline: maybe(Schema.Boolean),
  merge_commit_template: maybe(Schema.String),
  merge_method: maybe(Schema.String),
  only_allow_merge_if_all_discussions_are_resolved: maybe(Schema.Boolean),
  only_allow_merge_if_pipeline_succeeds: maybe(Schema.Boolean),
  remove_source_branch_after_merge: maybe(Schema.Boolean),
  squash_commit_template: maybe(Schema.String),
  squash_option: maybe(Schema.String),
});

const METHODS = {
  ff: "fast-forward",
  merge: "merge commit",
  rebase_merge: "merge commit on a rebased branch",
} as const;
const SQUASHES = {
  always: "always",
  default_off: "only when asked for",
  default_on: "unless turned off",
  never: "never",
} as const;

const named = { account, project: NamedProject };
const NOW =
  "as gitlab::api::get of the project answers it. The person reads it, and nothing changes when it is otherwise.";
const templateNow = (which: string) =>
  optional(
    Template,
    `The ${which} template it has now, ${NOW} Empty for none.`
  );

/** What the words of a template are; GitLab has its own where there is none. */
const wordsOf = (template: string, most: number) =>
  template === "" ? "GitLab's own words" : quoted(template, most);
/** What a pair says, where the call has both; one alone is refused. */
const instead = <T>(
  to: T | undefined,
  was: T | undefined,
  says: (one: T) => string
) =>
  to === undefined || was === undefined
    ? undefined
    : `${says(to)} instead of ${says(was)}`;
/** What a yes or no says; the other is what it is now. */
const either = (is: boolean | undefined, yes: string, no: string) => {
  if (is === undefined) {
    return;
  }
  return is ? yes : no;
};

const PAIRS = [
  "merge_method",
  "squash_option",
  "merge_commit_template",
  "squash_commit_template",
] as const;

export const { contract: changeMerging, describe: describeChangeMerging } =
  asking({
    description:
      "Changes how a project merges: its method, squashing, what a merge needs, whether branches go after it, and what its commits say. Give only what changes: a true or false is the opposite of what it is now, and each of the others needs its _now. gitlab::api::get of the project answers them all. It is done only when the answer's changed is true.",
    error: AskFailure,
    id: "gitlab::project::change-merging",
    input: Schema.Struct({
      ...named,
      allow_merge_on_skipped_pipeline: optional(
        Schema.Boolean,
        "Whether a skipped pipeline counts as passed."
      ),
      merge_commit_template: optional(
        Template,
        "What each merge commit says, with GitLab's variables such as %{title}; empty for GitLab's own words."
      ),
      merge_commit_template_now: templateNow("merge commit"),
      merge_method: optional(
        Method,
        "merge: a merge commit each time. rebase_merge: the same, but only when the branch is not behind its target. ff: no merge commit, and only when it is not behind."
      ),
      merge_method_now: optional(Method, `The method it has now, ${NOW}`),
      only_allow_merge_if_all_discussions_are_resolved: optional(
        Schema.Boolean,
        "Whether a merge needs every thread resolved."
      ),
      only_allow_merge_if_pipeline_succeeds: optional(
        Schema.Boolean,
        "Whether a merge needs a passed pipeline. With true nothing can be merged where no pipeline runs."
      ),
      remove_source_branch_after_merge: optional(
        Schema.Boolean,
        "Whether new merge requests are set to delete their branch."
      ),
      squash_commit_template: optional(
        Template,
        "What each squash commit says; empty for GitLab's own words."
      ),
      squash_commit_template_now: templateNow("squash commit"),
      squash_option: optional(
        Squash,
        "Whether merging makes one commit of all: never, always, default_on or default_off, which a merge request can set otherwise."
      ),
      squash_option_now: optional(Squash, `What it is now, ${NOW}`),
    }),
    line: (call) =>
      fitted((most, say) => {
        const needsPipeline = call.only_allow_merge_if_pipeline_succeeds;
        const needsThreads =
          call.only_allow_merge_if_all_discussions_are_resolved;
        const skipped = call.allow_merge_on_skipped_pipeline;
        const templates = [
          call.merge_commit_template,
          call.squash_commit_template,
        ];
        const says = after(
          instead(
            call.merge_method,
            call.merge_method_now,
            (one) => METHODS[one]
          ),
          instead(
            call.squash_option,
            call.squash_option_now,
            (one) => `squash ${SQUASHES[one]}`
          ),
          either(
            needsPipeline,
            "only with a passed pipeline",
            "without a passed pipeline too"
          ),
          either(
            skipped,
            "a skipped pipeline counts as passed",
            "a skipped pipeline no longer counts as passed"
          ),
          either(
            needsThreads,
            "only with all threads resolved",
            "with open threads too"
          ),
          either(
            call.remove_source_branch_after_merge,
            "new merge requests delete their branch",
            "new merge requests keep their branch"
          ),
          instead(
            call.merge_commit_template,
            call.merge_commit_template_now,
            (one) => `merge commits say ${wordsOf(one, most)}`
          ),
          instead(
            call.squash_commit_template,
            call.squash_commit_template_now,
            (one) => `squash commits say ${wordsOf(one, most)}`
          )
        );
        return `Change how ${say(GITLAB)}${call.project} merges${says.replace(/^,/u, ":")}${ending(
          say,
          (needsPipeline === false ||
            needsThreads === false ||
            skipped === true) &&
            LOOSENS_MERGES,
          needsPipeline === true && NO_PIPELINE_NO_MERGE,
          (call.merge_method === "ff" ||
            call.merge_method === "rebase_merge") &&
            NEEDS_REBASE,
          closes("Each merge", ...templates),
          tells(...templates),
          ALL_MERGES
        )}`;
      }, call.account),
    output: Schema.Struct({
      before: MergeSettings.annotate({ description: "What it was." }),
      changed: Schema.Boolean.annotate({
        description: "Whether GitLab has all of it as asked.",
      }),
      settings: MergeSettings.annotate({ description: "What GitLab has now." }),
      why_not: optional(
        Schema.String,
        "What is otherwise, in words, when something is."
      ),
    }),
    shorter: () => "change fewer settings at once",
    wrong: (call) => {
      for (const field of PAIRS) {
        const to = call[field];
        const was = call[`${field}_now`];
        if ((to === undefined) !== (was === undefined)) {
          return `${field} and ${field}_now go together: what it becomes, and what it is now`;
        }
        if (to !== undefined && to === was) {
          return `${field} is that already: leave out what stays`;
        }
      }
      return changesNothing(Object.keys(call), Object.keys(named));
    },
  });
