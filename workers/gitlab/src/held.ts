// What every change goes through once the person approved it: that the number in the call still
// names what they read. A number says nothing to a person, so a call carries the names too, and
// nothing is changed when GitLab has it otherwise.
import { ServiceUnavailable } from "connect/service";
import { Effect, Schema } from "effect";
import { isString } from "effect/Predicate";

import { HeadPipeline } from "./checks.ts";
import type { Failure, Project } from "./contracts.ts";
import {
  Discussion,
  Issue,
  Job,
  maybe,
  MergeRequest,
  Milestone,
  NotWhatWasApproved,
  Pipeline,
  ServiceRefused,
  UnexpectedAnswer,
} from "./contracts.ts";
import { below, fixedAt, get, mrAt, projectAt, reworded } from "./requests.ts";
import { API } from "./service.ts";

type What = NotWhatWasApproved["what"];

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (
  what: What,
  holds: boolean,
  reason: NotWhatWasApproved["reason"] = "reads_otherwise"
) =>
  holds ? Effect.void : Effect.fail(new NotWhatWasApproved({ reason, what }));

interface Numbered {
  readonly account?: string | undefined;
  readonly iid: number;
  readonly project: string;
  readonly title_now: string;
}

export const issueAt = (project: string, iid: number) =>
  below(projectAt(project), "/issues/{iid}", { iid });

/** GitLab's count of the changes of title and description, from 19.7 on. */
const lock_version = maybe(Schema.Int);
/** Each with that count, by which an edit tells whether somebody else changed its text. */
export const IssueText = Schema.Struct({ ...Issue.fields, lock_version });
export const MrText = Schema.Struct({ ...MergeRequest.fields, lock_version });

/** The issue is called what the person read. Hands it on as it is before the change. */
export const isIssue = ({ account, iid, project, title_now }: Numbered) =>
  get(account, issueAt(project, iid), IssueText).pipe(
    Effect.tap(({ title }) => heldTo("issue", title === title_now))
  );

const MrThere = Schema.Struct({
  ...MergeRequest.fields,
  diff_refs: maybe(
    Schema.Struct({
      base_sha: Schema.String,
      head_sha: Schema.String,
      start_sha: Schema.String,
    })
  ),
  force_remove_source_branch: maybe(Schema.Boolean),
  head_pipeline: maybe(HeadPipeline),
  lock_version,
  milestone: maybe(Milestone),
  source_project_id: maybe(Schema.Int),
  squash_on_merge: maybe(Schema.Boolean),
});

/**
 * The merge request is called what the person read, and merges into the branch they read, if any.
 * Hands on how it is before the change, whether GitLab deletes its branch whatever a merge says,
 * whether it squashes, its newest pipeline, and the versions of its diff, which a comment on a line is
 * pinned to.
 */
export const isMr = ({
  account,
  iid,
  into,
  project,
  title_now,
}: Numbered & { readonly into?: string | undefined }) =>
  get(account, mrAt(project, iid), MrThere).pipe(
    Effect.tap(({ target_branch, title }) =>
      heldTo(
        "merge request",
        title === title_now && (into === undefined || target_branch === into)
      )
    ),
    Effect.map(
      ({
        diff_refs,
        force_remove_source_branch,
        head_pipeline,
        lock_version: version,
        milestone,
        source_project_id,
        squash_on_merge,
        ...before
      }) => ({
        before,
        diff_refs,
        force_remove_source_branch,
        head_pipeline,
        lock_version: version,
        milestone,
        source_project_id,
        squash_on_merge,
      })
    )
  );

/** The project leaves it open whether commits are squashed, or settles it as the call says. */
export const squashesAs = (
  squash: boolean,
  { squash_option }: Pick<Project, "squash_option">
) =>
  heldTo(
    "project",
    isString(squash_option) && squash_option !== (squash ? "never" : "always"),
    "squashes_otherwise"
  );

/** What of a project says whether GitLab rebases a merge request by itself when it merges it. */
export const Rebases = Schema.Struct({
  automatic_rebase_enabled: maybe(Schema.Boolean),
  merge_method: maybe(Schema.String),
});
/**
 * Whether it may, onto a target that is ahead, without a new pipeline. GitLab does so from 18.0 on, but
 * tells it only from 19.4 on, and never where it makes a merge commit of every merge.
 * https://docs.gitlab.com/user/project/merge_requests/methods/#automatic-rebase-before-merge
 */
export const mayRebase = ({
  automatic_rebase_enabled,
  merge_method,
}: typeof Rebases.Type) =>
  merge_method !== "merge" && automatic_rebase_enabled !== false;

/** How much of a thread's first comment tells the person which one it is, in characters. */
const ENOUGH = 200;

/** The thread was begun by whom, and with the words, the person read. */
export const isThread = Effect.fnUntraced(function* isThread(thread: {
  readonly account?: string | undefined;
  readonly discussion_id: string;
  readonly iid: number;
  readonly project: string;
  readonly thread_author: string;
  readonly thread_starts_with: string;
}) {
  const { account, discussion_id, iid, project } = thread;
  const { notes } = yield* get(
    account,
    below(mrAt(project, iid), "/discussions/{discussion_id}", {
      discussion_id,
    }),
    Discussion
  );
  const [first] = notes;
  yield* heldTo(
    "thread",
    first !== undefined &&
      first.author.username === thread.thread_author &&
      first.body.startsWith(thread.thread_starts_with) &&
      thread.thread_starts_with.length >= Math.min(ENOUGH, first.body.length)
  );
});

interface Running {
  readonly account?: string | undefined;
  readonly project: string;
  readonly ref: string;
}

export const pipelineAt = (project: string, id: number) =>
  below(projectAt(project), "/pipelines/{id}", { id });
export const jobAt = (project: string, id: number) =>
  below(projectAt(project), "/jobs/{id}", { id });

/** The pipeline runs on the branch or tag the person read. */
export const isPipeline = ({
  account,
  pipeline_id,
  project,
  ref,
}: Running & { readonly pipeline_id: number }) =>
  get(account, pipelineAt(project, pipeline_id), Pipeline).pipe(
    Effect.flatMap((found) => heldTo("pipeline", found.ref === ref))
  );

/** The job is called, and runs on, what the person read. */
export const isJob = ({
  account,
  job_id,
  name,
  project,
  ref,
}: Running & { readonly job_id: number; readonly name: string }) =>
  get(account, jobAt(project, job_id), Job).pipe(
    Effect.flatMap((found) =>
      heldTo("job", found.name === name && found.ref === ref)
    )
  );

const Person = Schema.Struct({ id: Schema.Int, username: Schema.String });

/** Whoever has a username, in whatever capitals, or undefined. */
export const personOf = <A extends { readonly username: string }>(
  account: string | undefined,
  username: string,
  schema: Schema.Codec<A, unknown>
) =>
  get(account, fixedAt(`${API}/users`), Schema.Array(schema), {
    username,
  }).pipe(
    Effect.map((found) =>
      found.find((one) => one.username.toLowerCase() === username.toLowerCase())
    )
  );

/** The ids GitLab wants for the people a call names, or undefined when it names none. */
export const idsOf = (
  account: string | undefined,
  usernames: readonly string[] | undefined
) =>
  usernames === undefined
    ? Effect.succeed(undefined)
    : Effect.all(
        usernames.map((username) =>
          personOf(account, username, Person).pipe(
            Effect.flatMap((person) =>
              person === undefined
                ? Effect.fail(
                    new NotWhatWasApproved({
                      reason: "not_found",
                      what: "user",
                    })
                  )
                : Effect.succeed(person.id)
            )
          )
        )
      );

const Titled = Schema.Struct({ id: Schema.Int, title: Schema.String });

/** The id of the milestone of a title, the project's own or a group's above it. */
const milestoneOf = Effect.fnUntraced(function* milestoneOf(
  account: string | undefined,
  project: string,
  title: string
) {
  const found = yield* get(
    account,
    below(projectAt(project), "/milestones"),
    Schema.Array(Titled),
    { include_ancestors: true, title }
  );
  const [milestone, ...others] = found.filter((one) => one.title === title);
  if (milestone === undefined || others.length > 0) {
    return yield* new NotWhatWasApproved({
      reason: milestone === undefined ? "not_found" : "ambiguous",
      what: "milestone",
    });
  }
  return milestone.id;
});

/** The same as an edit gives it: none given, and null, for which GitLab takes 0, to take it out. */
export const milestoneId = (
  account: string | undefined,
  project: string,
  title: string | null | undefined
) =>
  title === undefined || title === null
    ? Effect.succeed(title === null ? 0 : undefined)
    : milestoneOf(account, project, title);

const SENT =
  "the comment was sent, so leave it out when you try again; what came after it failed: ";
/** What follows a comment in the same call: when it fails, the failure says the comment is there. */
export const afterComment = <A, R>(
  self: Effect.Effect<A, typeof Failure.Type, R>
) =>
  self.pipe(
    Effect.mapError((failure): typeof Failure.Type => {
      if (failure instanceof ServiceRefused) {
        return reworded(failure, `${SENT}${failure.reason}`);
      }
      const { service } = failure;
      if (failure instanceof ServiceUnavailable) {
        return new ServiceUnavailable({
          reason: `${SENT}${failure.reason}`,
          service,
        });
      }
      return failure instanceof UnexpectedAnswer
        ? new UnexpectedAnswer({ reason: `${SENT}${failure.reason}`, service })
        : failure;
    })
  );
