// What T3 Code's socket says, as far as this worker reads it. T3 owns these shapes
// (`packages/contracts/src/orchestrationV2.ts` in its repository, protocol 2). Each schema names
// only the fields used here, so a T3 that adds fields still decodes.
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

/** The protocol T3's socket is asked for; T3 answers 426 to a client that names another. */
export const PROTOCOL = 2;

export const modelChoice = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optionalKey(Schema.Unknown),
});
export type ModelChoice = typeof modelChoice.Type;

export const project = Schema.Struct({
  archivedAt: Schema.optional(Schema.NullOr(Schema.String)),
  defaultModelSelection: Schema.NullOr(modelChoice),
  id: Schema.String,
  title: Schema.String,
  workspaceRoot: Schema.String,
});
export type Project = typeof project.Type;

/** A question or permission the thread waits on, as T3's list of threads has it. */
export const Waiting = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
});

export const thread = Schema.Struct({
  activeRunId: Schema.NullOr(Schema.String),
  archivedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  deletedAt: Schema.NullOr(Schema.String),
  id: Schema.String,
  lastVisitedAt: Schema.optional(Schema.NullOr(Schema.String)),
  latestRunId: Schema.NullOr(Schema.String),
  lineage: Schema.Struct({
    relationshipToParent: Schema.NullOr(Schema.String),
    sideChat: Schema.optional(Schema.Boolean),
    workflowStep: Schema.optional(Schema.Boolean),
  }),
  modelSelection: modelChoice,
  pendingRuntimeRequest: Schema.NullOr(Waiting),
  projectId: Schema.String,
  settledAt: Schema.NullOr(Schema.String),
  settledOverride: Schema.NullOr(Schema.String),
  status: Schema.String,
  title: Schema.String,
  updatedAt: Schema.String,
  worktreePath: Schema.NullOr(Schema.String),
});
export type Thread = typeof thread.Type;

const Location = Schema.Literals(["active", "archive"]);

/** One item of the list of projects and threads, which T3 sends whole first and then as it changes. */
export const listItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    // Present on a refresh of these folders' projects only: its thread lists are empty, not the
    // truth (T3's ShellStream.ts, `enrichmentSnapshotItem`).
    resolvedRepositoryIdentityRoots: Schema.optionalKey(
      Schema.Array(Schema.String)
    ),
    snapshot: Schema.Struct({
      // Read one by one (`link.ts`): a row T3 has changed must not hide all the others.
      projects: Schema.Array(Schema.Unknown),
      threads: Schema.Array(Schema.Unknown),
    }),
  }),
  Schema.Struct({ kind: Schema.Literal("synchronized") }),
  Schema.Struct({ kind: Schema.Literal("project.updated"), project }),
  Schema.Struct({
    kind: Schema.Literal("project.removed"),
    projectId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread.updated"),
    location: Location,
    thread,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread.removed"),
    location: Location,
    threadId: Schema.String,
  }),
]);
type SentItem = typeof listItem.Type;

/** Every project and every thread that is not archived. */
export interface WholeList {
  readonly kind: "whole";
  readonly projects: readonly Project[];
  readonly threads: readonly Thread[];
}

/** Some projects, read again by T3; nothing about threads. */
export interface SomeProjects {
  readonly kind: "projects";
  readonly projects: readonly Project[];
}

export type ListItem =
  | Exclude<SentItem, { readonly kind: "snapshot" }>
  | SomeProjects
  | WholeList;

/** What T3 answers a call it refuses: a tag and, for a person, a message. */
const Refusal = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optional(Schema.String),
});

const Launched = Schema.Struct({
  resumed: Schema.Boolean,
  threadId: Schema.String,
});
const Dispatched = Schema.Struct({ sequence: Schema.Int });

const workspaceStrategy = Schema.Union([
  Schema.Struct({ type: Schema.Literal("root") }),
  Schema.Struct({ baseRef: Schema.String, type: Schema.Literal("worktree") }),
]);

/** A new thread with its first message. */
export const launchRequest = Schema.Struct({
  commandId: Schema.String,
  generateTitle: Schema.Boolean,
  initialMessage: Schema.Struct({
    attachments: Schema.Tuple([]),
    messageId: Schema.String,
    text: Schema.String,
  }),
  interactionMode: Schema.Literal("default"),
  modelSelection: modelChoice,
  projectId: Schema.String,
  runtimeMode: Schema.Literal("full-access"),
  threadId: Schema.String,
  title: Schema.String,
  workspaceStrategy,
});
export type LaunchRequest = typeof launchRequest.Type;

const onThread = { commandId: Schema.String, threadId: Schema.String };

/** What can be done with a thread. T3 answers a repeated `commandId` as it did the first time. */
export const command = Schema.Union([
  // T3 steers the run under way with it, or starts one after it, as its agent can.
  Schema.Struct({
    ...onThread,
    attachments: Schema.Tuple([]),
    createdBy: Schema.Literal("user"),
    // A person wrote it in a window of theirs, as in T3's own: what a Stop held back goes on too.
    creationSource: Schema.Literal("web"),
    deliveryIntent: Schema.Literal("auto"),
    dispatchMode: Schema.Struct({ type: Schema.Literal("start_immediately") }),
    messageId: Schema.String,
    // Left out, the thread goes on with the agent and model it has.
    modelSelection: Schema.optionalKey(modelChoice),
    text: Schema.String,
    type: Schema.Literal("message.dispatch"),
  }),
  // As T3's own Stop does it: what waits behind the run stays waiting.
  Schema.Struct({
    ...onThread,
    holdQueue: Schema.Literal(true),
    runId: Schema.String,
    type: Schema.Literal("run.interrupt"),
  }),
  // Back into T3's list; T3 takes no message for an archived thread.
  Schema.Struct({ ...onThread, type: Schema.Literal("thread.unarchive") }),
  // Takes back a message that waits behind a run.
  Schema.Struct({
    ...onThread,
    runId: Schema.String,
    type: Schema.Literal("queued-run.cancel"),
  }),
  Schema.Struct({
    ...onThread,
    requestId: Schema.String,
    type: Schema.Literal("thread.user-input.dismiss"),
  }),
  Schema.Struct({
    ...onThread,
    // By question id: a choice, several, or the person's own words.
    answers: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.Union([Schema.String, Schema.Array(Schema.String)])
      )
    ),
    // For a permission instead of a question.
    decision: Schema.optionalKey(Schema.Literals(["accept", "decline"])),
    requestId: Schema.String,
    type: Schema.Literal("runtime-request.respond"),
  }),
]);
export type Command = typeof command.Type;

const serverConfig = Schema.Struct({
  providers: Schema.Array(
    Schema.Struct({
      displayName: Schema.optional(Schema.String),
      enabled: Schema.Boolean,
      instanceId: Schema.String,
      models: Schema.Array(
        Schema.Struct({
          isDefault: Schema.optional(Schema.Boolean),
          name: Schema.String,
          slug: Schema.String,
        })
      ),
      status: Schema.String,
    })
  ),
});
export type ServerConfig = typeof serverConfig.Type;

/** The calls this worker makes. Stream items stay unread here: `link.ts` reads each on its own. */
export const T3Calls = RpcGroup.make(
  Rpc.make("server.getConfig", {
    error: Refusal,
    payload: {},
    success: serverConfig,
  }),
  Rpc.make("orchestration.subscribeShell", {
    error: Refusal,
    payload: { requestCompletionMarker: Schema.Boolean },
    stream: true,
    success: Schema.Unknown,
  }),
  Rpc.make("orchestration.subscribeThread", {
    error: Refusal,
    payload: {
      // A long thread comes as its latest part, not whole.
      acceptBoundedSnapshot: Schema.Boolean,
      requestCompletionMarker: Schema.Boolean,
      threadId: Schema.String,
    },
    stream: true,
    success: Schema.Unknown,
  }),
  Rpc.make("orchestration.launchThread", {
    error: Refusal,
    payload: launchRequest,
    success: Launched,
  }),
  Rpc.make("orchestration.dispatchCommand", {
    error: Refusal,
    payload: command,
    success: Dispatched,
  })
);
