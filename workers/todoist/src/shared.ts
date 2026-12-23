// The changes others see: the same as in tasks.ts and projects.ts, in a shared project, each run
// only once the person approved exactly that call. The title or name they read is checked against
// Todoist before anything changes, since an id alone would tell them nothing.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  closeSharedTask,
  createSharedComment,
  createSharedTask,
  describeCloseShared,
  describeCommentShared,
  describeCreateShared,
  describeReopenShared,
  describeUpdateShared,
  reopenSharedTask,
  updateSharedTask,
} from "./contracts.ts";
import { inProject, sameTask } from "./places.ts";
import { comment } from "./projects.ts";
import { close, create, reopen, update } from "./tasks.ts";

export const createSharedTaskLive = implement(
  createSharedTask,
  ({ project_name, ...input }) =>
    Effect.gen(function* createShared() {
      yield* requirePersonApproval(createSharedTask);
      const { account, parent_id, project_id, section_id } = input;
      yield* inProject(
        account,
        { project_id, section_id, task_id: parent_id },
        project_name
      );
      return yield* create(input);
    })
);

export const updateSharedTaskLive = implement(
  updateSharedTask,
  ({ project_name, title, ...input }) =>
    Effect.gen(function* updateShared() {
      yield* requirePersonApproval(updateSharedTask);
      yield* sameTask(input.account, input.id, { project_name, title });
      return yield* update(input);
    })
);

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
/** Characters that turn the direction of what follows them, or end its line. */
const TURNING = /[\u0085\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/gu;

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

/** The fields a call sets, each only when given. */
const fields = (
  input: Omit<
    Partial<typeof updateSharedTask.input.Type>,
    "id" | "project_name" | "title"
  >
) =>
  [
    input.content === undefined ? undefined : `title ${quoted(input.content)}`,
    input.due_string === undefined
      ? undefined
      : `due ${quoted(input.due_string)}`,
    input.due_date === undefined ? undefined : `due ${input.due_date}`,
    input.priority === undefined ? undefined : `priority ${input.priority}`,
    input.labels === undefined
      ? undefined
      : `labels ${input.labels.length === 0 ? "none" : input.labels.map((label) => quoted(label)).join(", ")}`,
    input.description === undefined
      ? undefined
      : `notes ${quoted(input.description)}`,
  ].filter((each) => each !== undefined);

export const describeCreateSharedLive = implementDescription(
  describeCreateShared,
  ({ content, ...input }: typeof createSharedTask.input.Type) =>
    [`${where(input)}: add the task ${quoted(content)}`, ...fields(input)].join(
      "; "
    )
);

export const describeUpdateSharedLive = implementDescription(
  describeUpdateShared,
  ({ title, ...input }: typeof updateSharedTask.input.Type) =>
    `${where(input)}: change the task ${quoted(title)} to ${fields(input).join("; ") || "nothing new"}`
);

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
  createSharedTaskLive,
  updateSharedTaskLive,
  closeSharedTaskLive,
  reopenSharedTaskLive,
  createSharedCommentLive,
  describeCreateSharedLive,
  describeUpdateSharedLive,
  describeCloseSharedLive,
  describeReopenSharedLive,
  describeCommentSharedLive,
] as const;
