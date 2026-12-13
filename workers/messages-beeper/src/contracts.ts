// The backend's functions: every one messages calls, under messages-beeper::, internal; and what
// only Beeper does (reminders on a chat), which a person calls directly with the chat's id as
// messages gave it.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { BackendFailure, backendContracts } from "messages/backend";

const backend = backendContracts("beeper");

export const {
  accounts,
  admins,
  arrange,
  attachment,
  block,
  call,
  chat,
  chats,
  create,
  edit,
  forward,
  get,
  leave,
  list,
  location,
  markRead,
  markUnread,
  members,
  people,
  pin,
  poll,
  profile,
  react,
  report,
  search,
  send,
  start,
  story,
  typing,
  update,
} = backend;
export const remove = backend.delete;

// What approval-gate shows the person for a held write that sends, from the layer's line.
export const {
  describeAdmins,
  describeBlock,
  describeCall,
  describeCreate,
  describeDelete,
  describeEdit,
  describeForward,
  describeLeave,
  describeLocation,
  describeMarkRead,
  describeMembers,
  describePin,
  describePoll,
  describeProfile,
  describeReact,
  describeReport,
  describeSend,
  describeStart,
  describeStory,
  describeTyping,
  describeUpdate,
} = backend;

const ChatId = Schema.String.annotate({
  description: "The chat, as messages::chats::list gave it (beeper:…).",
});

export const remind = defineFunction({
  description:
    "Sets a Beeper reminder on a chat: Beeper brings it back to the top of the inbox at that time, optionally only if nobody has written since.",
  error: BackendFailure,
  guard: { facts: () => ({ effect: "write" as const }) },
  id: "messages-beeper::reminders::set",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    at: Schema.String.annotate({
      description: "When, ISO 8601 with its offset.",
    }),
    chat: ChatId,
    dismiss_on_reply: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "true drops the reminder when someone writes in the chat before then.",
      })
    ),
  }),
  output: Schema.Struct({ done: Schema.Literal(true) }),
});

export const unremind = defineFunction({
  description: "Clears the Beeper reminder on a chat.",
  error: BackendFailure,
  guard: { facts: () => ({ effect: "write" as const }) },
  id: "messages-beeper::reminders::clear",
  onBehalf: "nobody_else",
  input: Schema.Struct({ chat: ChatId }),
  output: Schema.Struct({ done: Schema.Literal(true) }),
});

/** How a look ended when it did not take, raise and record everything. */
export const LookCode = Schema.Literals([
  "state_unavailable",
  "record_unreadable",
  "record_failed",
  "record_conflict",
  "not_raised",
  "gave_up",
  "full",
  "cut_short",
]).annotate({
  description:
    "state_unavailable: iii's state could not be read, so nothing was taken or raised; record_unreadable: the record is not one this worker wrote, so a new one starts from now and nothing that arrived before is raised; record_failed: a write of the record failed, so the look ended there: what it claimed keeps its try, and the next look carries on from the record as stored; record_conflict: another copy wrote the record first, so the look ended without raising more, and the next look carries on; not_raised: the engine did not take an event, which stays waiting with its try given back; gave_up: events tried raiseAttempts times without the engine taking them are raised no more (given_up); full: mostWaiting messages already wait, so newer ones stay in Beeper until there is room; cut_short: a stretch of messages all sent at the same moment was larger than one look reads, and what it did not read was skipped.",
});

/** One look for new messages; the worker calls it itself every few seconds. */
export const look = defineFunction({
  description:
    "Looks once for messages that arrived since the last look, records them in iii's state and hands each to the messages hub, which raises messages::on-message. The worker calls it itself on a timer. Each event is raised at least once.",
  error: BackendFailure,
  guard: {
    unguarded:
      "Called only by this worker's own timer; it reads, records and hands on what arrived.",
  },
  id: "messages-beeper::events::look",
  input: Schema.Struct({}),
  internal: true,
  // It records what arrived in this worker's own state and hands it to the hub: nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    codes: Schema.Array(LookCode).annotate({
      description:
        "Why the look did not end with everything done; empty when it did.",
    }),
    first: Schema.Boolean.annotate({
      description:
        "True for the first look: what was there is the starting point, and nothing was raised.",
    }),
    given_up: Schema.Array(Schema.String).annotate({
      description: "The event_id of each event this look gave up.",
    }),
    new: Schema.Int.annotate({ description: "Messages this look took." }),
    raised: Schema.Int.annotate({ description: "Events the engine took." }),
    waiting: Schema.Int.annotate({
      description: "Events still waiting to be raised.",
    }),
  }),
});
