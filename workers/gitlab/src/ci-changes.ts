// Pipelines and jobs started and stopped. A start asks the person first. A retry and a cancel are two
// functions each: one looks first and runs only in the person's own project (own.ts), the other
// asks. Either way the pipeline or job has to be the one the call names.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  cancelJob,
  cancelJobAny,
  cancelPipeline,
  cancelPipelineAny,
  Job,
  Pipeline,
  playJob,
  retryJob,
  retryJobAny,
  retryPipeline,
  retryPipelineAny,
  runPipeline,
} from "./contracts.ts";
import { isJob, isPipeline, jobAt, pipelineAt } from "./held.ts";
import {
  jobCancels,
  jobRetries,
  pipelineCancels,
  pipelineRetries,
} from "./own-jobs.ts";
import { inOwn, instanceChecked, nothingMerges, noVariables } from "./own.ts";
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

export const retryPipelineLive = implement(retryPipeline, (input) =>
  inOwn(
    retryPipelineAny,
    input,
    instanceChecked,
    noVariables,
    pipelineRetries(input.pipeline_id)
  ).pipe(Effect.flatMap((own) => tellPipeline("retry", own)))
);
export const retryPipelineAnyLive = implement(retryPipelineAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(retryPipelineAny);
    return yield* tellPipeline("retry", input);
  })
);

export const cancelPipelineLive = implement(cancelPipeline, (input) =>
  inOwn(
    cancelPipelineAny,
    input,
    instanceChecked,
    nothingMerges,
    pipelineCancels(input.pipeline_id)
  ).pipe(Effect.flatMap((own) => tellPipeline("cancel", own)))
);
export const cancelPipelineAnyLive = implement(cancelPipelineAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(cancelPipelineAny);
    return yield* tellPipeline("cancel", input);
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

const retrying = (which: typeof retryJob.input.Type) =>
  tellJob("retry", which).pipe(
    Effect.tap(({ id }) => note({ new_job_id: id }))
  );

export const retryJobLive = implement(retryJob, (input) =>
  inOwn(
    retryJobAny,
    input,
    instanceChecked,
    noVariables,
    jobRetries(input.job_id)
  ).pipe(Effect.flatMap(retrying))
);
export const retryJobAnyLive = implement(retryJobAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(retryJobAny);
    return yield* retrying(input);
  })
);

export const cancelJobLive = implement(cancelJob, (input) =>
  inOwn(
    cancelJobAny,
    input,
    instanceChecked,
    nothingMerges,
    jobCancels(input.job_id)
  ).pipe(Effect.flatMap((own) => tellJob("cancel", own)))
);
export const cancelJobAnyLive = implement(cancelJobAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(cancelJobAny);
    return yield* tellJob("cancel", input);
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
