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

export const closeSharedTaskLive = implement(
  closeSharedTask,
  ({ project_name, title, ...input }) =>
    Effect.gen(function* closeShared() {
      yield* requirePersonApproval(closeSharedTask);
      yield* sameTask(input.account, input.id, { project_name, title });
      return yield* close(input);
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

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });
/** Characters nobody sees, that turn the direction of what follows them, or that end its line. */
const TURNING =
  /[\u0085\u00AD\u061C\u200B\u200C\u200E\u200F\u2028-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

/** A text as the line shows it: in quotes, with what could pass for the end of it escaped. */
const escaped = (words: string) =>
  JSON.stringify(words).replaceAll(
    TURNING,
    (turning) => `\\u${turning.codePointAt(0)?.toString(16).padStart(4, "0")}`
  );

/** The start of a text in quotes, at most `most` characters as shown, cut between characters. */
const quoted = (words: string, most = 60) => {
  if (words.length <= most && escaped(words).length <= most) {
    return escaped(words);
  }
  let start = "";
  // One more than fits, so a long text is not taken apart to its end.
  for (const { segment } of characters.segment(words.slice(0, most + 1))) {
    if (escaped(`${start}${segment}…`).length > most) {
      break;
    }
    start += segment;
  }
  return escaped(`${start}…`);
};

/** Where it happens. It comes first: the gate cuts a long line at its end, never this. */
const where = (input: {
  readonly account?: string;
  readonly project_name: string;
}) =>
  `In the shared Todoist project ${quoted(input.project_name)}, ${input.account === undefined ? "default account" : `account ${quoted(input.account, 30)}`}`;

export const describeCloseSharedLive = implementDescription(
  describeCloseShared,
  ({ title, ...input }: typeof closeSharedTask.input.Type) =>
    `${where(input)}: complete the task ${quoted(title)}`
);

export const describeReopenSharedLive = implementDescription(
  describeReopenShared,
  ({ title, ...input }: typeof reopenSharedTask.input.Type) =>
    `${where(input)}: reopen the task ${quoted(title)}`
);

export const describeCommentSharedLive = implementDescription(
  describeCommentShared,
  ({ content, title, ...input }: typeof createSharedComment.input.Type) =>
    `${where(input)}: comment on ${title === undefined ? "the project" : `the task ${quoted(title)}`}: ${quoted(content)}`
);

export const sharedHandlers = [
  closeSharedTaskLive,
  reopenSharedTaskLive,
  createSharedCommentLive,
  describeCloseSharedLive,
  describeReopenSharedLive,
  describeCommentSharedLive,
] as const;
