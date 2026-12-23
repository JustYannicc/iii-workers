// One thread as T3 sends it: a snapshot, then events. Only what the chat shows is read; an event
// or an item of a kind this worker does not know changes nothing.
import { Option, Schema } from "effect";

import { modelChoice } from "../t3/wire.ts";
import type { ModelChoice } from "../t3/wire.ts";

const text = Schema.optional(Schema.String);

export const run = Schema.Struct({
  id: Schema.String,
  modelSelection: Schema.optional(modelChoice),
  ordinal: Schema.Int,
  /** It waits because the run before it was stopped: only a person sends it on. */
  queueHeld: Schema.optional(Schema.Boolean),
  /** When somebody sent the message it begins with. */
  requestedAt: Schema.optional(Schema.String),
  /** The run T3 goes on with by itself after its own restart. */
  restartContinuationOfRunId: Schema.optional(Schema.String),
  status: Schema.String,
  userMessageId: Schema.String,
});
export type Run = typeof run.Type;

const base = {
  id: Schema.String,
  ordinal: Schema.Finite,
  /** Null for a step of T3's own, such as making the folder ready. */
  providerTurnId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  status: Schema.String,
  title: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
};

export const question = Schema.Struct({
  header: Schema.String,
  id: Schema.String,
  multiSelect: Schema.optional(Schema.Boolean),
  options: Schema.Array(
    Schema.Struct({ description: text, label: Schema.String, value: text })
  ),
  question: Schema.String,
});
export type Question = typeof question.Type;

/** The parts of a thread a chat can show, by T3's own names. */
export const item = Schema.Union([
  Schema.Struct({
    ...base,
    /** Names the guest when somebody the thread is shared with wrote it. */
    context: Schema.optional(
      Schema.NullOr(Schema.Struct({ guest: Schema.optional(Schema.Unknown) }))
    ),
    createdBy: Schema.String,
    messageId: Schema.String,
    /** Set on a message a schedule of T3's wrote; T3 still calls its author the user. */
    scheduledTaskId: text,
    /** Set on a message another thread's agent wrote. */
    senderThreadId: text,
    text: Schema.String,
    type: Schema.Literal("user_message"),
  }),
  Schema.Struct({
    ...base,
    messageId: Schema.String,
    streaming: Schema.Boolean,
    text: Schema.String,
    type: Schema.Literal("assistant_message"),
  }),
  Schema.Struct({
    ...base,
    streaming: Schema.Boolean,
    text: Schema.String,
    type: Schema.Literal("reasoning"),
  }),
  Schema.Struct({
    ...base,
    markdown: Schema.String,
    streaming: Schema.Boolean,
    type: Schema.Literal("proposed_plan"),
  }),
  Schema.Struct({
    ...base,
    steps: Schema.Array(
      Schema.Struct({ status: Schema.String, text: Schema.String })
    ),
    type: Schema.Literal("todo_list"),
  }),
  Schema.Struct({
    ...base,
    description: text,
    exitCode: Schema.optional(Schema.Int),
    input: Schema.String,
    type: Schema.Literal("command_execution"),
  }),
  Schema.Struct({
    ...base,
    fileName: Schema.String,
    operation: text,
    type: Schema.Literal("file_change"),
  }),
  Schema.Struct({
    ...base,
    pattern: text,
    type: Schema.Literal("file_search"),
  }),
  Schema.Struct({
    ...base,
    patterns: Schema.optional(Schema.Array(Schema.String)),
    type: Schema.Literal("web_search"),
  }),
  Schema.Struct({
    ...base,
    input: Schema.Json,
    toolName: Schema.NullOr(Schema.String),
    type: Schema.Literal("dynamic_tool"),
  }),
  Schema.Struct({
    ...base,
    prompt: Schema.String,
    result: Schema.NullOr(Schema.String),
    type: Schema.Literal("subagent"),
  }),
  Schema.Struct({
    ...base,
    questions: Schema.Array(question),
    requestId: Schema.String,
    type: Schema.Literal("user_input_request"),
  }),
  Schema.Struct({
    ...base,
    prompt: text,
    reason: text,
    requestId: Schema.String,
    requestKind: Schema.String,
    type: Schema.Literal("approval_request"),
  }),
  Schema.Struct({
    ...base,
    message: Schema.String,
    type: Schema.Literal("system_notice"),
  }),
  Schema.Struct({
    ...base,
    failure: Schema.Struct({ message: Schema.String }),
    type: Schema.Literal("error"),
  }),
]);
export type Item = typeof item.Type;

const session = Schema.Struct({
  capabilities: Schema.Struct({
    turns: Schema.Struct({ supportsActiveSteering: Schema.Boolean }),
  }),
});

const thread = Schema.Struct({
  deletedAt: Schema.optional(Schema.NullOr(Schema.String)),
  modelSelection: Schema.optional(modelChoice),
  title: Schema.String,
});

const LONGEST_TITLE = 200;

const change = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    projection: Schema.Struct({
      providerSessions: Schema.Array(Schema.Unknown),
      runs: Schema.Array(run),
      thread,
      turnItems: Schema.Array(Schema.Unknown),
    }),
  }),
  Schema.Struct({
    event: Schema.Struct({ payload: Schema.Unknown, type: Schema.String }),
    kind: Schema.Literal("event"),
  }),
  Schema.Struct({ kind: Schema.String }),
]);

const readChange = Schema.decodeUnknownOption(change);
const readItem = Schema.decodeUnknownOption(item);
const readRun = Schema.decodeUnknownOption(run);
const readSession = Schema.decodeUnknownOption(session);
const readThread = Schema.decodeUnknownOption(thread);

export interface ThreadView {
  /** Deleted in T3: nothing in it goes on. */
  readonly isDeleted: boolean;
  readonly items: ReadonlyMap<string, Item>;
  readonly runs: ReadonlyMap<string, Run>;
  /** The agent and model the thread goes on with. */
  readonly model: ModelChoice | undefined;
  /** Whether the agent takes a message into the run it is working on. */
  readonly steers: boolean;
  readonly title: string;
}

type Sent = Parameters<typeof readChange>[0];

const steersIn = (sent: Sent, before: boolean) =>
  Option.match(readSession(sent), {
    onNone: () => before,
    onSome: ({ capabilities }) => capabilities.turns.supportsActiveSteering,
  });

/** `view` after T3 sent `sent`; undefined until its snapshot came. */
export const applyChange = (
  view: ThreadView | undefined,
  sent: Sent
): ThreadView | undefined => {
  const read = Option.getOrUndefined(readChange(sent));
  if (read === undefined) {
    return view;
  }
  if ("projection" in read) {
    const {
      providerSessions,
      runs,
      thread: about,
      turnItems,
    } = read.projection;
    const items = turnItems.flatMap((one) => Option.toArray(readItem(one)));
    return {
      isDeleted: (about.deletedAt ?? null) !== null,
      items: new Map(items.map((one) => [one.id, one])),
      model: about.modelSelection,
      runs: new Map(runs.map((one) => [one.id, one])),
      // The last session is the one that answers now.
      steers: steersIn(providerSessions.at(-1), false),
      title: about.title.slice(0, LONGEST_TITLE),
    };
  }
  if (view === undefined || !("event" in read)) {
    return view;
  }
  const { payload, type } = read.event;
  if (type === "turn-item.updated") {
    return Option.match(readItem(payload), {
      onNone: () => view,
      onSome: (one) => ({
        ...view,
        items: new Map(view.items).set(one.id, one),
      }),
    });
  }
  if (type === "run.created" || type === "run.updated") {
    return Option.match(readRun(payload), {
      onNone: () => view,
      onSome: (one) => ({ ...view, runs: new Map(view.runs).set(one.id, one) }),
    });
  }
  if (type.startsWith("provider-session.")) {
    return { ...view, steers: steersIn(payload, view.steers) };
  }
  if (type.startsWith("thread.")) {
    return Option.match(readThread(payload), {
      onNone: () => view,
      onSome: ({ deletedAt, modelSelection, title }) => ({
        ...view,
        isDeleted: (deletedAt ?? null) !== null,
        model: modelSelection ?? view.model,
        title: title.slice(0, LONGEST_TITLE),
      }),
    });
  }
  return view;
};

const WORKING = new Set(["preparing", "running", "starting", "waiting"]);

export const isWorking = ({ status }: Run) => WORKING.has(status);
export const isWaitingBehind = ({ status }: Run) => status === "queued";

/** The run a message belongs to: the one it started, or the one it was taken into. */
export const runOfMessage = (view: ThreadView, messageId: string) => {
  const started = [...view.runs.values()].find(
    ({ userMessageId }) => userMessageId === messageId
  );
  if (started !== undefined) {
    return started;
  }
  const taken = [...view.items.values()].find(
    (one) => one.type === "user_message" && one.messageId === messageId
  );
  return taken?.runId === undefined || taken.runId === null
    ? undefined
    : view.runs.get(taken.runId);
};

/** The run the agent works on now. */
export const workingRun = (view: ThreadView) =>
  [...view.runs.values()].find(isWorking);

/** Everything in the thread, in T3's order. */
export const inOrder = (view: ThreadView) =>
  [...view.items.values()].toSorted(
    (one, other) => one.ordinal - other.ordinal
  );
