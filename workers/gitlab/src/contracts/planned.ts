/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person can do in GitLab that this worker cannot do yet. Each has its function already,
// under the name it will keep and with the input and output it will have, so the gap is visible
// and a caller's code does not change the day its route lands: today it fails with NotOffered,
// naming why and the route planned.
import { SecretReference } from "connect/contracts";
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { fitted, quoted } from "../words.ts";
import { refused } from "./asking.ts";
import {
  account,
  Failure,
  GroupId,
  NumericId,
  optional,
  ProjectId,
} from "./shapes.ts";

/** Something a person can do in GitLab that this function cannot do yet, and the route planned. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
  route: Schema.String,
}) {
  override get message() {
    return `${this.capability} is not possible yet: ${this.reason} Planned route: ${this.route}`;
  }
}

/** Why a capability waits, and the route that will serve it. */
export interface Plan {
  readonly capability: string;
  readonly reason: string;
  readonly route: string;
}

export const Refusal = Schema.Union([Failure, NotOffered]);

/** An answer larger than connect hands on: what to do about it. */
export const TOO_LARGE = {
  reason:
    "the answer is larger than connect hands on (most_answer_megabytes, 10 unless set).",
  route:
    "raise connect's most_answer_megabytes for the engine; for a log, a Range header per call once connect sends one.",
};

const PlannedFailure = Schema.Union([Failure, NeedsPersonApproval, NotOffered]);
const notYet = (does: string, plan: Plan) =>
  `${does} Not possible yet: ${plan.reason} It fails with NotOffered, naming the planned route.`;

export const WATCH_PLAN: Plan = {
  capability: "Hearing about GitLab events as they happen",
  reason:
    "GitLab sends events by webhook to an address it can reach, and the engine has none on the internet.",
  route:
    "iii's tunnel worker publishing one http route for GitLab's webhooks, this function creating the project hook with its secret token kept in the secret store, and gitlab::on-event for others to observe.",
};

const EventKind = Schema.Literals([
  "push",
  "merge_requests",
  "pipeline",
  "job",
  "note",
  "issues",
  "tag_push",
  "releases",
]);

export const { contract: watchProject, describe: describeWatchProject } =
  refused({
    description: notYet(
      "Tells the engine about a GitLab project's events as they happen: pushes, merge requests, pipelines, comments, issues. Until then gitlab::todo::list and gitlab::event::list read them when asked.",
      WATCH_PLAN
    ),
    error: PlannedFailure,
    id: "gitlab::project::watch",
    input: Schema.Struct({
      account,
      events: optional(
        Schema.Array(EventKind),
        "Which events; all of them unless given."
      ),
      project: ProjectId,
    }),
    line: ({ account: as, events = [], project }) =>
      fitted(
        () =>
          `Send ${events.length === 0 ? "every event" : `the ${events.join(", ")} events`} of the GitLab project ${project} to this engine, by a webhook its Maintainers see`,
        as
      ),
    // It would send what others do in a shared project to an address outside GitLab.
    onBehalf: "sends",
    output: Schema.Struct({ hook_id: Schema.Int, watching: Schema.Boolean }),
    refuses: WATCH_PLAN.reason,
  });

export const TERMINAL_PLAN: Plan = {
  capability: "A running job's web terminal",
  reason:
    "GitLab serves it as a WebSocket session, and connect carries one request and its answer.",
  route:
    "a person opening the job's terminal page in GitLab: a command in it can do whatever the job may, with the job's secrets, which no approval of one call bounds.",
};

export const { contract: jobTerminal, describe: describeJobTerminal } = refused(
  {
    description: `Would open the web terminal of a running GitLab job, to run commands in it. It always fails with NotOffered: ${TERMINAL_PLAN.reason} A command does whatever the job may, with its secrets, so no agent runs one.`,
    error: PlannedFailure,
    id: "gitlab::job::terminal",
    input: Schema.Struct({
      account,
      command: Schema.NonEmptyString.annotate({ description: "What to run." }),
      job_id: NumericId,
      project: ProjectId,
    }),
    line: ({ account: as, command, job_id, project }) =>
      fitted(
        (most) =>
          `Run ${quoted(command, most)} inside the running GitLab job ${job_id} of ${project}, with the job's secrets`,
        as
      ),
    // Arbitrary code with the job's rights and secrets: no line of one call bounds it.
    onBehalf: "administers",
    output: Schema.Struct({ output: Schema.String }),
    refuses:
      "it runs arbitrary code with a job's rights and secrets, which no single approval bounds",
  }
);

export const TOKEN_PLAN: Plan = {
  capability: "Making an access token",
  reason:
    "GitLab shows a new token once, in its answer; connect blanks it there, and cannot yet put it in the secret store instead.",
  route:
    "connect writing a named field of an answer to the secret store and putting its secret:// name in its place.",
};

/** Whose token it would be, as the person reads it. */
const tokenOf = (group: string | undefined, project: string | undefined) => {
  if (project !== undefined) {
    return `the GitLab project ${project}`;
  }
  return group === undefined
    ? "the GitLab account itself"
    : `the GitLab group ${group}`;
};

export const { contract: createToken, describe: describeCreateToken } = refused(
  {
    description: notYet(
      "Makes a project, group or personal access token and keeps it in the engine's secret store, handing back only its secret:// name.",
      TOKEN_PLAN
    ),
    error: PlannedFailure,
    id: "gitlab::token::create",
    input: Schema.Struct({
      access_level: optional(
        Schema.Literals([10, 15, 20, 30, 40, 50]),
        "For a project or group token: guest 10 to owner 50."
      ),
      account,
      expires_at: Schema.String.check(
        Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)
      ).annotate({ description: "The last day it works, YYYY-MM-DD." }),
      group: optional(GroupId, "A group token; neither for the account's own."),
      name: Schema.NonEmptyString,
      project: optional(
        ProjectId,
        "A project token; neither for the account's own."
      ),
      scopes: Schema.Array(Schema.NonEmptyString).annotate({
        description:
          "For a project or group token, such as read_api, api or read_repository. For the account's own, GitLab's API takes only k8s_proxy and self_rotate; a person makes any other on GitLab's page.",
      }),
      secret: Schema.String.check(
        Schema.isPattern(/^secret:\/\/[A-Za-z0-9_.-]+$/u)
      ).annotate({
        description: "Where to keep it, such as secret://CI_READ_TOKEN.",
      }),
    }),
    line: ({
      access_level,
      account: as,
      expires_at,
      group,
      name,
      project,
      scopes,
      secret,
    }) =>
      fitted(
        (most) =>
          `Make the access token ${quoted(name, most)} for ${tokenOf(group, project)}, good for ${scopes.join(", ")}${access_level === undefined ? "" : ` at level ${access_level}`} until ${expires_at}, kept as ${secret}`,
        as
      ),
    // Whoever holds the token has its rights.
    onBehalf: "sends",
    output: Schema.Struct({
      expires_at: Schema.String,
      id: Schema.Int,
      name: Schema.String,
      scopes: Schema.Array(Schema.String),
      secret: SecretReference.annotate({
        description: "Where the token is kept: its secret:// name.",
      }),
    }),
    refuses: TOKEN_PLAN.reason,
  }
);

export const MASKED_VALUE: Plan = {
  capability: "Setting a masked or hidden CI/CD variable",
  reason:
    "its value is a secret, and a secret never passes through a function; connect cannot yet put a value from the secret store into a request.",
  route:
    "connect filling a body field from a secret:// name as it sends the request.",
};
