// The watch of one pipeline: how it is read, and what about it is news.
import { Effect, Schema } from "effect";
import { watching } from "iii-effect-adapters/watch";
import type { Seen } from "iii-effect-adapters/watch";

import { pipelineWatch } from "./contracts/watch.ts";
import type { PipelineState, WatchedPipeline } from "./contracts/watch.ts";
import { below, get, projectAt } from "./requests.ts";
import { every, projectOf, quota, seenOr, withAccount } from "./watched.ts";

// The statuses a pipeline ends with; canceling is still on its way there.
const OVER = new Set(["canceled", "failed", "gone", "skipped", "success"]);
const WAITS_FOR_PERSON = "manual";

/** A pipeline as far as a watch needs it: no branch, commit or person. */
const WatchPipeline = Schema.Struct({
  project_id: Schema.Int,
  status: Schema.String,
  updated_at: Schema.String,
});

export const lookAtPipeline = (
  { account, pipeline_id, project }: WatchedPipeline,
  before: Seen<PipelineState> | undefined
) =>
  get(
    account,
    below(projectAt(projectOf(project, before)), "/pipelines/{id}", {
      id: pipeline_id,
    }),
    WatchPipeline
  ).pipe(
    seenOr(
      before,
      (was): PipelineState => ({
        ...was,
        status: "gone",
        waiting_since: null,
      }),
      ({ project_id, status, updated_at }: typeof WatchPipeline.Type) =>
        Effect.succeed({
          snapshot: {
            account: account ?? "",
            pipeline_id,
            project_id,
            status,
            waiting_since: status === WAITS_FOR_PERSON ? updated_at : null,
          },
          version: updated_at,
        })
    )
  );

/** That it waits for a person, each time it does: a pipeline can have several manual steps. */
export const pipelineNews = (told: PipelineState, now: PipelineState) =>
  now.waiting_since === null || now.waiting_since === told.waiting_since
    ? []
    : ["waits_for_person"];

export const pipelineWatching = watching({
  contract: pipelineWatch,
  done: ({ status }) => (OVER.has(status) ? status : undefined),
  every,
  look: lookAtPipeline,
  news: pipelineNews,
  quota,
  withAccount,
});
