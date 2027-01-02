import { Id } from "connect/service";
import { Schema } from "effect";
import { defineWatch } from "iii-effect-adapters/watch-contract";
import { takesOnly } from "person-approval/line";

import { service } from "./service.ts";

const WatchedThread = Schema.Struct({
  account: service.account,
  thread_id: Id.annotate({ description: "The Gmail conversation id." }),
});
export type Thread = typeof WatchedThread.Type;

const ThreadState = Schema.Struct({
  account: Schema.String,
  answer_id: Schema.NullOr(Id).annotate({
    description: "The last new reply seen since the watch began.",
  }),
  gone_at: Schema.NullOr(Schema.String),
  message_ids: Schema.Array(Id),
  thread_id: Id,
});
export type Snapshot = typeof ThreadState.Type;

export const threadWatch = defineWatch({
  called: "a Gmail conversation",
  doneWhen: "gone",
  kinds:
    "answered (new mail from somebody else outside spam and trash), and at the end gone",
  prefix: "gmail::thread",
  readWith: "gmail::threads::read",
  snapshot: ThreadState,
  takesOnly,
  thing: WatchedThread,
});

export const {
  onEvent: threadEvent,
  unwatch: unwatchThread,
  watch: watchThread,
  watchLook: lookAtThreads,
  watchStatus: threadWatchStatus,
} = threadWatch;
