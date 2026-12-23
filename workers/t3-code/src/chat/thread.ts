// One thread as T3 sends it: a snapshot, then events. Only what the chat shows is read; an event
// or an item of a kind this worker does not know changes nothing.
import { Option, Schema } from "effect";

import { bounded, line, name, shortModel, time } from "../limits.ts";
import { modelChoice } from "../t3/wire.ts";
import type { ModelChoice } from "../t3/wire.ts";

const text = Schema.optional(Schema.String);

export const run = Schema.Struct({
  id: name,
  modelSelection: Schema.optional(modelChoice),
  ordinal: Schema.Int,
  /** It waits because the run before it was stopped: only a person sends it on. */
  queueHeld: Schema.optional(Schema.Boolean),
  /** When somebody sent the message it begins with. */
  requestedAt: Schema.optional(Schema.String),
  /** The run T3 goes on with by itself after its own restart. */
  restartContinuationOfRunId: Schema.optional(Schema.String),
  status: Schema.String,
  userMessageId: name,
});
export type Run = typeof run.Type;

const base = {
  id: name,
  ordinal: Schema.Finite,
  /** Null for a step of T3's own, such as making the folder ready. */
  providerTurnId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(name),
  status: Schema.String,
  title: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
};

export const question = Schema.Struct({
  header: Schema.String,
  id: Schema.String,
  /** What T3 has filled in before the person writes. */
  initialAnswer: text,
  /** How many choices an answer has to have at least. */
  minSelections: Schema.optional(Schema.Int),
  multiSelect: Schema.optional(Schema.Boolean),
  options: Schema.Array(
    Schema.Struct({
      description: text,
      label: Schema.String,
      /** Shown beside the choice in T3, such as the code it stands for. */
      preview: text,
      value: text,
    })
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
    messageId: name,
    /** Set on a message a schedule of T3's wrote; T3 still calls its author the user. */
    scheduledTaskId: text,
    /** Set on a message another thread's agent wrote. */
    senderThreadId: text,
    text: Schema.String,
    type: Schema.Literal("user_message"),
  }),
  Schema.Struct({
    ...base,
    messageId: name,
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
    requestId: name,
    type: Schema.Literal("user_input_request"),
  }),
  Schema.Struct({
    ...base,
    requestId: name,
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
  createdBy: text,
  deletedAt: Schema.optional(Schema.NullOr(Schema.String)),
  lineage: Schema.optional(
    Schema.Struct({
      parentThreadId: Schema.optional(Schema.NullOr(name)),
      relationshipToParent: Schema.NullOr(Schema.String),
    })
  ),
  /** Set by T3 itself, for a thread another thread's agent started. */
  launchedFrom: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        /** Set when that thread is on another machine. */
        environmentId: Schema.optional(Schema.Unknown),
        threadId: name,
      })
    )
  ),
  modelSelection: Schema.optional(modelChoice),
  title: Schema.String,
});

/** The thread whose agent made this one, as a thread of its own or as a copy. */
const madeIn = ({ createdBy, launchedFrom, lineage }: typeof thread.Type) => {
  if ((launchedFrom ?? undefined) !== undefined) {
    return launchedFrom?.environmentId === undefined
      ? launchedFrom?.threadId
      : undefined;
  }
  return createdBy === "agent" && lineage?.relationshipToParent === "fork"
    ? (lineage.parentThreadId ?? undefined)
    : undefined;
};

const change = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    projection: Schema.Struct({
      providerSessions: Schema.Array(Schema.Unknown),
      runs: Schema.Array(Schema.Unknown),
      thread: Schema.Unknown,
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
const decodeItem = Schema.decodeUnknownOption(item);
const decodeRun = Schema.decodeUnknownOption(run);
const decodeThread = Schema.decodeUnknownOption(thread);
const readSession = Schema.decodeUnknownOption(session);

export interface ThreadView {
  /** The thread whose agent made this one, when T3 says it of the thread. */
  readonly madeIn: string | undefined;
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

const readItem = (sent: Sent) =>
  decodeItem(bounded(sent)).pipe(
    Option.map((one): Item => ({
      ...one,
      status: line(one.status),
      updatedAt: time(one.updatedAt),
    }))
  );
const readRun = (sent: Sent) =>
  decodeRun(bounded(sent)).pipe(
    Option.map((one): Run => ({
      ...one,
      modelSelection: shortModel(one.modelSelection),
      status: line(one.status),
    }))
  );
const readThread = (sent: Sent) =>
  decodeThread(bounded(sent)).pipe(
    Option.map((one) => ({
      isDeleted: (one.deletedAt ?? null) !== null,
      madeIn: madeIn(one),
      model: shortModel(one.modelSelection),
      title: line(one.title),
    }))
  );

/** The most runs, and characters of its parts, that are kept of a thread: T3 sends about 1 MB. */
const MOST_RUNS = 5000;
const MOST_WORDS = 4_000_000;

const sizes = new WeakMap<Item, number>();
const sizeOf = (one: Item) => {
  const known = sizes.get(one) ?? JSON.stringify(one).length;
  sizes.set(one, known);
  return known;
};

/** `items` without the oldest while they are too much. What is dropped stays in the chat. */
const latest = (items: ReadonlyMap<string, Item>) => {
  let size = 0;
  for (const one of items.values()) {
    size += sizeOf(one);
  }
  if (size <= MOST_WORDS) {
    return items;
  }
  const kept = new Map(items);
  for (const [id, one] of items) {
    if (size <= MOST_WORDS) {
      break;
    }
    kept.delete(id);
    size -= sizeOf(one);
  }
  return kept;
};

const withRun = (runs: ReadonlyMap<string, Run>, one: Run) => {
  const all = new Map(runs).set(one.id, one);
  if (all.size > MOST_RUNS) {
    const [oldest] = all.keys();
    all.delete(oldest ?? "");
  }
  return all;
};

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
    const known = Option.getOrUndefined(readThread(about));
    if (known === undefined) {
      return view;
    }
    const items = turnItems.flatMap((one) => Option.toArray(readItem(one)));
    const ran = runs
      .slice(-MOST_RUNS)
      .flatMap((one) => Option.toArray(readRun(one)));
    return {
      ...known,
      items: latest(new Map(items.map((one) => [one.id, one]))),
      runs: new Map(ran.map((one) => [one.id, one])),
      // The last session is the one that answers now.
      steers: steersIn(providerSessions.at(-1), false),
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
        items: latest(new Map(view.items).set(one.id, one)),
      }),
    });
  }
  if (type === "run.created" || type === "run.updated") {
    return Option.match(readRun(payload), {
      onNone: () => view,
      onSome: (one) => ({ ...view, runs: withRun(view.runs, one) }),
    });
  }
  if (type.startsWith("provider-session.")) {
    return { ...view, steers: steersIn(payload, view.steers) };
  }
  if (type.startsWith("thread.")) {
    return Option.match(readThread(payload), {
      onNone: () => view,
      onSome: (known) => ({
        ...view,
        ...known,
        model: known.model ?? view.model,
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

const isName = Schema.is(name);

/** The thread whose agent began this one. A T3 from before `launchedFrom` says it in the first message. */
export const parentIn = (view: ThreadView) => {
  if (view.madeIn !== undefined) {
    return view.madeIn;
  }
  const first = [...view.runs.values()].find(({ ordinal }) => ordinal === 1);
  const message = [...view.items.values()].find(
    (one) =>
      one.type === "user_message" && one.messageId === first?.userMessageId
  );
  const sender =
    message?.type === "user_message" && message.createdBy === "agent"
      ? message.senderThreadId
      : undefined;
  return isName(sender) ? sender : undefined;
};

/** The run the agent works on now. */
export const workingRun = (view: ThreadView) =>
  [...view.runs.values()].find(isWorking);

/** Everything in the thread, in T3's order. */
export const inOrder = (view: ThreadView) =>
  [...view.items.values()].toSorted(
    (one, other) => one.ordinal - other.ordinal
  );
