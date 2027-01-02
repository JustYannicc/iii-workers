import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

export class InboxError extends Schema.TaggedError<InboxError>()("InboxError", {
  reason: Schema.Literals([
    "forbidden",
    "invalid",
    "closed",
    "expired",
    "missing",
    "conflict",
    "unavailable",
    "external",
  ]),
}) {
  override get message() {
    return `Inbox request failed (${this.reason})`;
  }
}

export const Prompt = Schema.Struct({
  label: Schema.String,
  choices: Schema.Array(Schema.String),
  multiple: Schema.Boolean,
  freeText: Schema.Boolean,
});
export const ReplySchema = Schema.Struct({
  choices: Schema.Array(Schema.String),
  text: Schema.optionalKey(Schema.String),
});
export type Reply = typeof ReplySchema.Type;
export const ItemSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["question", "agent", "approval", "external"]),
  title: Schema.String,
  body: Schema.String,
  asker: Schema.String,
  sessionId: Schema.optionalKey(Schema.String),
  raisedAt: Schema.Int,
  expiresAt: Schema.optionalKey(Schema.Int),
  prompts: Schema.Array(Prompt),
  functionId: Schema.optionalKey(Schema.String),
  functionCallId: Schema.optionalKey(Schema.String),
  namespace: Schema.optionalKey(Schema.String),
  /** A held call that did not come from a chat of iii's own agent. */
  outsideChat: Schema.optionalKey(Schema.Boolean),
  reason: Schema.optionalKey(Schema.String),
  status: Schema.Literals(["open", "answered", "expired"]),
  replies: Schema.optionalKey(Schema.Array(ReplySchema)),
});
export type Item = typeof ItemSchema.Type;
export const AnswerSchema = Schema.Struct({
  id: Schema.String,
  replies: Schema.Array(ReplySchema),
});
export type Answer = typeof AnswerSchema.Type;
export const list = defineFunction({
  title: "List questions",
  callerBound: true,
  id: "inbox::list",
  description:
    "List your own questions. Only authorized queue readers can request all workers and sessions. The console page gets what waits in chats.",
  input: Schema.Struct({
    scope: Schema.optionalKey(Schema.Literals(["own", "all"])),
    includeClosed: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({
    items: Schema.Array(ItemSchema),
    /** Questions from automations are left out: the caller is the console page, without a grant. */
    onlyChats: Schema.optionalKey(Schema.Boolean),
    stockAvailable: Schema.Boolean,
  }),
  error: InboxError,
  readOnly: true,
});
const Count = Schema.Int;
/** Whether notices reach the person's device, in numbers alone. */
export const PhoneStateSchema = Schema.Union([
  /** None is set up: notices go to a chat. */
  Schema.Struct({ state: Schema.Literal("off") }),
  Schema.Struct({ state: Schema.Literal("unavailable") }),
  Schema.Struct({
    state: Schema.Literal("read"),
    pending: Count,
    retrying: Count,
    unknown: Count,
    expired: Count,
    storageFailure: Schema.Boolean,
  }),
]);
export type PhoneState = typeof PhoneStateSchema.Type;
export const NoticeSchema = Schema.Struct({
  at: Schema.Int,
  body: Schema.String,
  details: Schema.optionalKey(Schema.String),
  device: Schema.Literals(["sent", "waiting", "unsure", "failed"]),
  from: Schema.String,
  id: Schema.String,
  links: Schema.Array(
    Schema.Struct({ label: Schema.String, link: Schema.String })
  ),
  title: Schema.String,
});
export type Notice = typeof NoticeSchema.Type;
export const notices = defineFunction({
  callers: "app",
  visibility: ["app"],
  id: "inbox::notices",
  description:
    "For the console page: what iii's workers told the person and that is not over, and whether it reached their device.",
  input: Schema.Struct({}),
  output: Schema.Struct({
    /** Newest first; none when notify could not be asked. */
    notices: Schema.optionalKey(Schema.Array(NoticeSchema)),
    /** How many older ones are not among them. */
    leftOut: Schema.Int,
    phone: PhoneStateSchema,
  }),
  error: InboxError,
  readOnly: true,
});
export const answer = defineFunction({
  id: "inbox::answer",
  description: "Answer an open question once. Cannot release a call.",
  callers: "app",
  visibility: ["app"],
  input: takesOnly(AnswerSchema),
  output: ItemSchema,
  error: InboxError,
  onBehalf: "nobody_else",
});

export const ask = defineFunction({
  title: "Ask the person a question",
  callerBound: true,
  id: "inbox::raise",
  description:
    "Ask a question once per worker and request id. Omit choices for a written reply. A deadline is Unix milliseconds.",
  input: takesOnly(
    Schema.Struct({
      requestId: Schema.String.annotate({
        description:
          "Stable question key within the asking worker. Reuse it on retries, even after a restart.",
      }),
      title: Schema.String,
      body: Schema.optionalKey(Schema.String),
      choices: Schema.optionalKey(Schema.Array(Schema.String)),
      expiresAt: Schema.optionalKey(Schema.Int),
    })
  ),
  output: ItemSchema,
  error: InboxError,
  onBehalf: "nobody_else",
});
export type Question = typeof ask.input.Type;

const Key = Schema.Struct({ id: Schema.String });
export const get = defineFunction({
  title: "Read a question and its answer",
  callerBound: true,
  id: "inbox::get",
  description: "Read a saved automation question and its outcome by id.",
  input: Key,
  output: ItemSchema,
  error: InboxError,
  readOnly: true,
});
export const take = defineFunction({
  title: "Take the answer to a question",
  callerBound: true,
  id: "inbox::take",
  description:
    "Claim a saved outcome once, as the worker that asked. A repeated claim is refused.",
  input: takesOnly(Key),
  output: ItemSchema,
  error: InboxError,
  onBehalf: "nobody_else",
});

/** Fails as "missing" when nothing waits under these ids for such a click, and as "closed" without a page. */
export const decideLink = defineFunction({
  callerBound: true,
  id: "inbox::decide-link",
  description:
    "For page-calls alone: the address where the person decides one call that their own click on a page of iii's is waiting on. It decides nothing.",
  input: Schema.Struct({
    function_call_id: Schema.String,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    url: Schema.String.annotate({
      description: "Opens the decision page, which asks for a passkey first.",
    }),
  }),
  internal: true,
  error: InboxError,
  onBehalf: "nobody_else",
});

const Change = Schema.Struct({ id: Schema.String, event_id: Schema.String });
export const raised = defineFunction({
  id: "inbox::on-raised",
  description: "A question was saved. Observe and read it by id.",
  input: Change,
  output: Change,
  private: true,
});
export const settled = defineFunction({
  id: "inbox::on-settled",
  description:
    "A question was answered or expired. Observe and read the saved outcome by id.",
  input: Change,
  output: Change,
  private: true,
});

export const refresh = defineFunction({
  callerBound: true,
  id: "inbox::refresh",
  description:
    "Reconcile notifications with the harness after its waiting items change.",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
  internal: true,
  error: InboxError,
  onBehalf: "nobody_else",
});
