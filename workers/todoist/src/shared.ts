// What somebody else may be told of: the same as in tasks.ts and projects.ts, in a shared project,
// each run only once the person approved exactly that call. The title or name they read is checked against
// Todoist before anything changes, since an id alone would tell them nothing.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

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
      const { due } = yield* sameTask(input.account, input.id, approved);
      return yield* close(input, due);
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
  ({ project_name, title, ...input }) =>
    Effect.gen(function* commentShared() {
      yield* requirePersonApproval(createSharedComment);
      const { account, project_id, task_id } = input;
      // The contract takes a title exactly when it takes a task.
      yield* task_id === undefined || title === undefined
        ? inProject(account, { project_id }, project_name)
        : sameTask(account, task_id, { project_name, title });
      return yield* comment(input);
    })
);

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
        `${where(input, most)}: complete the task ${quoted(title, most)}`
    )
);

export const describeReopenSharedLive = implementDescription(
  describeReopenShared,
  ({ title, ...input }: typeof reopenSharedTask.input.Type) =>
    shrunk(
      (most) => `${where(input, most)}: reopen the task ${quoted(title, most)}`
    )
);

export const describeCommentSharedLive = implementDescription(
  describeCommentShared,
  ({ content, title, ...input }: typeof createSharedComment.input.Type) =>
    shrunk(
      (most) =>
        `${where(input, most)}: comment on ${title === undefined ? "the project" : `the task ${quoted(title, most)}`}: ${sized(content, most)}`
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
