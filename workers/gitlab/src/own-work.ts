// What stopping a set merge and rebasing need to run without asking, beside the project being the
// person's own: asked before each is done (mr-work.ts), and before a page offers it (items/free.ts).
import { Effect, Schema } from "effect";

import { maybe } from "./contracts.ts";
import { branchAt, pushStartsNothing } from "./no-pipeline.ts";
import { AT_ONCE, besideDefault, comesFromHere } from "./own.ts";
import type { Condition } from "./own.ts";
import { get, mrAt, projectAt } from "./requests.ts";

const Trains = Schema.Struct({ merge_trains_enabled: maybe(Schema.Boolean) });
/**
 * One that leaves a merge train has those behind it start new pipelines. GitLab says whether a project
 * has them only on the plans that offer them.
 * https://docs.gitlab.com/ci/pipelines/merge_trains/
 */
const noTrain: Condition = ({ account, id }) =>
  get(account, projectAt(id), Trains).pipe(
    Effect.map(({ merge_trains_enabled }) =>
      merge_trains_enabled === true
        ? "it may leave a merge train, whose other merge requests then start new pipelines"
        : undefined
    )
  );

export const STOPS_ALONE: readonly Condition[] = [noTrain];

const Branches = Schema.Struct({
  source_branch: Schema.String,
  target_branch: Schema.String,
});
/** Its push to its own branch, with what the target has in it, starts nothing, and that is not the default one. */
const pushesQuietly =
  (iid: number): Condition =>
  (own) =>
    get(own.account, mrAt(own.id, iid), Branches).pipe(
      Effect.flatMap(({ source_branch, target_branch }) =>
        Effect.all(
          [
            besideDefault(
              source_branch,
              "it may rewrite the default branch, or GitLab does not say which that is"
            ),
            ...pushStartsNothing(
              source_branch,
              branchAt(source_branch),
              branchAt(target_branch)
            ),
          ].map((condition) => condition(own)),
          { concurrency: AT_ONCE }
        )
      ),
      Effect.map((whys) => whys.find((why) => why !== undefined))
    );

/** In the order it is judged. */
export const rebasesAlone = (iid: number): readonly Condition[] => [
  comesFromHere(iid),
  pushesQuietly(iid),
];
