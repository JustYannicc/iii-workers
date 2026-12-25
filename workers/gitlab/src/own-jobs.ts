// What a retry or a cancel sets going in the person's own project. A retry repeats a job, or every
// job that failed or was cancelled, and GitLab then goes on with the jobs that were waiting for
// them. It goes on after a cancel too: with the next jobs when the cancelled one may fail, with
// whoever waited for what it held, and with the pipeline that started this one. So every job that may
// run or stop has to be a plain one, or the function that asks does it.
import { Effect, Schema } from "effect";

import { maybe } from "./contracts.ts";
import { jobAt, pipelineAt } from "./held.ts";
import { mrThere, noneMerges, orUnknown, WithId } from "./own.ts";
import type { Condition, Own } from "./own.ts";
import { below, fixedAt, get, projectAt } from "./requests.ts";
import { service } from "./service.ts";

const NOT_OF_MR =
  "no merge request of this project started the pipeline, so it may deploy or publish";
const NOT_PLAIN =
  "a job it runs, stops or lets go on may deploy or publish (an environment, Pages, a release, a resource group), start another pipeline, or have been started by hand or after a delay, or GitLab does not say which jobs those are";
const STARTED_BY_ANOTHER =
  "another pipeline started this one and may go on when it stops";

/**
 * Asked of GraphQL, since REST says neither whether a job has an environment
 * nor whether it is started by hand or after a delay. The text is fixed, and it selects nothing
 * secret. A list longer than a page counts as unknown.
 */
const JOBS = `query ($project: ID!, $pipeline: CiPipelineID!) {
  projects(ids: [$project]) {
    nodes {
      pipeline(id: $pipeline) {
        jobs(retried: false, first: 100) {
          pageInfo { hasNextPage }
          nodes { id name status kind expandedEnvironmentName }
        }
        byHand: jobs(retried: false, whenExecuted: ["manual"], first: 100) {
          nodes { id }
        }
        delayed: jobs(retried: false, whenExecuted: ["delayed"], first: 100) {
          nodes { id }
        }
      }
    }
  }
}`;

const JobThere = Schema.Struct({
  expandedEnvironmentName: Schema.NullOr(Schema.String),
  id: Schema.String,
  kind: Schema.String,
  name: Schema.String,
  status: Schema.String,
});
const Ids = Schema.Struct({
  nodes: Schema.Array(Schema.Struct({ id: Schema.String })),
});
const Jobs = Schema.Struct({
  data: Schema.Struct({
    projects: Schema.Struct({
      nodes: Schema.Tuple([
        Schema.Struct({
          pipeline: Schema.Struct({
            byHand: Ids,
            delayed: Ids,
            jobs: Schema.Struct({
              nodes: Schema.Array(JobThere),
              pageInfo: Schema.Struct({ hasNextPage: Schema.Literal(false) }),
            }),
          }),
        }),
      ]),
    }),
  }),
  errors: Schema.optionalKey(Schema.Undefined),
});

const jobsOf = ({ account, id }: Own, pipeline: number) =>
  service
    .send({
      account,
      body: {
        query: JOBS,
        variables: {
          pipeline: `gid://gitlab/Ci::Pipeline/${pipeline}`,
          project: `gid://gitlab/Project/${id}`,
        },
      },
      method: "POST",
      ...fixedAt("/api/graphql"),
    })
    .pipe(service.as(Jobs), orUnknown);

/** The keywords that make a job more than a plain one, whatever its environment. */
const NO_PLAIN_KEYWORD = /^ {2}(?:pages|release|resource_group):/mu;

/**
 * The jobs of a merged configuration that publish nothing and hold nothing others wait for. GitLab
 * writes it out in one form (Ruby's to_yaml): a job's name at the start of a line, its keywords two
 * blanks in. What is written otherwise is not found, and so not plain.
 */
const publishingNothing = (merged: string) =>
  new Set(
    merged.split(/^(?=\S)/mu).flatMap((job) => {
      const name = /^(?<quote>["']?)(?<name>[^"'\n]+)\k<quote>:\n/u.exec(job)
        ?.groups?.name;
      return name === undefined ||
        name === "pages" ||
        NO_PLAIN_KEYWORD.test(job)
        ? []
        : [name];
    })
  );

/**
 * The names of the plain jobs in the CI/CD configuration at a commit: without an environment, and
 * publishing nothing. A job's own record of an environment goes when that is deleted, and is never
 * made when GitLab could not make the environment.
 * https://docs.gitlab.com/api/lint/#validate-existing-cicd-configuration
 */
const plainAt = ({ account, id }: Own, sha: string) =>
  get(
    account,
    below(projectAt(id), "/ci/lint"),
    Schema.Struct({
      jobs: Schema.Array(
        Schema.Struct({
          environment: Schema.NullOr(Schema.Unknown),
          name: Schema.String,
        })
      ),
      merged_yaml: Schema.String,
      valid: Schema.Literal(true),
    }),
    { content_ref: sha, include_jobs: true }
  ).pipe(
    Effect.map(({ jobs, merged_yaml }) => {
      const quiet = publishingNothing(merged_yaml);
      return new Set(
        jobs.flatMap(({ environment, name }) =>
          environment === null && quiet.has(name) ? [name] : []
        )
      );
    }),
    orUnknown
  );

interface Seen extends Schema.Schema.Type<typeof JobThere> {
  readonly byHand: boolean;
}
/** Whether a job is none that a call runs, stops or lets go on. */
type Untouched = (job: Seen) => boolean;

const FINISHED = new Set(["SUCCESS", "FAILED", "CANCELED"]);
/** Where a job has not begun. One started by hand waits there for a person, whatever ran before it. */
const WAITING = new Set(["CREATED", "MANUAL", "SCHEDULED", "SKIPPED"]);
const waitsForPerson = ({ byHand, status }: Seen) =>
  byHand && WAITING.has(status);
const isJob =
  (job: number) =>
  ({ id }: Seen) =>
    id.endsWith(`/${job}`);

/** A retry of a pipeline leaves the jobs that passed, and those that wait for a person. */
const besidePipelineRetry: Untouched = (job) =>
  job.status === "SUCCESS" || waitsForPerson(job);
/** A retry or a cancel of one job leaves every other that is finished or waits for a person. */
const besideJob =
  (number: number): Untouched =>
  (job) =>
    !isJob(number)(job) && (FINISHED.has(job.status) || waitsForPerson(job));
/** A cancel of a pipeline leaves the same; one that has not begun may do so before the cancel arrives. */
const besidePipelineCancel: Untouched = (job) =>
  job.kind === "BUILD" && (FINISHED.has(job.status) || waitsForPerson(job));

/** Every job of the pipeline is plain, but for those the call leaves alone. */
const onlyPlain = Effect.fnUntraced(function* onlyPlain(
  own: Own,
  pipeline: { readonly id: number; readonly sha: string | null | undefined },
  untouched: Untouched,
  job?: number
) {
  const { id, sha } = pipeline;
  if (sha === undefined || sha === null) {
    return NOT_PLAIN;
  }
  const [answer, plain] = yield* Effect.all(
    [jobsOf(own, id), plainAt(own, sha)],
    { concurrency: 2 }
  );
  if (answer === undefined || plain === undefined) {
    return NOT_PLAIN;
  }
  const there = answer.data.projects.nodes[0].pipeline;
  const byHand = new Set(there.byHand.nodes.map((one) => one.id));
  const delayed = new Set(there.delayed.nodes.map((one) => one.id));
  const jobs = there.jobs.nodes.map((one) => ({
    ...one,
    byHand: byHand.has(one.id),
  }));
  return (job === undefined || jobs.some(isJob(job))) &&
    jobs.every(
      (one) =>
        untouched(one) ||
        (one.kind === "BUILD" &&
          one.expandedEnvironmentName === null &&
          plain.has(one.name) &&
          !one.byHand &&
          !delayed.has(one.id))
    )
    ? undefined
    : NOT_PLAIN;
});

const pipelineThere = (own: Own, id: number) =>
  get(
    own.account,
    pipelineAt(own.id, id),
    Schema.Struct({
      ref: maybe(Schema.String),
      sha: maybe(Schema.String),
      source: maybe(Schema.String),
    })
  );

/**
 * A merge request started the pipeline, from this project and into it, by the ref GitLab gives such
 * a pipeline: any other may be the one that deploys or publishes. It does not merge by itself, and
 * what runs again, and after it, is plain.
 */
const retries = Effect.fnUntraced(function* retries(
  own: Own,
  id: number,
  untouched: Untouched,
  job?: number
) {
  const { ref, sha, source } = yield* pipelineThere(own, id);
  const iid = /^refs\/merge-requests\/(?<iid>\d+)\//u.exec(ref ?? "")?.groups
    ?.iid;
  if (source !== "merge_request_event" || iid === undefined) {
    return NOT_OF_MR;
  }
  const mr = yield* mrThere(own, Number(iid));
  if (String(mr.source_project_id) !== own.id) {
    return NOT_OF_MR;
  }
  return (
    noneMerges([mr]) ?? (yield* onlyPlain(own, { id, sha }, untouched, job))
  );
});

/** What stops, and what goes on after it, is plain, and no other pipeline waits for this one. */
const cancels = Effect.fnUntraced(function* cancels(
  own: Own,
  id: number,
  untouched: Untouched,
  job?: number
) {
  const { sha, source } = yield* pipelineThere(own, id);
  return source === undefined ||
    source === null ||
    source === "parent_pipeline" ||
    source === "pipeline"
    ? STARTED_BY_ANOTHER
    : yield* onlyPlain(own, { id, sha }, untouched, job);
});

/** The same for one job, whose pipeline is read by its id: a job says too little of it. */
const ofJob =
  (look: (...asked: Parameters<typeof cancels>) => ReturnType<Condition>) =>
  (job: number): Condition =>
  (own) =>
    get(
      own.account,
      jobAt(own.id, job),
      Schema.Struct({ pipeline: maybe(WithId) })
    ).pipe(
      Effect.flatMap(({ pipeline }) =>
        pipeline === null || pipeline === undefined
          ? Effect.succeed(NOT_PLAIN)
          : look(own, pipeline.id, besideJob(job), job)
      )
    );

export const jobRetries = ofJob(retries);
export const jobCancels = ofJob(cancels);
export const pipelineRetries =
  (pipeline: number): Condition =>
  (own) =>
    retries(own, pipeline, besidePipelineRetry);
export const pipelineCancels =
  (pipeline: number): Condition =>
  (own) =>
    cancels(own, pipeline, besidePipelineCancel);
