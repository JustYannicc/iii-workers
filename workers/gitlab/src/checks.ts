// What a merge request's checks say now. GitLab keeps one pipeline as the newest of a merge request,
// also after a push that starts none, so it counts only when it ran for the head there is.
import { Effect, Option, Schema } from "effect";

import { maybe } from "./contracts.ts";
import { below, everyPage, get, projectAt } from "./requests.ts";

/** The parts of a merge request's newest pipeline that say what its checks do. */
export const HeadPipeline = Schema.Struct({
  id: Schema.Int,
  ref: Schema.String,
  sha: Schema.String,
  status: Schema.String,
});

/** https://docs.gitlab.com/api/pipelines/: what has not finished, whether or not it has begun. */
const UNFINISHED = new Set([
  "created",
  "pending",
  "preparing",
  "running",
  "scheduled",
  "waiting_for_callback",
  "waiting_for_resource",
]);
/** A pipeline of the result: it runs on a commit GitLab makes, which has the head as a parent. */
export const OF_RESULT = /^refs\/merge-requests\/\d+\/(?:merge|train)$/u;

interface Asked {
  readonly account?: string | undefined;
  readonly head_pipeline?: typeof HeadPipeline.Type | null | undefined;
  readonly iid: number;
  readonly project: string;
  /** The number of the project it goes into, and of the one its branch is in. */
  readonly project_id: number;
  readonly sha?: string | null | undefined;
  readonly source_branch: string;
  readonly source_project_id?: number | null | undefined;
}

const commitAt = (project: string, sha: string) =>
  below(projectAt(project), "/repository/commits/{sha}", { sha });

const Status = Schema.Struct({
  allow_failure: maybe(Schema.Boolean),
  pipeline_id: maybe(Schema.Int),
  status: Schema.String,
});
/**
 * How many checks of the pipeline failed that may not, those of other services too. GitLab before 17.9
 * does not say which pipeline one is of: then only that some did.
 * https://docs.gitlab.com/api/commits/#list-commit-statuses
 */
const howManyFailed = (
  { account, project }: Asked,
  { id, sha }: typeof HeadPipeline.Type
) =>
  everyPage(account, below(commitAt(project, sha), "/statuses"), Status, {
    pipeline_id: id,
  }).pipe(
    // Only says how many: never a reason to fail what was asked for.
    Effect.option,
    Effect.map((found) => {
      const { items, more } = Option.getOrElse(found, () => ({
        items: [],
        more: true,
      }));
      const failed = items.filter(
        ({ allow_failure, status }) =>
          status === "failed" && allow_failure !== true
      ).length;
      return more ||
        failed === 0 ||
        items.some(({ pipeline_id }) => pipeline_id !== id)
        ? "failed"
        : `${failed} failed`;
    })
  );

const isOfHead = (
  { account, project, sha }: Asked,
  pipeline: typeof HeadPipeline.Type
) =>
  get(
    account,
    commitAt(project, pipeline.sha),
    Schema.Struct({ parent_ids: Schema.Array(Schema.String) })
  ).pipe(
    Effect.map(({ parent_ids }) => parent_ids.some((one) => one === sha)),
    Effect.option,
    Effect.map(Option.getOrElse(() => false))
  );

/**
 * The newest pipeline that ran for the merge request's head: its own, as GitLab puts that first, or else
 * its branch's. Null for none, undefined when GitLab does not say. One of another branch on the same
 * commit may have run less, so only others are no answer; nor is no pipeline here one of a fork, which
 * runs its own.
 */
const newestOf = (asked: Asked, sha: string) => {
  const { account, iid, project, source_branch } = asked;
  const isHere = asked.source_project_id === asked.project_id;
  return get(
    account,
    below(projectAt(project), "/pipelines"),
    Schema.Array(HeadPipeline),
    { per_page: 100, sha }
  ).pipe(
    Effect.map(
      (ran) =>
        ran.find(({ ref }) => ref.startsWith(`refs/merge-requests/${iid}/`)) ??
        ran.find(({ ref }) => isHere && ref === source_branch) ??
        (isHere && ran.length === 0 ? null : undefined)
    ),
    Effect.option,
    Effect.map(Option.getOrUndefined)
  );
};

/**
 * What the checks of the merge request's head say. After a push GitLab names the pipeline before it, or
 * none, until the new one is known to the merge request: then the commit's own is asked for.
 */
export const checksOf = Effect.fnUntraced(function* checksOf(asked: Asked) {
  const { head_pipeline, sha } = asked;
  if (head_pipeline === undefined || sha === undefined || sha === null) {
    return "unclear";
  }
  const isResult =
    head_pipeline !== null &&
    head_pipeline.sha !== sha &&
    OF_RESULT.test(head_pipeline.ref);
  if (isResult && !(yield* isOfHead(asked, head_pipeline))) {
    return "unclear";
  }
  const pipeline =
    isResult || head_pipeline?.sha === sha
      ? head_pipeline
      : yield* newestOf(asked, sha);
  if (pipeline === null || pipeline === undefined) {
    return pipeline === null ? "none" : "unclear";
  }
  const { status } = pipeline;
  if (status === "success") {
    return "passed";
  }
  if (status === "failed") {
    return yield* howManyFailed(asked, pipeline);
  }
  return UNFINISHED.has(status) ? "running" : "unclear";
});
