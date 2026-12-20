/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Pipelines and their jobs: what ran, why it failed, its log, and running it again.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Refusal } from "./planned.ts";
import {
  account,
  Failure,
  ArtifactPath,
  Iid,
  maybe,
  NumericId,
  optional,
  paging,
  ProjectId,
  Ref,
  User,
  NextPage,
} from "./shapes.ts";

export const PipelineSummary = Schema.Struct({
  created_at: Schema.String,
  id: Schema.Int,
  iid: Schema.optionalKey(Schema.Int),
  project_id: Schema.Int,
  ref: Schema.String,
  sha: Schema.String,
  source: Schema.optionalKey(Schema.String).annotate({
    description:
      "What started it, such as push, merge_request_event, schedule or web.",
  }),
  status: Schema.String.annotate({
    description:
      "created, waiting_for_resource, preparing, pending, running, success, failed, canceled, skipped, manual or scheduled.",
  }),
  updated_at: Schema.String,
  web_url: Schema.String,
});

export const Pipeline = Schema.Struct({
  ...PipelineSummary.fields,
  duration: maybe(Schema.Finite).annotate({ description: "Seconds." }),
  finished_at: maybe(Schema.String),
  started_at: maybe(Schema.String),
  user: maybe(User),
});

export const Job = Schema.Struct({
  allow_failure: Schema.Boolean,
  artifacts: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        file_type: Schema.String,
        filename: Schema.String,
        size: Schema.Int,
      })
    )
  ),
  created_at: Schema.String,
  duration: maybe(Schema.Finite).annotate({ description: "Seconds." }),
  failure_reason: Schema.optionalKey(Schema.String),
  finished_at: maybe(Schema.String),
  id: Schema.Int,
  name: Schema.String,
  ref: Schema.String,
  stage: Schema.String,
  started_at: maybe(Schema.String),
  status: Schema.String,
  web_url: Schema.String,
});

const pipeline = {
  account,
  pipeline_id: NumericId.annotate({ description: "The pipeline's id." }),
  project: ProjectId,
};
const job = {
  account,
  job_id: NumericId.annotate({ description: "The job's id." }),
  project: ProjectId,
};

export const listPipelines = defineFunction({
  description:
    "Lists a GitLab project's pipelines, or one merge request's, newest first.",
  error: Failure,
  id: "gitlab::pipeline::list",
  input: Schema.Struct({
    account,
    mr: optional(Iid, "Only this merge request's pipelines, by its number."),
    project: ProjectId,
    ref: optional(Ref, "Only pipelines of this branch or tag."),
    sha: optional(Ref, "Only pipelines of this commit."),
    status: optional(
      Schema.NonEmptyString,
      "Only pipelines in this status, such as failed."
    ),
    ...paging,
  }).check(
    Schema.makeFilter(({ mr, ref, sha, status }) =>
      mr === undefined ||
      [ref, sha, status].every((value) => value === undefined)
        ? true
        : "ref, sha and status filter a project's pipelines, not a merge request's"
    )
  ),
  output: Schema.Struct({
    pipelines: Schema.Array(PipelineSummary),
    next_page: Schema.optionalKey(NextPage),
  }),
  readOnly: true,
});

export const viewPipeline = defineFunction({
  description:
    "Reads one GitLab pipeline with its jobs, so a failed job and its id for gitlab::job::log are one call away.",
  error: Failure,
  id: "gitlab::pipeline::view",
  input: Schema.Struct(pipeline),
  output: Schema.Struct({
    jobs: Schema.Array(Job),
    more_jobs: Schema.Boolean.annotate({
      description:
        "Whether GitLab named another page after ten requests for jobs.",
    }),
    pipeline: Pipeline,
  }),
  readOnly: true,
});

export const runPipeline = defineFunction({
  description: "Starts a new GitLab pipeline on a branch or tag.",
  error: Failure,
  id: "gitlab::pipeline::run",
  input: Schema.Struct({
    account,
    project: ProjectId,
    ref: Ref.annotate({ description: "The branch or tag to run it on." }),
    variables: optional(
      Schema.Record(
        Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]+$/u)),
        Schema.String
      ),
      "CI/CD variables for this run, by name."
    ),
  }),
  output: Pipeline,
});

export const retryPipeline = defineFunction({
  description: "Runs a GitLab pipeline's failed and canceled jobs again.",
  error: Failure,
  id: "gitlab::pipeline::retry",
  input: Schema.Struct(pipeline),
  output: Pipeline,
});

export const cancelPipeline = defineFunction({
  description: "Cancels a GitLab pipeline's jobs that have not finished.",
  error: Failure,
  id: "gitlab::pipeline::cancel",
  input: Schema.Struct(pipeline),
  output: Pipeline,
});

export const viewJob = defineFunction({
  description:
    "Reads one GitLab job: its status, why it failed and its artifacts.",
  error: Failure,
  id: "gitlab::job::view",
  input: Schema.Struct(job),
  output: Job,
  readOnly: true,
});

export const jobLog = defineFunction({
  description:
    "Reads the end of a GitLab job's log, as plain text without colours. Use lines for more or less of it.",
  error: Refusal,
  id: "gitlab::job::log",
  input: Schema.Struct({
    ...job,
    lines: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 100_000, minimum: 1 })),
      "How many of the last lines; the logLines setting unless given."
    ),
  }),
  output: Schema.Struct({
    log: Schema.String,
    total_lines: Schema.Int,
    truncated: Schema.Boolean.annotate({
      description: "Whether earlier lines were left out.",
    }),
  }),
  readOnly: true,
});

export const retryJob = defineFunction({
  description: "Runs one GitLab job again, as a new job.",
  error: Failure,
  id: "gitlab::job::retry",
  input: Schema.Struct(job),
  output: Job,
});

export const cancelJob = defineFunction({
  description: "Cancels one running or pending GitLab job.",
  error: Failure,
  id: "gitlab::job::cancel",
  input: Schema.Struct(job),
  output: Job,
});

export const playJob = defineFunction({
  description:
    "Starts a GitLab job that waits for a person, such as a manual deploy.",
  error: Failure,
  id: "gitlab::job::play",
  input: Schema.Struct({
    ...job,
    variables: optional(
      Schema.Record(
        Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]+$/u)),
        Schema.String
      ),
      "CI/CD variables for this run, by name."
    ),
  }),
  output: Job,
});

export const jobArtifact = defineFunction({
  description:
    "Reads one file from a GitLab job's artifacts. Text comes back as text; anything else as base64.",
  error: Refusal,
  id: "gitlab::job::artifact",
  input: Schema.Struct({
    ...job,
    path: ArtifactPath,
  }),
  output: Schema.Struct({
    content: Schema.String,
    content_type: Schema.NullOr(Schema.String),
    encoding: Schema.Literals(["text", "base64"]),
  }),
  readOnly: true,
});
