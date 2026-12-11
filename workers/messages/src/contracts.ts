// The hub's functions: one door to a person's chats on every network. Ids it gives out carry
// their backend (`beeper:!room:beeper.com`), so any of them routes without a lookup. Callers
// import this file (`import { send } from "messages/contracts"`).
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";

import {
  Account,
  BackendName,
  BadId,
  BackendUnavailable,
  Chat,
  Message,
  MessageEvent,
  NoSuchBackend,
  NotSupported,
  NotWhatWasShown,
  Refused,
  said,
  TooFast,
  AwaitingPersonAllow,
} from "./model.ts";
import * as op from "./operations.ts";

export {
  BackendUnavailable,
  BadId,
  NoSuchBackend,
  NotSupported,
  NotWhatWasShown,
  Refused,
  TooFast,
  AwaitingPersonAllow,
} from "./model.ts";

/** What any hub function can fail with. */
export const Failure = Schema.Union([
  NotSupported,
  BackendUnavailable,
  Refused,
  NoSuchBackend,
  BadId,
  NotWhatWasShown,
  TooFast,
  AwaitingPersonAllow,
  CallFailed,
]);

/**
 * What a write shows the person who approves it, besides its text: who it goes to and on which
 * network. The hub checks both against the chat before anything is sent, so what was approved
 * is what happens.
 */
export const Shown = {
  network: said(
    "The network, as chats::list shows it (WhatsApp, Signal…). Checked before anything is sent."
  ),
  to: said(
    "Who it goes to: the chat's title as chats::list shows it. Checked before anything is sent."
  ),
};
const shown = <F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ ...fields, ...Shown });
const onNetwork = <F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ ...fields, network: Shown.network });

const write = { guard: { facts: () => ({ effect: "write" as const }) } };
const read = { readOnly: true };

/** A backend that could not answer a call that asked all of them; the others' answers stand. */
const Unanswered = Schema.Array(
  Schema.Struct({
    backend: Schema.String,
    cursor: Schema.optionalKey(
      said("Pass as cursor to ask this backend again where it was.")
    ),
    reason: Schema.String,
  })
).annotate({
  description:
    "Backends that could not answer, and why; the rest is what the others said. has_more says nothing about these.",
});

export const backendsList = defineFunction({
  ...read,
  description:
    "The backends running behind messages, such as beeper, each with the networks its accounts are on.",
  error: Failure,
  id: "messages::backends::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    backends: Schema.Array(
      Schema.Struct({
        backend: BackendName,
        networks: Schema.Array(Schema.String),
      })
    ),
    unanswered: Unanswered,
  }),
});

export const accountsList = defineFunction({
  ...read,
  description:
    "Every chat account the person has, on every network and backend, with whether it works. Start here: the other functions take these ids.",
  error: Failure,
  id: "messages::accounts::list",
  input: op.AccountsListInput,
  output: Schema.Struct({
    accounts: Schema.Array(Account),
    unanswered: Unanswered,
  }),
});

export const chatsList = defineFunction({
  ...read,
  description:
    "The person's chats, newest activity first: every account's unless one is named. Filters by inbox, unread, kind and words in the title or participants.",
  error: Failure,
  id: "messages::chats::list",
  input: op.ChatsListInput,
  output: Schema.Struct({
    ...op.ChatsListOutput.fields,
    unanswered: Unanswered,
  }),
});

export const chatsGet = defineFunction({
  ...read,
  description: "One chat with its participants, read state and settings.",
  error: Failure,
  id: "messages::chats::get",
  input: op.ChatInput,
  output: Schema.Struct({ chat: Chat }),
});

/** A chat the person named as their own, as the backend shows it. */
const OwnChat = Schema.Struct({
  alone: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether the chat holds nobody but the account now, as its backend reports it. A plain text reaches it without an allow only while this is true.",
    })
  ),
  chat: said("The chat's id."),
  network: Schema.String,
  title: Schema.String,
});

export const chatsOwn = defineFunction({
  ...read,
  description:
    "The chats named as the person's own (MESSAGES_OWN_CHATS in the hub's environment, set by whoever runs the engine): where notify::send delivers, and where a plain text needs no recorded allow while the chat holds nobody else.",
  error: Failure,
  id: "messages::chats::own",
  input: Schema.Struct({}),
  output: Schema.Struct({ chats: Schema.Array(OwnChat) }),
});

export const chatsOwnCandidates = defineFunction({
  ...read,
  description:
    "Chats that look like the person's own (a direct chat with nobody but the account itself), for the person to name. Looking like it decides nothing.",
  error: Failure,
  id: "messages::chats::own-candidates",
  input: Schema.Struct({}),
  output: Schema.Struct({
    chats: Schema.Array(OwnChat),
    unanswered: Unanswered,
  }),
});

export const chatsStart = defineFunction({
  ...write,
  description:
    "Opens a direct chat with someone on one account, by id, phone, email or username, and sends a first message if given. Finds the existing chat when there is one.",
  error: Failure,
  id: "messages::chats::start",
  input: onNetwork(op.ChatsStartInput.fields),
  output: op.ChatsStartOutput,
});

export const chatsUpdate = defineFunction({
  ...write,
  description:
    "Archives or unarchives, mutes, pins or marks a chat low priority; renames a group, sets its description, or makes messages disappear.",
  error: Failure,
  id: "messages::chats::update",
  input: shown(op.ChatsUpdateInput.fields),
  output: op.Done,
});

export const markRead = defineFunction({
  ...write,
  description:
    "Marks a chat read, up to a message if given; the network may tell the others it was read.",
  error: Failure,
  id: "messages::chats::mark-read",
  input: shown(op.MarkReadInput.fields),
  output: op.Done,
});

export const markUnread = defineFunction({
  ...write,
  description: "Marks a chat unread, for the person to come back to.",
  error: Failure,
  id: "messages::chats::mark-unread",
  input: shown(op.ChatInput.fields),
  output: op.Done,
});

export const list = defineFunction({
  ...read,
  description:
    "A chat's messages, newest first, and the cursors to page further back or forward.",
  error: Failure,
  id: "messages::list",
  input: op.ListInput,
  output: op.MessagesPage,
});

export const search = defineFunction({
  ...read,
  description:
    "Searches messages on every account, or one account or chat: by words, sender, time and media.",
  error: Failure,
  id: "messages::search",
  input: op.SearchInput,
  output: Schema.Struct({ ...op.SearchPage.fields, unanswered: Unanswered }),
});

export const get = defineFunction({
  ...read,
  description:
    "One message, also a pending one that send returned, to see whether it went out.",
  error: Failure,
  id: "messages::get",
  input: op.MessageInput,
  output: Schema.Struct({ message: Message }),
});

export const send = defineFunction({
  ...write,
  description:
    "Sends a message as the person: text, a file with a caption, or a reply to a message. It is sent once; when the answer is lost, check with messages::get before sending again.",
  error: Failure,
  id: "messages::send",
  input: shown(op.SendInput.fields),
  output: op.SendOutput,
});

export const edit = defineFunction({
  ...write,
  description:
    "Changes the text of a message the person sent, where the network allows it.",
  error: Failure,
  id: "messages::edit",
  input: shown(op.EditInput.fields),
  output: op.Done,
});

export const remove = defineFunction({
  ...write,
  description:
    "Deletes a message the person sent, for everyone where the network allows it, else only their copy.",
  error: Failure,
  id: "messages::delete",
  input: shown(op.DeleteInput.fields),
  output: op.Done,
});

export const react = defineFunction({
  ...write,
  description:
    "Reacts to a message with an emoji, or takes the person's reaction away.",
  error: Failure,
  id: "messages::react",
  input: shown(op.ReactInput.fields),
  output: op.Done,
});

export const attachmentsGet = defineFunction({
  ...read,
  description:
    "The bytes of a photo, voice note or file someone sent, base64, with its type and name.",
  error: Failure,
  id: "messages::attachments::get",
  input: op.AttachmentInput,
  output: op.AttachmentOutput,
});

export const peopleSearch = defineFunction({
  ...read,
  description:
    "Finds people one account can message, by name, handle, phone or email: what chats::start takes.",
  error: Failure,
  id: "messages::people::search",
  input: op.PeopleSearchInput,
  output: op.PeopleSearchOutput,
});

export const chatsCreate = defineFunction({
  ...write,
  description:
    "Creates a group on one account with the people named, and sends a first message if given.",
  error: Failure,
  id: "messages::chats::create",
  input: onNetwork(op.ChatsCreateInput.fields),
  output: op.ChatsCreateOutput,
});

export const chatsMembers = defineFunction({
  ...write,
  description: "Adds people to a group or removes them.",
  error: Failure,
  id: "messages::chats::members",
  input: shown(op.MembersInput.fields),
  output: op.Done,
});

export const chatsLeave = defineFunction({
  ...write,
  description: "Leaves a group.",
  error: Failure,
  id: "messages::chats::leave",
  input: shown(op.ChatInput.fields),
  output: op.Done,
});

export const peopleBlock = defineFunction({
  ...write,
  description: "Blocks or unblocks someone on one account.",
  error: Failure,
  id: "messages::people::block",
  input: onNetwork(op.BlockInput.fields),
  output: op.Done,
});

export const typing = defineFunction({
  ...write,
  description:
    "Shows the others in a chat that the person is typing, or stops.",
  error: Failure,
  id: "messages::typing",
  input: shown(op.TypingInput.fields),
  output: op.Done,
});

export const pin = defineFunction({
  ...write,
  description: "Pins a message in a chat, or unpins it.",
  error: Failure,
  id: "messages::pin",
  input: shown(op.PinInput.fields),
  output: op.Done,
});

export const pollsCreate = defineFunction({
  ...write,
  description: "Starts a poll in a chat.",
  error: Failure,
  id: "messages::polls::create",
  input: shown(op.PollInput.fields),
  output: op.Done,
});

export const profileUpdate = defineFunction({
  ...write,
  description:
    "Changes the person's own name, about line or photo on one account.",
  error: Failure,
  id: "messages::profile::update",
  input: onNetwork(op.ProfileInput.fields),
  output: op.Done,
});

export const callsStart = defineFunction({
  ...write,
  description: "Starts a voice or video call in a chat.",
  error: Failure,
  id: "messages::calls::start",
  input: shown(op.CallInput.fields),
  output: op.Done,
});

export const storiesPost = defineFunction({
  ...write,
  description: "Posts a story or status on one account.",
  error: Failure,
  id: "messages::stories::post",
  input: onNetwork(op.StoryInput.fields),
  output: op.Done,
});

/**
 * The event: a message arrived, changed or went away, on any account. Observe it and filter on
 * `input.kind`, `input.backend`, `input.account` or `input.message.from_me`.
 */
export const onMessage = defineFunction({
  description:
    "Called by messages when a message arrives, is edited or deleted on any account. Observe it, filtering on input.kind or input.account. Only messages calls it.",
  id: "messages::on-message",
  input: MessageEvent,
  output: MessageEvent,
  private: true,
});

const { backend: _backend, ...eventFields } = MessageEvent.fields;
/** An event as a backend hands it over: the network's ids, no backend. */
export const BackendEvent = Schema.Struct(eventFields);

/**
 * How a backend hands the hub what happened: the hub puts the backend in front of every id and
 * calls `messages::on-message` once per event.
 */
export const deliver = defineFunction({
  description:
    "A backend hands the hub new, edited or deleted messages, with its own ids; the hub calls messages::on-message for each. Only backends call it.",
  guard: {
    unguarded: "Called only by backends, to pass on what their network sent.",
  },
  id: "messages::backends::deliver",
  input: Schema.Struct({
    backend: BackendName,
    events: Schema.Array(BackendEvent),
  }),
  internal: true,
  output: Schema.Struct({ delivered: Schema.Int }),
});
