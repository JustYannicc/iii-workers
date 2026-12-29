// How a project merges, changed once GitLab has it as the person read it.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import * as Predicate from "effect/Predicate";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { isSameAddress, nothingDone } from "./addresses.ts";
import { changeMerging, MergeSettings } from "./contracts.ts";
import { heldTo } from "./held.ts";
import { get, givenKeys, projectAt, write } from "./requests.ts";
import { note, service } from "./service.ts";
import { orLook } from "./unsure.ts";

type Settings = typeof MergeSettings.Type;
type Call = typeof changeMerging.input.Type;
/** What the call asks for. */
const wanted = (call: Call) =>
  given({
    allow_merge_on_skipped_pipeline: call.allow_merge_on_skipped_pipeline,
    merge_commit_template: call.merge_commit_template,
    merge_method: call.merge_method,
    only_allow_merge_if_all_discussions_are_resolved:
      call.only_allow_merge_if_all_discussions_are_resolved,
    only_allow_merge_if_pipeline_succeeds:
      call.only_allow_merge_if_pipeline_succeeds,
    remove_source_branch_after_merge: call.remove_source_branch_after_merge,
    squash_commit_template: call.squash_commit_template,
    squash_option: call.squash_option,
  });
const not = (is: boolean | undefined) => (is === undefined ? undefined : !is);
/** What the person read of what each of those is now: of a yes or no the opposite. */
const wasRead = (call: Call) =>
  given({
    allow_merge_on_skipped_pipeline: not(call.allow_merge_on_skipped_pipeline),
    merge_commit_template: call.merge_commit_template_now,
    merge_method: call.merge_method_now,
    only_allow_merge_if_all_discussions_are_resolved: not(
      call.only_allow_merge_if_all_discussions_are_resolved
    ),
    only_allow_merge_if_pipeline_succeeds: not(
      call.only_allow_merge_if_pipeline_succeeds
    ),
    remove_source_branch_after_merge: not(
      call.remove_source_branch_after_merge
    ),
    squash_commit_template: call.squash_commit_template_now,
    squash_option: call.squash_option_now,
  });
const KEYS = [
  "allow_merge_on_skipped_pipeline",
  "merge_commit_template",
  "merge_method",
  "only_allow_merge_if_all_discussions_are_resolved",
  "only_allow_merge_if_pipeline_succeeds",
  "remove_source_branch_after_merge",
  "squash_commit_template",
  "squash_option",
] as const;

type Value = Settings[(typeof KEYS)[number]];
/** One of them as it is compared: GitLab has null where there is no template, and where nobody set a no. */
const plain = (value: Value, like: Value) => {
  if (value !== null) {
    return value;
  }
  return Predicate.isBoolean(like) ? false : "";
};
/** The settings among `asked` that GitLab has otherwise. */
const otherwise = (has: Settings, asked: Settings) =>
  KEYS.filter(
    (key) =>
      asked[key] !== undefined && plain(has[key], asked[key]) !== asked[key]
  );

const NOT_SAID =
  "GitLab did not say that it finished: settings is what it has now.";

export const changeMergingLive = implement(changeMerging, (call) =>
  Effect.gen(function* change() {
    yield* requirePersonApproval(changeMerging);
    const { project } = call;
    const asked = wanted(call);
    yield* note({ fields: givenKeys(asked), project });
    // By its name from here on: the default account can be another one a moment later.
    const { account } = yield* service.find(call.account);
    const { id, path_with_namespace, ...before } = yield* get(
      account,
      projectAt(project),
      Schema.Struct({
        ...MergeSettings.fields,
        id: Schema.Int,
        path_with_namespace: Schema.String,
      })
    );
    if (otherwise(before, asked).length === 0) {
      return yield* nothingDone(
        `${path_with_namespace} has all of that already, and nothing was sent now.`
      );
    }
    yield* heldTo(
      "project",
      isSameAddress(path_with_namespace, project) &&
        otherwise(before, wasRead(call)).length === 0
    );
    const at = projectAt(String(id));
    const { has: settings, isAnswered } = yield* orLook(
      write(account, "PUT", at, MergeSettings, asked),
      get(account, at, MergeSettings),
      `how project ${id} merges`
    );
    const other = otherwise(settings, asked);
    return {
      before,
      changed: other.length === 0,
      settings,
      ...given({
        look_at: isAnswered ? undefined : NOT_SAID,
        why_not:
          other.length === 0
            ? undefined
            : `GitLab ${isAnswered ? "took the call, and has" : "has"} ${other.join(", ")} otherwise than asked for.`,
      }),
    };
  })
);
