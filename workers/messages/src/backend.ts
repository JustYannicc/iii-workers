// What a backend serves, and how it hands the hub what happened. A backend is a worker named
// `messages-<backend>` that serves every contract `backendContracts("<backend>")` makes, with the
// network's ids as they are; the hub finds it by its `messages-<backend>::accounts::list` and
// needs no change. Operations a network cannot do still answer, with `NotSupported`.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { BackendFailure, Chat, Message } from "./model.ts";
import * as op from "./operations.ts";

export {
  Account,
  AccountStatus,
  Attachment,
  AttachmentKind,
  BackendFailure,
  BackendName,
  BackendUnavailable,
  BadId,
  Chat,
  Direction,
  HistoryCursors,
  Message,
  MessageEvent,
  MessageKind,
  NoSuchBackend,
  NotRaised,
  notSupported,
  NotSupported,
  PageCursors,
  Person,
  Reaction,
  Refused,
  ROUTE_LEAD,
} from "./model.ts";

/** The worker that serves a backend. */
export const backendWorker = (backend: string) => `messages-${backend}`;

/** Every function a backend serves, under `messages-<backend>::`, internal: only the hub calls them. */
export const backendContracts = (backend: string) => {
  const prefix = backendWorker(backend);
  // Reads run without asking: only the hub calls them, and it has asked. Writes state that they
  // write, so with the guard on a direct call is decided by the rules like any other; the hub's
  // own calls pass when the rules count the messages worker as a caller they trust.
  const reads = {
    error: BackendFailure,
    guard: {
      unguarded: "Called only by the messages hub, which asks the rules first.",
    },
    internal: true,
    readOnly: true,
  } as const;
  const writes = {
    error: BackendFailure,
    guard: { facts: () => ({ effect: "write" as const }) },
    internal: true,
  };
  return {
    accounts: defineFunction({
      ...reads,
      description: `The accounts ${backend} reaches.`,
      id: `${prefix}::accounts::list`,
      input: op.AccountsListInput,
      output: op.AccountsListOutput,
    }),
    attachment: defineFunction({
      ...reads,
      description: `An attachment's bytes through ${backend}.`,
      id: `${prefix}::attachments::get`,
      input: op.AttachmentInput,
      output: op.AttachmentOutput,
    }),
    chat: defineFunction({
      ...reads,
      description: `One chat through ${backend}.`,
      id: `${prefix}::chats::get`,
      input: op.ChatInput,
      output: Schema.Struct({ chat: Chat }),
    }),
    chats: defineFunction({
      ...reads,
      description: `Chats through ${backend}.`,
      id: `${prefix}::chats::list`,
      input: op.ChatsListInput,
      output: op.ChatsListOutput,
    }),
    delete: defineFunction({
      ...writes,
      description: `Deletes a message through ${backend}.`,
      id: `${prefix}::delete`,
      input: op.DeleteInput,
      output: op.Done,
    }),
    edit: defineFunction({
      ...writes,
      description: `Edits a message through ${backend}.`,
      id: `${prefix}::edit`,
      input: op.EditInput,
      output: op.Done,
    }),
    get: defineFunction({
      ...reads,
      description: `One message through ${backend}.`,
      id: `${prefix}::get`,
      input: op.MessageInput,
      output: Schema.Struct({ message: Message }),
    }),
    list: defineFunction({
      ...reads,
      description: `A chat's messages through ${backend}.`,
      id: `${prefix}::list`,
      input: op.ListInput,
      output: op.MessagesPage,
    }),
    markRead: defineFunction({
      ...writes,
      description: `Marks a chat read through ${backend}.`,
      id: `${prefix}::chats::mark-read`,
      input: op.MarkReadInput,
      output: op.Done,
    }),
    markUnread: defineFunction({
      ...writes,
      description: `Marks a chat unread through ${backend}.`,
      id: `${prefix}::chats::mark-unread`,
      input: op.ChatInput,
      output: op.Done,
    }),
    people: defineFunction({
      ...reads,
      description: `People an account of ${backend} can reach.`,
      id: `${prefix}::people::search`,
      input: op.PeopleSearchInput,
      output: op.PeopleSearchOutput,
    }),
    react: defineFunction({
      ...writes,
      description: `Reacts to a message through ${backend}.`,
      id: `${prefix}::react`,
      input: op.ReactInput,
      output: op.Done,
    }),
    search: defineFunction({
      ...reads,
      description: `Searches messages through ${backend}.`,
      id: `${prefix}::search`,
      input: op.SearchInput,
      output: op.SearchPage,
    }),
    send: defineFunction({
      ...writes,
      description: `Sends a message through ${backend}.`,
      id: `${prefix}::send`,
      input: op.SendInput,
      output: op.SendOutput,
    }),
    start: defineFunction({
      ...writes,
      description: `Starts a chat through ${backend}.`,
      id: `${prefix}::chats::start`,
      input: op.ChatsStartInput,
      output: op.ChatsStartOutput,
    }),
    update: defineFunction({
      ...writes,
      description: `Archives, mutes, pins, renames or times out a chat through ${backend}.`,
      id: `${prefix}::chats::update`,
      input: op.ChatsUpdateInput,
      output: op.Done,
    }),
    block: defineFunction({
      ...writes,
      description: `Blocks or unblocks someone through ${backend}.`,
      id: `${prefix}::people::block`,
      input: op.BlockInput,
      output: op.Done,
    }),
    call: defineFunction({
      ...writes,
      description: `Starts a call through ${backend}.`,
      id: `${prefix}::calls::start`,
      input: op.CallInput,
      output: op.Done,
    }),
    create: defineFunction({
      ...writes,
      description: `Creates a group through ${backend}.`,
      id: `${prefix}::chats::create`,
      input: op.ChatsCreateInput,
      output: op.ChatsCreateOutput,
    }),
    leave: defineFunction({
      ...writes,
      description: `Leaves a group through ${backend}.`,
      id: `${prefix}::chats::leave`,
      input: op.ChatInput,
      output: op.Done,
    }),
    members: defineFunction({
      ...writes,
      description: `Adds or removes people in a group through ${backend}.`,
      id: `${prefix}::chats::members`,
      input: op.MembersInput,
      output: op.Done,
    }),
    pin: defineFunction({
      ...writes,
      description: `Pins or unpins a message through ${backend}.`,
      id: `${prefix}::pin`,
      input: op.PinInput,
      output: op.Done,
    }),
    poll: defineFunction({
      ...writes,
      description: `Starts a poll through ${backend}.`,
      id: `${prefix}::polls::create`,
      input: op.PollInput,
      output: op.Done,
    }),
    profile: defineFunction({
      ...writes,
      description: `Changes the owner's profile through ${backend}.`,
      id: `${prefix}::profile::update`,
      input: op.ProfileInput,
      output: op.Done,
    }),
    story: defineFunction({
      ...writes,
      description: `Posts a story or status through ${backend}.`,
      id: `${prefix}::stories::post`,
      input: op.StoryInput,
      output: op.Done,
    }),
    typing: defineFunction({
      ...writes,
      description: `Shows or stops showing typing through ${backend}.`,
      id: `${prefix}::typing`,
      input: op.TypingInput,
      output: op.Done,
    }),
    location: defineFunction({
      ...writes,
      description: `Shares a location in a chat through ${backend}.`,
      id: `${prefix}::locations::share`,
      input: op.LocationInput,
      output: op.Done,
    }),
    admins: defineFunction({
      ...writes,
      description: `Makes members of a group admins, or not, through ${backend}.`,
      id: `${prefix}::chats::admins`,
      input: op.AdminsInput,
      output: op.Done,
    }),
    report: defineFunction({
      ...writes,
      description: `Reports a message or a chat to its network through ${backend}.`,
      id: `${prefix}::report`,
      input: op.ReportInput,
      output: op.Done,
    }),
    forward: defineFunction({
      ...writes,
      description: `Forwards a message to another chat through ${backend}.`,
      id: `${prefix}::forward`,
      input: op.ForwardInput,
      output: op.Done,
    }),
  };
};
export type BackendContracts = ReturnType<typeof backendContracts>;

export { BackendEvent, deliver } from "./contracts.ts";
