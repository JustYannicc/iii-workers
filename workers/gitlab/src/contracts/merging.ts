// How a project merges: by which method, what a merge needs, and what its commits say.
import { Schema } from "effect";

import {
  ALL_MERGES,
  CI_AGAIN,
  LOOSENS_MERGES,
  MERGES_BEHIND,
  NEEDS_REBASE,
  NO_PIPELINE_NO_MERGE,
  SET_MERGES,
  SKIPS_CI,
} from "../phrases.ts";
import { after, closes, ending, GITLAB, MAY_RUN, tells } from "../said.ts";
import { skipsCi } from "../texts.ts";
import { fitted, quoted } from "../words.ts";
import type { Phrase, Say } from "../words.ts";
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
  ff: { brief: "fast-forward", full: "fast-forward" },
  merge: { brief: "merge commit", full: "merge commit" },
  rebase_merge: {
    brief: "rebased merge commit",
    full: "merge commit on a rebased branch",
  },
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
/** What a pair says, `what` before it, where the call has both; one alone is refused. */
const instead = <T>(
  to: T | undefined,
  was: T | undefined,
  says: (one: T) => string,
  say: Say,
  what = ""
) =>
  to === undefined || was === undefined
    ? undefined
    : `${what}${says(to)}${say({ brief: ` (WAS ${says(was)})`, full: ` instead of ${says(was)}` })}`;
/** What a yes or no says; the other is what it is now. */
const either = (is: boolean | undefined, yes: string, no: string) => {
  if (is === undefined) {
    return;
  }
  return is ? yes : no;
};

/** Whom the words of a template name: with each merge, not now. */
const namesEach = (
  templates: readonly (string | undefined)[]
): Phrase | undefined => {
  const now = tells(...templates);
  return now === undefined
    ? undefined
    : {
        brief: now.brief.replace(/^TELLS/u, "EACH MERGE NAMES"),
        full: now.full.replace(/^Tells/u, "Each merge names"),
      };
};
/**
 * Whether a merge can go through that could not before, by what the call says of before and after. With a
 * passed pipeline needed anew, a skipped one that counts is no less than before. Where the call leaves
 * out whether one is needed, it may be.
 */
const loosens = {
  behind: ({
    merge_method,
    merge_method_now,
  }: {
    readonly merge_method?: string;
    readonly merge_method_now?: string;
  }) =>
    merge_method === "merge" &&
    merge_method_now !== undefined &&
    merge_method_now !== "merge",
  checks: ({
    allow_merge_on_skipped_pipeline: skipped,
    only_allow_merge_if_all_discussions_are_resolved: threads,
    only_allow_merge_if_pipeline_succeeds: pipeline,
  }: {
    readonly allow_merge_on_skipped_pipeline?: boolean;
    readonly only_allow_merge_if_all_discussions_are_resolved?: boolean;
    readonly only_allow_merge_if_pipeline_succeeds?: boolean;
  }) =>
    threads === false ||
    pipeline === false ||
    (pipeline === undefined && skipped === true),
};

type Which = "merge_commit_template" | "squash_commit_template";
/**
 * Whether merges with this method end in the commit this template writes: GitLab looks for `[skip ci]` in
 * the last commit of a merge alone. That is the merge commit, or with fast-forward the squash commit.
 * Where the call leaves the method out it may be either.
 */
const isLast = (template: Which, method: string | undefined) =>
  method === undefined ||
  (template === "squash_commit_template") === (method === "ff");
/** What the templates of a call make of pipelines after a merge, each by itself. */
const pipelinesOf = (
  call: Readonly<
    Partial<
      Record<
        Which | `${Which}_now` | "merge_method" | "merge_method_now",
        string
      >
    >
  >
) => {
  const each = (
    ["merge_commit_template", "squash_commit_template"] as const
  ).map((template) => ({
    skips: isLast(template, call.merge_method) && skipsCi(call[template]),
    skipped:
      isLast(template, call.merge_method_now) &&
      skipsCi(call[`${template}_now`]),
  }));
  return {
    skips: each.some(({ skips }) => skips),
    // With the method said, one template counts before and one after, and they need not be the same.
    startsAgain:
      call.merge_method === undefined
        ? each.some(({ skipped, skips }) => skipped && !skips)
        : each.some(({ skipped }) => skipped) &&
          !each.some(({ skips }) => skips),
  };
};

const PAIRS = [
  "merge_method",
  "squash_option",
  "merge_commit_template",
  "squash_commit_template",
] as const;

export const { contract: changeMerging, describe: describeChangeMerging } =
  asking({
    title: "Change how a project merges",
    description:
      "Changes how a project merges: its method, squashing, what a merge needs, whether branches go after it, and what its commits say. Give only what changes: a true or false is the opposite of what it is now, and each of the others needs its _now. gitlab::api::get of the project answers them all. What a group above the project asks for when merging stays in force beside it, and GitLab does not tell here. It is done only when the answer's changed is true.",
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
        const { skips, startsAgain } = pipelinesOf(call);
        const isLooser = loosens.checks(call) || loosens.behind(call);
        const says = after(
          instead(
            call.merge_method,
            call.merge_method_now,
            (one) => say(METHODS[one]),
            say
          ),
          instead(
            call.squash_option,
            call.squash_option_now,
            (one) => SQUASHES[one],
            say,
            "squash "
          ),
          either(
            needsPipeline,
            say({
              brief: "passed pipeline needed",
              full: "only with a passed pipeline",
            }),
            say({
              brief: "passed pipeline not needed",
              full: "without a passed pipeline too",
            })
          ),
          either(
            skipped,
            say({
              brief: "skipped counts as passed",
              full: "a skipped pipeline counts as passed",
            }),
            say({
              brief: "skipped no longer passes",
              full: "a skipped pipeline no longer counts as passed",
            })
          ),
          either(
            needsThreads,
            say({
              brief: "threads resolved",
              full: "only with all threads resolved",
            }),
            say({ brief: "threads may be open", full: "with open threads too" })
          ),
          either(
            call.remove_source_branch_after_merge,
            "new merge requests delete their branch",
            "new merge requests keep their branch"
          ),
          instead(
            call.merge_commit_template,
            call.merge_commit_template_now,
            (one) => wordsOf(one, most),
            say,
            "merge commits say "
          ),
          instead(
            call.squash_commit_template,
            call.squash_commit_template_now,
            (one) => wordsOf(one, most),
            say,
            "squash commits say "
          )
        );
        return `Change how ${say(GITLAB)}${call.project} merges${says.replace(/^,/u, ":")}${ending(
          say,
          skips && SKIPS_CI,
          startsAgain && CI_AGAIN,
          startsAgain && MAY_RUN,
          isLooser && LOOSENS_MERGES,
          loosens.behind(call) && MERGES_BEHIND,
          isLooser && SET_MERGES,
          needsPipeline === true && NO_PIPELINE_NO_MERGE,
          (call.merge_method === "ff" ||
            call.merge_method === "rebase_merge") &&
            NEEDS_REBASE,
          closes("Each merge", ...templates),
          namesEach(templates),
          ALL_MERGES
        )}`;
      }, call.account),
    output: Schema.Struct({
      before: MergeSettings.annotate({ description: "What it was." }),
      changed: Schema.Boolean.annotate({
        description:
          "Whether GitLab has all of it as asked for the project. A group's own rules come on top when merging, whatever this says.",
      }),
      look_at: optional(
        Schema.String,
        "What to know, in words, when GitLab did not say that it finished."
      ),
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
