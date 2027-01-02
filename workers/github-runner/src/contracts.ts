// What the worker offers: what it is doing for each repository, and an event for each job that ended.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

export const RepositoryState = Schema.Literals([
  "starting",
  "waiting",
  "running",
  "paused",
  "held",
  "failing",
]);

const LastJob = Schema.Struct({
  finished_at: Schema.String.annotate({ description: "When, in ISO 8601" }),
  job: Schema.String.annotate({
    description: "The job's name in its workflow",
  }),
  result: Schema.String.annotate({
    description: "GitHub's word for how it ended, such as succeeded or failed",
  }),
  run_id: Schema.Int.annotate({ description: "GitHub's number of the run" }),
});

export const RepositoryStatus = Schema.Struct({
  last_job: Schema.NullOr(LastJob),
  repository: Schema.String.annotate({ description: "owner/name" }),
  state: RepositoryState,
  why: Schema.NullOr(Schema.String).annotate({
    description:
      "While failing or held: what is wrong, and who can put it right",
  }),
});

export const status = defineFunction({
  title: "Check the machine's GitHub jobs",
  description:
    "Which repositories' GitHub Actions jobs run on this machine, what each is doing now, how its last job ended, and the label a workflow names in runs-on.",
  id: "github-runner::status",
  input: Schema.Struct({}),
  output: Schema.Struct({
    label: Schema.String.annotate({
      description: "What a job says in runs-on to run here",
    }),
    problem: Schema.NullOr(Schema.String).annotate({
      description:
        "What is missing before anything can run here: a variable of the worker's environment",
    }),
    repositories: Schema.Array(RepositoryStatus),
  }),
  readOnly: true,
});

/** `github-runner::on-job-finished`: GitHub says that a job this machine ran is over. */
export const JobFinished = Schema.Struct({
  event_id: Schema.String.annotate({
    description: "The same for the same job, however often it is told",
  }),
  repository: Schema.String.annotate({
    description: "The repository's name, without its owner",
  }),
  result: Schema.String.annotate({
    description: "GitHub's word for how it ended, such as succeeded or failed",
  }),
  run_id: Schema.Int.annotate({ description: "GitHub's number of the run" }),
});

export const jobFinished = defineFunction({
  description:
    "Called by github-runner when a job that ran on this machine is over. Observe it, filtering on input.repository or input.result; only github-runner calls it.",
  id: "github-runner::on-job-finished",
  input: JobFinished,
  output: JobFinished,
  private: true,
});

/** `github-runner::on-status-changed`: a repository is doing something else now. */
export const StatusChanged = Schema.Struct({
  repository: Schema.String.annotate({
    description: "The repository's name, without its owner",
  }),
  state: RepositoryState,
});

export const statusChanged = defineFunction({
  description:
    "Called by github-runner when a repository's state or last job in github-runner::status has changed. Observe it, filtering on input.repository or input.state; only github-runner calls it.",
  id: "github-runner::on-status-changed",
  input: StatusChanged,
  output: StatusChanged,
  private: true,
});
