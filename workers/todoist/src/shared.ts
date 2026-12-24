// What somebody else may be told of: the same as in tasks.ts and projects.ts, in a shared project,
// each run only once the person approved exactly that call. The title or name they read is checked against
// Todoist before anything changes, since an id alone would tell them nothing.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { isSeenBy } from "./approved.ts";
import {
  closeSharedTask,
  createSharedComment,
  describeCloseShared,
  describeCommentShared,
  describeReopenShared,
  reopenSharedTask,
} from "./contracts.ts";
import { inProject, sameTask } from "./places.ts";
import { comment } from "./projects.ts";
import { close, reopen } from "./tasks.ts";
import { asAccount, quoted, shrunk, sized } from "./words.ts";

export const closeSharedTaskLive = implement(
  closeSharedTask,
  ({ project_name, title, ...input }) =>
    Effect.gen(function* closeShared() {
      yield* requirePersonApproval(closeSharedTask);
      const approved = { project_name, title };
      const { task } = yield* sameTask(input.account, input.id, approved);
      return yield* close(input, task.due);
    })
);

export const reopenSharedTaskLive = implement(
  reopenSharedTask,
  ({ project_name, title, ...input }) =>
    Effect.gen(function* reopenShared() {
      yield* requirePersonApproval(reopenSharedTask);
      yield* sameTask(input.account, input.id, { project_name, title });
      return yield* reopen(input);
    })
);

export const createSharedCommentLive = implement(
  createSharedComment,
  ({ project_name, title, visibility_now, ...input }) =>
    Effect.gen(function* commentShared() {
      yield* requirePersonApproval(createSharedComment);
      const { account, project_id, task_id } = input;
      // The contract takes a title exactly when it takes a task.
      const place =
        task_id === undefined || title === undefined
          ? yield* inProject(account, { project_id }, project_name)
          : (yield* sameTask(account, task_id, { project_name, title })).place;
      yield* isSeenBy(place, visibility_now);
      return yield* comment(input);
    })
);

// What Todoist does and whom it tells is in its API reference (https://developer.todoist.com/api/v1):
// "Close Task" and "Reopen Task" for the tasks and the section that go along ("Complete a recurring
// task": those below one that repeats stay as they are), "Live notifications" for the rest. A task
// completed or reopened is told to whoever assigned it, and maybe to whoever has it; its help adds
// whoever made it. Of a comment the reference says that everyone in the project is told, the help
// (https://www.todoist.com/help, "Notify someone about a comment") only those of the task.

/** Where it happens. It comes first, and is shown whatever the texts are. */
const where = (
  input: { readonly account?: string; readonly project_name: string },
  most: number
) =>
  `In the shared Todoist project ${quoted(input.project_name, most)}, ${asAccount(input.account)}`;

export const describeCloseSharedLive = implementDescription(
  describeCloseShared,
  ({ title, ...input }: typeof closeSharedTask.input.Type) =>
    shrunk(
      (most) =>
        `${where(input, most)}: complete the task ${quoted(title, most)} with all below it, or move it to its next date if it repeats. Whoever made, assigned or has them may be told`
    )
);

export const describeReopenSharedLive = implementDescription(
  describeReopenShared,
  ({ title, ...input }: typeof reopenSharedTask.input.Type) =>
    shrunk(
      (most) =>
        `${where(input, most)}: reopen the task ${quoted(title, most)}, with those above it and its section if archived. Whoever made, assigned or has them may be told`
    )
);

/**
 * Who can read a comment, and that it may be told to the project's people. Who sees a project is in
 * the help: a team's visible one is open to everyone in its workspace (`introduction-to-projects`), a
 * public one to anyone with its link (`create-a-public-project`), which does not say whether that goes
 * for its comments: so that line says "may".
 */
const READERS = {
  public: "ANYONE with its link may read it; those in it may be told",
  restricted: "Those in it can read it and may be told",
  team: "Everyone in its workspace can read it; those in it may be told",
  unknown: "Whoever sees it can read it; those in it may be told",
} as const;

export const describeCommentSharedLive = implementDescription(
  describeCommentShared,
  ({
    content,
    title,
    visibility_now,
    ...input
  }: typeof createSharedComment.input.Type) =>
    shrunk(
      (most) =>
        `${where(input, most)}: comment on ${title === undefined ? "the project" : `the task ${quoted(title, most)}`}: ${sized(content, most)}. ${READERS[visibility_now]}`
    )
);

export const sharedHandlers = [
  closeSharedTaskLive,
  reopenSharedTaskLive,
  createSharedCommentLive,
  describeCloseSharedLive,
  describeReopenSharedLive,
  describeCommentSharedLive,
] as const;
