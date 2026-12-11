// The backend's functions: every one messages calls, under messages-beeper::, internal; and what
// only Beeper does (reminders on a chat), which a person calls directly with the chat's id as
// messages gave it.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { BackendFailure, backendContracts } from "messages/backend";

const backend = backendContracts("beeper");

export const {
  accounts,
  attachment,
  block,
  call,
  chat,
  chats,
  create,
  edit,
  get,
  leave,
  list,
  markRead,
  markUnread,
  members,
  people,
  pin,
  poll,
  profile,
  react,
  search,
  send,
  start,
  story,
  typing,
  update,
} = backend;
export const remove = backend.delete;

const ChatId = Schema.String.annotate({
  description: "The chat, as messages::chats::list gave it (beeper:…).",
});

export const remind = defineFunction({
  description:
    "Sets a Beeper reminder on a chat: Beeper brings it back to the top of the inbox at that time, optionally only if nobody has written since.",
  error: BackendFailure,
  guard: { facts: () => ({ effect: "write" as const }) },
  id: "messages-beeper::reminders::set",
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
  input: Schema.Struct({ chat: ChatId }),
  output: Schema.Struct({ done: Schema.Literal(true) }),
});

/** One look for new messages; the worker calls it itself every few seconds. */
export const look = defineFunction({
  description:
    "Looks once for messages that arrived since the last look and hands them to messages::on-message. The worker calls it itself on a timer.",
  error: BackendFailure,
  guard: {
    unguarded:
      "Called only by this worker's own timer; it reads and hands on what arrived.",
  },
  id: "messages-beeper::events::look",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({ new: Schema.Int }),
  readOnly: true,
});
