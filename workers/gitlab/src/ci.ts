// Pipelines and jobs. A job's log comes as plain text and is cleaned and cut to its end here.
import { Effect } from "effect";
import { implement } from "iii-effect";

import {
  cancelJob,
  cancelPipeline,
  Job,
  jobArtifact,
  jobLog,
  listPipelines,
  Pipeline,
  PipelineSummary,
  playJob,
  retryJob,
  retryPipeline,
  runPipeline,
  viewJob,
  viewPipeline,
} from "./contracts.ts";
import {
  below,
  everyPage,
  get,
  getPage,
  logLines,
  pageOf,
  projectAt,
  textOrBase64,
  tooLarge,
  variablesOf,
  write,
} from "./requests.ts";
import { note, service } from "./service.ts";
import { settings } from "./settings.ts";

const pipelineAt = (project: string, id: number) =>
  below(projectAt(project), "/pipelines/{id}", { id });
const jobAt = (project: string, id: number) =>
  below(projectAt(project), "/jobs/{id}", { id });

export const listPipelinesLive = implement(
  listPipelines,
  ({ account, mr, project, ref, sha, status, ...paging }) =>
    Effect.gen(function* list() {
      yield* note({ mr, project, ref, status });
      const page = yield* pageOf(paging);
      const found = yield* mr === undefined
        ? getPage(
            account,
            below(projectAt(project), "/pipelines"),
            PipelineSummary,
            {
              ref,
              sha,
              status,
              ...page,
            }
          )
        : getPage(
            account,
            below(projectAt(project), "/merge_requests/{mr}/pipelines", { mr }),
            PipelineSummary,
            page
          );
      return { next_page: found.next_page, pipelines: found.items };
    })
);

export const viewPipelineLive = implement(
  viewPipeline,
  ({ account, pipeline_id, project }) =>
    Effect.gen(function* view() {
      yield* note({ pipeline_id, project });
      const at = pipelineAt(project, pipeline_id);
      const [pipeline, jobs] = yield* Effect.all(
        [
          get(account, at, Pipeline),
          everyPage(account, below(at, "/jobs"), Job),
        ],
        { concurrency: 2 }
      );
      yield* note({ jobs: jobs.items.length, status: pipeline.status });
      return { jobs: jobs.items, more_jobs: jobs.more, pipeline };
    })
);

export const runPipelineLive = implement(
  runPipeline,
  ({ account, project, ref, variables }) =>
    note({ project, ref }).pipe(
      Effect.andThen(
        write(
          account,
          "POST",
          below(projectAt(project), "/pipeline"),
          Pipeline,
          {
            ref,
            variables: variablesOf(variables),
          }
        )
      ),
      Effect.tap(({ id }) => note({ pipeline_id: id }))
    )
);

export const retryPipelineLive = implement(
  retryPipeline,
  ({ account, pipeline_id, project }) =>
    note({ pipeline_id, project }).pipe(
      Effect.andThen(
        write(
          account,
          "POST",
          below(pipelineAt(project, pipeline_id), "/retry"),
          Pipeline
        )
      )
    )
);

export const cancelPipelineLive = implement(
  cancelPipeline,
  ({ account, pipeline_id, project }) =>
    note({ pipeline_id, project }).pipe(
      Effect.andThen(
        write(
          account,
          "POST",
          below(pipelineAt(project, pipeline_id), "/cancel"),
          Pipeline
        )
      )
    )
);

export const viewJobLive = implement(viewJob, ({ account, job_id, project }) =>
  note({ job_id, project }).pipe(
    Effect.andThen(get(account, jobAt(project, job_id), Job))
  )
);

export const jobLogLive = implement(
  jobLog,
  ({ account, job_id, lines, project }) =>
    Effect.gen(function* log() {
      yield* note({ job_id, project });
      const most = lines ?? (yield* settings.get).logLines;
      const raw = yield* service
        .send({
          account,
          accept: "text/plain",
          method: "GET",
          ...below(jobAt(project, job_id), "/trace"),
        })
        .pipe(tooLarge("Reading a job log this large"));
      // A log is text; one that happens to read as JSON came back parsed, and an empty one as null.
      let text = "";
      if (typeof raw === "string") {
        text = raw;
      } else if (raw !== null) {
        text = JSON.stringify(raw);
      }
      const all = logLines(text);
      const kept = all.slice(-most);
      yield* note({ lines: kept.length, total_lines: all.length });
      return {
        log: kept.join("\n"),
        total_lines: all.length,
        truncated: kept.length < all.length,
      };
    })
);

export const retryJobLive = implement(
  retryJob,
  ({ account, job_id, project }) =>
    note({ job_id, project }).pipe(
      Effect.andThen(
        write(account, "POST", below(jobAt(project, job_id), "/retry"), Job)
      ),
      Effect.tap(({ id }) => note({ new_job_id: id }))
    )
);

export const cancelJobLive = implement(
  cancelJob,
  ({ account, job_id, project }) =>
    note({ job_id, project }).pipe(
      Effect.andThen(
        write(account, "POST", below(jobAt(project, job_id), "/cancel"), Job)
      )
    )
);

export const playJobLive = implement(
  playJob,
  ({ account, job_id, project, variables }) =>
    note({ job_id, project }).pipe(
      Effect.andThen(
        write(account, "POST", below(jobAt(project, job_id), "/play"), Job, {
          job_variables_attributes: variablesOf(variables),
        })
      )
    )
);

export const jobArtifactLive = implement(
  jobArtifact,
  ({ account, job_id, path, project }) =>
    note({ job_id, path, project }).pipe(
      Effect.andThen(
        service.download({
          account,
          method: "GET",
          ...below(jobAt(project, job_id), "/artifacts/{path*}", { path }),
        })
      ),
      tooLarge("Reading an artifact this large"),
      Effect.map(({ base64, content_type }) => ({
        ...textOrBase64(base64),
        content_type,
      }))
    )
);
