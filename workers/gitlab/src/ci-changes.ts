// Pipelines and jobs started and stopped: once the person approved exactly this call, and the
// pipeline or job is the one they read about.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  cancelJob,
  cancelPipeline,
  Job,
  Pipeline,
  playJob,
  retryJob,
  retryPipeline,
  runPipeline,
} from "./contracts.ts";
import { isJob, isPipeline, jobAt, pipelineAt } from "./held.ts";
import { below, projectAt, variablesOf, write } from "./requests.ts";
import { note } from "./service.ts";

export const runPipelineLive = implement(
  runPipeline,
  ({ account, project, ref, variables }) =>
    Effect.gen(function* run() {
      yield* requirePersonApproval(runPipeline);
      yield* note({ project });
      const started = yield* write(
        account,
        "POST",
        below(projectAt(project), "/pipeline"),
        Pipeline,
        { ref, variables: variablesOf(variables) }
      );
      yield* note({ pipeline_id: started.id });
      return started;
    })
);

/** Checks the pipeline is the one the person read about, and tells GitLab what to do with it. */
const tellPipeline = Effect.fnUntraced(function* tellPipeline(
  verb: "cancel" | "retry",
  which: typeof retryPipeline.input.Type
) {
  const { account, pipeline_id, project } = which;
  yield* note({ pipeline_id, project });
  yield* isPipeline(which);
  return yield* write(
    account,
    "POST",
    below(pipelineAt(project, pipeline_id), "/{verb}", { verb }),
    Pipeline
  );
});

/** What it does after its approval, for the person's own click on a page too (items/change.ts). */
export const acts = {
  retry: (which: typeof retryPipeline.input.Type) =>
    tellPipeline("retry", which),
};

export const retryPipelineLive = implement(retryPipeline, (which) =>
  Effect.gen(function* retry() {
    yield* requirePersonApproval(retryPipeline);
    return yield* acts.retry(which);
  })
);

export const cancelPipelineLive = implement(cancelPipeline, (which) =>
  Effect.gen(function* cancel() {
    yield* requirePersonApproval(cancelPipeline);
    return yield* tellPipeline("cancel", which);
  })
);

/** The same for a job. */
const tellJob = Effect.fnUntraced(function* tellJob(
  verb: "cancel" | "play" | "retry",
  which: typeof retryJob.input.Type,
  body?: { readonly job_variables_attributes: ReturnType<typeof variablesOf> }
) {
  const { account, job_id, project } = which;
  yield* note({ job_id, project });
  yield* isJob(which);
  return yield* write(
    account,
    "POST",
    below(jobAt(project, job_id), "/{verb}", { verb }),
    Job,
    body
  );
});

export const retryJobLive = implement(retryJob, (which) =>
  Effect.gen(function* retry() {
    yield* requirePersonApproval(retryJob);
    const started = yield* tellJob("retry", which);
    yield* note({ new_job_id: started.id });
    return started;
  })
);

export const cancelJobLive = implement(cancelJob, (which) =>
  Effect.gen(function* cancel() {
    yield* requirePersonApproval(cancelJob);
    return yield* tellJob("cancel", which);
  })
);

export const playJobLive = implement(playJob, ({ variables, ...which }) =>
  Effect.gen(function* play() {
    yield* requirePersonApproval(playJob);
    return yield* tellJob("play", which, {
      job_variables_attributes: variablesOf(variables),
    });
  })
);
