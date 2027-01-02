// Pipelines and jobs started and stopped. One that runs acts by itself (it can deploy, tell people
// and use CI minutes somebody pays for), and one stopped can be somebody's deploy halfway, so every
// one asks the person first.
import { Schema } from "effect";

import {
  ending,
  FOLLOWS,
  GITLAB,
  HALFWAY,
  MAY_RUN,
  MAY_START,
  secretsOn,
  withVariables,
} from "../said.ts";
import { fitted, quoted, refSaid, settledRef } from "../words.ts";
import type { Room, Say } from "../words.ts";
import { asking, AskFailure } from "./asking.ts";
import { Job, Pipeline } from "./ci.ts";
import {
  account,
  NamedProject,
  nameNow,
  NumericId,
  optional,
  refNow,
  PlainRef,
} from "./shapes.ts";
import { VariableKey } from "./variable-changes.ts";

const pipeline = {
  account,
  pipeline_id: NumericId.annotate({ description: "The pipeline's id." }),
  project: NamedProject,
  ref: refNow("branch or tag the pipeline runs on (its ref)"),
};
const job = {
  account,
  job_id: NumericId.annotate({ description: "The job's id." }),
  name: nameNow("job's name"),
  project: NamedProject,
  ref: refNow("branch or tag the job runs on (its ref)"),
};
/** Which job a call is about, as the person reads it. */
const jobOf = (
  {
    job_id,
    name,
    project,
    ref,
  }: {
    readonly job_id: number;
    readonly name: string;
    readonly project: string;
    readonly ref: string;
  },
  most: number,
  say: Say,
  room: Room
) =>
  `${say(GITLAB)}job ${quoted(name, most)} (${job_id}) of ${project} on ${settledRef(say, ref, room)}`;

// Every name is kept as it was given: a record whose keys are checked drops one that does not match.
const variables = optional(
  Schema.Record(Schema.String, Schema.String),
  "CI/CD variables for this run, by name. A name is up to 255 letters, digits and _."
);
const isVariableKey: (name: string) => boolean = Schema.is(VariableKey);
/** Names a variable GitLab does not take under that name. */
const otherName = ({
  variables: given = {},
}: {
  readonly variables?: Readonly<Record<string, string>>;
}) => {
  const other = Object.keys(given).find((name) => !isVariableKey(name));
  return other === undefined
    ? undefined
    : `GitLab takes no variable named ${quoted(other, 60)}: a name is up to 255 letters, digits and _`;
};

export const { contract: runPipeline, describe: describeRunPipeline } = asking({
  title: "Run a pipeline",
  description: "Starts a new GitLab pipeline on a branch or tag.",
  error: AskFailure,
  id: "gitlab::pipeline::run",
  input: Schema.Struct({
    account,
    project: NamedProject,
    ref: PlainRef.annotate({ description: "The branch or tag to run it on." }),
    variables,
  }),
  line: ({ account: as, project, ref, variables: given }) =>
    fitted(
      (most, say) =>
        `Start a ${say(GITLAB)}pipeline of ${project} on ${refSaid(say, ref)}${withVariables(given, most)}${ending(say, FOLLOWS, MAY_START)}`,
      as
    ),
  output: Pipeline,
  wrong: otherName,
});

export const { contract: retryPipeline, describe: describeRetryPipeline } =
  asking({
    title: "Run a pipeline's failed jobs again",
    description: "Runs a GitLab pipeline's failed and canceled jobs again.",
    error: AskFailure,
    id: "gitlab::pipeline::retry",
    input: Schema.Struct(pipeline),
    line: ({ account: as, pipeline_id, project, ref }) =>
      fitted(
        (_, say, room) =>
          `${say({ brief: "Retry failed+cancelled jobs of", full: "Run the failed and cancelled jobs of" })} ${say(GITLAB)}pipeline ${pipeline_id} of ${project} on ${settledRef(say, ref, room)}${say({ brief: "", full: " again" })}${ending(say, secretsOn(ref), FOLLOWS, MAY_RUN)}`,
        as
      ),
    output: Pipeline,
  });

export const { contract: cancelPipeline, describe: describeCancelPipeline } =
  asking({
    title: "Cancel a pipeline",
    description:
      "Cancels a GitLab pipeline's jobs that have not finished, and the pipelines it started.",
    error: AskFailure,
    id: "gitlab::pipeline::cancel",
    input: Schema.Struct(pipeline),
    line: ({ account: as, pipeline_id, project, ref }) =>
      fitted(
        (_, say, room) =>
          `Cancel ${say(GITLAB)}pipeline ${pipeline_id} of ${project} on ${settledRef(say, ref, room)}, and those it started${ending(say, HALFWAY, FOLLOWS, MAY_RUN)}`,
        as
      ),
    output: Pipeline,
  });

export const { contract: retryJob, describe: describeRetryJob } = asking({
  title: "Run a job again",
  description: "Runs one GitLab job again, as a new job.",
  error: AskFailure,
  id: "gitlab::job::retry",
  input: Schema.Struct(job),
  line: ({ account: as, ...which }) =>
    fitted(
      (most, say, room) =>
        `Run ${jobOf(which, most, say, room)} again${ending(say, secretsOn(which.ref), FOLLOWS, MAY_RUN)}`,
      as
    ),
  output: Job,
});

export const { contract: cancelJob, describe: describeCancelJob } = asking({
  title: "Cancel a job",
  description: "Cancels one running or pending GitLab job.",
  error: AskFailure,
  id: "gitlab::job::cancel",
  input: Schema.Struct(job),
  line: ({ account: as, ...which }) =>
    fitted(
      (most, say, room) =>
        `Cancel ${jobOf(which, most, say, room)}${ending(say, HALFWAY, FOLLOWS, MAY_RUN)}`,
      as
    ),
  output: Job,
});

export const { contract: playJob, describe: describePlayJob } = asking({
  title: "Start a manual job",
  description:
    "Starts a GitLab job that waits for a person, such as a manual deploy.",
  error: AskFailure,
  id: "gitlab::job::play",
  input: Schema.Struct({ ...job, variables }),
  line: ({ account: as, variables: given, ...which }) =>
    fitted(
      (most, say, room) =>
        `Start ${jobOf(which, most, say, room)}${withVariables(given, most)}${ending(say, secretsOn(which.ref), FOLLOWS, MAY_RUN)}`,
      as
    ),
  output: Job,
  wrong: otherName,
});
