// What a backend serves, and how it hands the hub what happened. A backend is a worker named
// `messages-<backend>` that serves every contract `backendContracts("<backend>")` makes, with the
// network's ids as they are; the hub finds it by its `messages-<backend>::accounts::list` and
// needs no change. Operations a network cannot do still answer, with `NotSupported`.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeId, NeedsPersonApproval } from "person-approval/contract";

import { describeContractsOf } from "./backend-describe.ts";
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

/** The functions a backend serves but the describe functions of its sends. */
const servedContracts = (backend: string) => {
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
  // Writes only the owner sees (where a chat sits, an unread mark): they reach nobody else.
  const ownWrites = { ...writes, onBehalf: "nobody_else" as const };
  // A write others see acts only on the person's approval of exactly that call (person-approval),
  // asked first in its handler. Only the hub calls a backend, and the hub is not the harness, so
  // today every such call is refused (`not_through_harness`) until a mark names the hub as the
  // one caller it answers.
  const sends = (id: string) => ({
    ...writes,
    approvalDescribe: describeId({ id }),
    error: Schema.Union([BackendFailure, NeedsPersonApproval]),
    id,
    onBehalf: "sends" as const,
  });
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
      ...sends(`${prefix}::delete`),
      description: `Deletes a message through ${backend}.`,
      input: op.DeleteInput,
      output: op.Done,
    }),
    edit: defineFunction({
      ...sends(`${prefix}::edit`),
      description: `Edits a message through ${backend}.`,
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
      ...sends(`${prefix}::chats::mark-read`),
      description: `Marks a chat read through ${backend}.`,
      input: op.MarkReadInput,
      output: op.Done,
    }),
    markUnread: defineFunction({
      ...ownWrites,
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
      ...sends(`${prefix}::react`),
      description: `Reacts to a message through ${backend}.`,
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
      ...sends(`${prefix}::send`),
      description: `Sends a message through ${backend}.`,
      input: op.SendInput,
      output: op.SendOutput,
    }),
    start: defineFunction({
      ...sends(`${prefix}::chats::start`),
      description: `Starts a chat through ${backend}.`,
      input: op.ChatsStartInput,
      output: op.ChatsStartOutput,
    }),
    arrange: defineFunction({
      ...ownWrites,
      description: `Archives, mutes, pins a chat or marks it low priority through ${backend}: only the owner sees it.`,
      id: `${prefix}::chats::arrange`,
      input: op.ChatsArrangeInput,
      output: op.Done,
    }),
    update: defineFunction({
      ...sends(`${prefix}::chats::update`),
      description: `Renames a group, sets its description or disappearing timer through ${backend}.`,
      input: op.ChatsUpdateInput,
      output: op.Done,
    }),
    block: defineFunction({
      ...sends(`${prefix}::people::block`),
      description: `Blocks or unblocks someone through ${backend}.`,
      input: op.BlockInput,
      output: op.Done,
    }),
    call: defineFunction({
      ...sends(`${prefix}::calls::start`),
      description: `Starts a call through ${backend}.`,
      input: op.CallInput,
      output: op.Done,
    }),
    create: defineFunction({
      ...sends(`${prefix}::chats::create`),
      description: `Creates a group through ${backend}.`,
      input: op.ChatsCreateInput,
      output: op.ChatsCreateOutput,
    }),
    leave: defineFunction({
      ...sends(`${prefix}::chats::leave`),
      description: `Leaves a group through ${backend}.`,
      input: op.ChatInput,
      output: op.Done,
    }),
    members: defineFunction({
      ...sends(`${prefix}::chats::members`),
      description: `Adds or removes people in a group through ${backend}.`,
      input: op.MembersInput,
      output: op.Done,
    }),
    pin: defineFunction({
      ...sends(`${prefix}::pin`),
      description: `Pins or unpins a message through ${backend}.`,
      input: op.PinInput,
      output: op.Done,
    }),
    poll: defineFunction({
      ...sends(`${prefix}::polls::create`),
      description: `Starts a poll through ${backend}.`,
      input: op.PollInput,
      output: op.Done,
    }),
    profile: defineFunction({
      ...sends(`${prefix}::profile::update`),
      description: `Changes the owner's profile through ${backend}.`,
      input: op.ProfileInput,
      output: op.Done,
    }),
    story: defineFunction({
      ...sends(`${prefix}::stories::post`),
      description: `Posts a story or status through ${backend}.`,
      input: op.StoryInput,
      output: op.Done,
    }),
    typing: defineFunction({
      ...sends(`${prefix}::typing`),
      description: `Shows or stops showing typing through ${backend}.`,
      input: op.TypingInput,
      output: op.Done,
    }),
    location: defineFunction({
      ...sends(`${prefix}::locations::share`),
      description: `Shares a location in a chat through ${backend}.`,
      input: op.LocationInput,
      output: op.Done,
    }),
    admins: defineFunction({
      ...sends(`${prefix}::chats::admins`),
      description: `Makes members of a group admins, or not, through ${backend}.`,
      input: op.AdminsInput,
      output: op.Done,
    }),
    report: defineFunction({
      ...sends(`${prefix}::report`),
      description: `Reports a message or a chat to its network through ${backend}.`,
      input: op.ReportInput,
      output: op.Done,
    }),
    forward: defineFunction({
      ...sends(`${prefix}::forward`),
      description: `Forwards a message to another chat through ${backend}.`,
      input: op.ForwardInput,
      output: op.Done,
    }),
  };
};

/**
 * Every function a backend serves, under `messages-<backend>::`, internal: only the hub calls them.
 * Each write that sends names its describe function (`<id>::describe`), served by the backend too.
 */
export const backendContracts = (backend: string) => {
  const served = servedContracts(backend);
  return { ...served, ...describeContractsOf(served) };
};
export type BackendContracts = ReturnType<typeof backendContracts>;
export type ServedContracts = ReturnType<typeof servedContracts>;

export { BackendEvent, deliver } from "./contracts.ts";
