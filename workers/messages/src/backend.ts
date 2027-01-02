// What a backend serves, and how it hands the hub what happened. A backend is a worker named
// `messages-<backend>` that serves every contract `backendContracts("<backend>")` makes, with the
// network's ids as they are; the hub finds it by its `messages-<backend>::accounts::list` and
// needs no change. Operations a network cannot do still answer, with `NotSupported`.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import * as hub from "./contracts.ts";
import { BackendFailure, BackendWriteFailure, Chat, Message } from "./model.ts";
import * as op from "./operations.ts";

export { displayName, titleOf } from "./display.ts";
export { hasMedia } from "./media.ts";
export {
  Account,
  AccountStatus,
  Attachment,
  AttachmentKind,
  BackendFailure,
  BackendName,
  BackendUnavailable,
  BackendWriteFailure,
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
  OutcomeUnknown,
  PageCursors,
  Person,
  Reaction,
  Refused,
  ROUTE_LEAD,
} from "./model.ts";

/** The worker that serves a backend. */
export const backendWorker = (backend: string) => `messages-${backend}`;

/** The operation a function is, as hub and backend both name it: its id after the first `::`. */
export const operationOf = (spec: { readonly id: string }) =>
  spec.id.slice(spec.id.indexOf("::") + 2);

/** The native account checked by the hub. A chat write must still belong to it at dispatch. */
const asSender = <Fields extends op.WireFields>(input: Schema.Struct<Fields>) =>
  takesOnly(
    Schema.Struct({
      ...input.fields,
      account: op.ChatsStartInput.fields.account,
    })
  );

/** Every function a backend serves, under `messages-<backend>::`, internal: only the hub calls them. */
export const backendContracts = (backend: string) => {
  const prefix = backendWorker(backend);
  // Reads run without asking: only the hub calls them, and it has asked. Writes state that they
  // write, so with the guard on a direct call is decided by the rules like any other; the hub's
  // own calls pass when the rules count the messages worker as a caller they trust.
  const reads = {
    // Its handler answers the hub alone (`fromHub`).
    callerBound: true,
    error: BackendFailure,
    guard: {
      unguarded: "Called only by the messages hub, which asks the rules first.",
    },
    internal: true,
    readOnly: true,
  } as const;
  const writes = {
    callerBound: true as const,
    error: BackendWriteFailure,
    guard: { facts: () => ({ effect: "write" as const }) },
    internal: true,
  };
  // Writes only the owner sees (where a chat sits, an unread mark): they reach nobody else.
  const ownWrites = { ...writes, onBehalf: "nobody_else" as const };
  // A write others see acts only on the person's approval of exactly that call (person-approval),
  // asked and spent at its hub function, which carries the same mark and is named here: the
  // backend cannot ask again, so it answers nobody but the hub (`fromHub`) and agents are not
  // offered it. Its id is the hub's, under the backend's prefix. The hub's messages::notes::send
  // calls `send` too, unapproved, to the person's own chat that `theOwnChat` checked at that send.
  const sends = (approver: { readonly id: string }) => ({
    ...writes,
    approvedBy: approver.id,
    id: `${prefix}::${operationOf(approver)}`,
    onBehalf: "sends" as const,
  });
  return {
    accounts: defineFunction({
      ...reads,
      description: `The accounts ${backend} reaches.`,
      id: `${prefix}::accounts::list`,
      input: op.AccountsListInput,
      output: Schema.Struct({
        ...op.AccountsListOutput.fields,
        ...op.MissingNetworks,
      }),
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
      output: Schema.Struct({
        ...op.ChatsListOutput.fields,
        ...op.MissingNetworks,
      }),
    }),
    delete: defineFunction({
      ...sends(hub.remove),
      description: `Deletes a message through ${backend}.`,
      input: asSender(op.DeleteInput),
      output: op.Done,
    }),
    edit: defineFunction({
      ...sends(hub.edit),
      description: `Edits a message through ${backend}.`,
      input: asSender(op.EditInput),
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
      ...sends(hub.markRead),
      description: `Marks a chat read through ${backend}.`,
      input: asSender(op.MarkReadInput),
      output: op.Done,
    }),
    markUnread: defineFunction({
      ...ownWrites,
      description: `Marks a chat unread through ${backend}.`,
      id: `${prefix}::chats::mark-unread`,
      input: asSender(op.ChatInput),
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
      ...sends(hub.react),
      description: `Reacts to a message through ${backend}.`,
      input: asSender(op.ReactInput),
      output: op.Done,
    }),
    search: defineFunction({
      ...reads,
      description: `Searches messages through ${backend}.`,
      id: `${prefix}::search`,
      input: op.SearchInput,
      output: Schema.Struct({
        ...op.SearchPage.fields,
        ...op.MissingNetworks,
      }),
    }),
    send: defineFunction({
      ...sends(hub.send),
      description: `Sends a message through ${backend}.`,
      input: asSender(op.SendInput),
      output: op.SendOutput,
    }),
    start: defineFunction({
      ...sends(hub.chatsStart),
      description: `Starts a chat through ${backend}.`,
      input: takesOnly(op.ChatsStartInput),
      output: op.ChatsStartOutput,
    }),
    arrange: defineFunction({
      ...ownWrites,
      description: `Archives, mutes, pins a chat or marks it low priority through ${backend}: only the owner sees it.`,
      id: `${prefix}::chats::arrange`,
      input: asSender(op.ChatsArrangeInput),
      output: op.Done,
    }),
    update: defineFunction({
      ...sends(hub.chatsUpdate),
      description: `Renames a group, sets its description or disappearing timer through ${backend}.`,
      input: asSender(op.ChatsUpdateInput),
      output: op.Done,
    }),
    block: defineFunction({
      ...sends(hub.peopleBlock),
      description: `Blocks or unblocks someone through ${backend}.`,
      input: takesOnly(op.BlockInput),
      output: op.Done,
    }),
    call: defineFunction({
      ...sends(hub.callsStart),
      description: `Starts a call through ${backend}.`,
      input: asSender(op.CallInput),
      output: op.Done,
    }),
    create: defineFunction({
      ...sends(hub.chatsCreate),
      description: `Creates a group through ${backend}.`,
      input: takesOnly(op.ChatsCreateInput),
      output: op.ChatsCreateOutput,
    }),
    leave: defineFunction({
      ...sends(hub.chatsLeave),
      description: `Leaves a group through ${backend}.`,
      input: asSender(op.ChatInput),
      output: op.Done,
    }),
    members: defineFunction({
      ...sends(hub.chatsMembers),
      description: `Adds or removes people in a group through ${backend}.`,
      input: asSender(op.MembersInput),
      output: op.Done,
    }),
    pin: defineFunction({
      ...sends(hub.pin),
      description: `Pins or unpins a message through ${backend}.`,
      input: asSender(op.PinInput),
      output: op.Done,
    }),
    poll: defineFunction({
      ...sends(hub.pollsCreate),
      description: `Starts a poll through ${backend}.`,
      input: asSender(op.PollInput),
      output: op.Done,
    }),
    profile: defineFunction({
      ...sends(hub.profileUpdate),
      description: `Changes the owner's profile through ${backend}.`,
      input: takesOnly(op.ProfileInput),
      output: op.Done,
    }),
    story: defineFunction({
      ...sends(hub.storiesPost),
      description: `Posts a story or status through ${backend}.`,
      input: takesOnly(op.StoryInput),
      output: op.Done,
    }),
    typing: defineFunction({
      ...sends(hub.typing),
      description: `Shows or stops showing typing through ${backend}.`,
      input: asSender(op.TypingInput),
      output: op.Done,
    }),
    location: defineFunction({
      ...sends(hub.locationsShare),
      description: `Shares a location in a chat through ${backend}.`,
      input: asSender(op.LocationInput),
      output: op.Done,
    }),
    admins: defineFunction({
      ...sends(hub.chatsAdmins),
      description: `Makes members of a group admins, or not, through ${backend}.`,
      input: asSender(op.AdminsInput),
      output: op.Done,
    }),
    report: defineFunction({
      ...sends(hub.report),
      description: `Reports a message or a chat to its network through ${backend}.`,
      input: asSender(op.ReportInput),
      output: op.Done,
    }),
    forward: defineFunction({
      ...sends(hub.forward),
      description: `Forwards a message to another chat through ${backend}.`,
      input: asSender(op.ForwardInput),
      output: op.Done,
    }),
  };
};

export type BackendContracts = ReturnType<typeof backendContracts>;

export { BackendEvent, deliver } from "./contracts.ts";
