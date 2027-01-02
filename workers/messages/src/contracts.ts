// The hub's functions: one door to a person's chats on every network. Ids it gives out carry
// their backend (`bridges:!room:example.org`), so any of them routes without a lookup. Callers
// import this file (`import { send } from "messages/contracts"`).
import { Schema, Struct } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { asked, takesOnly } from "person-approval/line";

import { contactNames } from "./contact-names.ts";
import {
  editLine,
  editWrong,
  markReadLine,
  markReadWrong,
  reactLine,
  removeLine,
  removeWrong,
  sendLine,
  sendWrong,
} from "./lines.ts";
import {
  Account,
  BackendName,
  BadId,
  BackendUnavailable,
  Chat,
  Message,
  MessageEvent,
  MessageKind,
  NeedsAnotherRoute,
  NoOwnChat,
  NoSuchBackend,
  NOT_CARRIED,
  NotRaised,
  NotSupported,
  NotWhatWasShown,
  optional,
  OutcomeUnknown,
  Person,
  Refused,
  said,
  TooFast,
} from "./model.ts";
import * as op from "./operations.ts";
import { networkNames } from "./too-late.ts";

export {
  BackendUnavailable,
  BadId,
  NeedsAnotherRoute,
  NoOwnChat,
  NoSuchBackend,
  NotRaised,
  NotSupported,
  NotWhatWasShown,
  OutcomeUnknown,
  Refused,
  TooFast,
} from "./model.ts";
export { NeedsPersonApproval } from "person-approval/contract";

/** What any hub function can fail with. */
export const Failure = Schema.Union([
  NotSupported,
  BackendUnavailable,
  Refused,
  NoSuchBackend,
  BadId,
  NotWhatWasShown,
  TooFast,
  CallFailed,
]);

/** What a write only the person sees can fail with: it may also have happened unconfirmed. */
export const OwnWriteFailure = Schema.Union([Failure, OutcomeUnknown]);

/**
 * What a write others can see can fail with: anything a write can, and the person's approval of
 * exactly that call missing.
 */
export const WriteFailure = Schema.Union([
  OwnWriteFailure,
  NeedsPersonApproval,
]);

/**
 * Which of the person's accounts a write is sent from, as the approval names it: the account's own
 * number or handle as its backend gives it in messages::accounts::list, with the account's id
 * beside it, else the id alone. The id is what is checked; a name beside it must be the account's.
 */
const From = said(
  "Which of the person's accounts sends it: in a chat exactly as messages::chats::get gives it in shown.from; as an account, that account's number or handle from messages::accounts::list (self) with its id in brackets, `+15550199 (bridges:acc)`, or the id alone. The id must be the sending account's, and a name beside it that account's own; checked before anything is sent. Not who sent a message: search's from filters by that, and forward's from_chat is the chat the message is in."
);

/**
 * What a write in a chat shows the person who approves it, besides its text: the chat's title, the
 * network, which of their accounts sends it, and who receives it. The hub checks each against the
 * chat before anything is sent, so what was approved is what happens. messages::chats::get gives
 * all four as `shown`.
 */
export const Shown = {
  from: From,
  network: said(
    "The network, as chats::list shows it (WhatsApp, Signal…). Checked before anything is sent."
  ),
  recipients: optional(
    said(
      "Who receives it, exactly as messages::chats::get gives it in shown.recipients: the other person's name and handle or number, or a group's size and first members. Checked before anything is sent; left out, the write is refused unless the chat is named as the person's own and holds nobody else. Leaving it out spares no approval."
    )
  ),
  to: said(
    "The chat's title as chats::list shows it. Checked before anything is sent."
  ),
};
const inChat = <F extends op.WireFields>(fields: F) =>
  Schema.Struct({ ...fields, ...Shown });
/** What a message says, for a write about it: the words the person who approves it knows it by. */
const messageText = optional(
  Schema.String.check(Schema.isMaxLength(200)).annotate({
    description:
      'How the message reads now, as messages::get gives its text: all of it, or of a longer one the first 30 to 200 characters, unchanged; "" for one without text. Checked before anything is done. Where agents may not read the network leave it out: a call with it is refused, and the person is told that it is not given.',
  })
);
/** The same for a write that changes a message: which one it is, in words the person knows it by. */
const ofMessage = <F extends op.WireFields>(fields: F) =>
  inChat({
    ...fields,
    message_text: messageText,
    sent_at: said(
      "When the message was sent, exactly as messages::get, messages::list or messages::on-message gives it. Checked before anything is done."
    ),
  });
const shown = <F extends op.WireFields>(fields: F) => takesOnly(inChat(fields));
const onNetwork = <F extends op.WireFields>(fields: F) =>
  takesOnly(Schema.Struct({ ...fields, from: From, network: Shown.network }));

/**
 * What agents may read depends on who calls (agents.ts), but a call approval-gate runs after the
 * person's yes gets no more than any other worker's, and nothing keeps the caller's name.
 */
const readsForAll = {
  callerBound: {
    no: "Only a console page is shown a network closed to agents; the gate's call gets none of it, and every other answer is the same as any other worker's.",
  },
};
const writesForAll = {
  callerBound: {
    no: "Who calls decides only what the call may use or be told of a network closed to agents, and there the gate counts as any other worker; the write is the same whoever asks.",
  },
};

const write = { guard: { facts: () => ({ effect: "write" as const }) } };

/**
 * A write others can see: it acts only on the person's approval of exactly that call, spent once
 * (`person-approval`), asked before anything else it does, whatever the chat; approval-gate shows
 * the person what it would do in one line (`<id>::describe`, from describe.ts).
 */
const sends = (id: string) => ({
  ...write,
  ...writesForAll,
  approvalDescribe: describeId({ id }),
  error: WriteFailure,
  id,
  onBehalf: "sends" as const,
});

/**
 * A write others can see that no backend carries yet: it refuses before anybody is asked, so nobody
 * says yes to what then fails. Once one does, this goes back to `sends` (writes-ahead.ts).
 */
const notCarried = (id: string) => ({
  ...sends(id),
  error: Schema.Union([WriteFailure, NeedsAnotherRoute]),
  refuses: NOT_CARRIED,
});
const read = { readOnly: true };

/**
 * A write only the person sees, or the hub's own state: it changes their own things, costs
 * nothing and reaches nobody else, so it runs without asking.
 */
const ownWrite = {
  ...write,
  ...writesForAll,
  onBehalf: "nobody_else" as const,
};

/** A backend, or a network of one, that could not answer a call that asked all of them; the others' answers stand. */
const Unanswered = Schema.Array(
  Schema.Struct({
    backend: Schema.String,
    cursor: Schema.optionalKey(
      said("Pass as cursor to ask this backend again where it was.")
    ),
    network: Schema.optionalKey(
      said("The one network that did not answer, when the backend itself did.")
    ),
    reason: Schema.String,
  })
).annotate({
  description:
    "Backends, or single networks of one, that could not answer, or did not say which network something is on, and why: what is theirs is missing, so nothing found does not mean nothing there. The rest is what the others said. has_more says nothing about these.",
});

/** The networks a listing left out because agents may not read them. */
const leftOut = {
  networks_left_out: optional(
    Schema.Array(Schema.String).annotate({
      description:
        "Networks whose chats are missing here because agents are not allowed to read them. Tell the person that when something seems missing; whoever runs the engine changes it in the Messages settings (agentsMayRead).",
    })
  ),
};

export const backendsList = defineFunction({
  title: "List where messages come from",
  ...read,
  description:
    "The backends running behind messages, such as bridges, each with the networks its accounts are on, and whether the message history is available.",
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
    history: Schema.Struct({
      available: Schema.Boolean,
      reason: optional(
        said(
          "Why the history is unavailable: off (MESSAGES_DATABASE not set; list, get and search then go to the backends and nothing is stored), or unavailable on its connection by the kind of failure only (list and get answer through the backends, search fails, and what arrives is read again once it is back)."
        )
      ),
    }).annotate({
      description:
        "Whether the hub's store of message history can be used now. Always { available, reason? }: available false with a reason while it is off or unavailable.",
    }),
    unanswered: Unanswered,
  }),
});

export const accountsList = defineFunction({
  title: "List chat accounts",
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
  title: "List chats",
  ...read,
  ...readsForAll,
  description:
    "The person's chats, newest activity first: every account's unless one is named. Filters by inbox, unread, kind and words in the title or participants. Networks agents may not read are left out and named in networks_left_out.",
  error: Failure,
  id: "messages::chats::list",
  input: op.ChatsListInput,
  output: Schema.Struct({
    ...op.ChatsListOutput.fields,
    ...leftOut,
    unanswered: Unanswered,
  }),
});

export const chatsGet = defineFunction({
  title: "Show a chat",
  ...read,
  ...readsForAll,
  description:
    "One chat with its participants, read state and settings, and what a write in it shows the person: pass `shown` as it is to any write in the chat.",
  error: Failure,
  id: "messages::chats::get",
  input: op.ChatInput,
  output: Schema.Struct({
    chat: Chat,
    shown: Schema.Struct(Shown).annotate({
      description:
        "The to, network, from and recipients every write in this chat names, as the hub checks them.",
    }),
  }),
});

/** A chat the person named as their own, as the backend shows it. */
const OwnChat = Schema.Struct({
  alone: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether the chat holds nobody but the account now, as its backend reports it. A write to it may leave recipients out only while this is true; it needs the person's approval either way.",
    })
  ),
  chat: said("The chat's id."),
  network: Schema.String,
  title: Schema.String,
});

export const chatsOwn = defineFunction({
  title: "List your own note chats",
  ...read,
  ...readsForAll,
  description:
    "The chats named as the person's own (MESSAGES_OWN_CHATS in the hub's environment, set by whoever runs the engine), and whether each holds nobody else now. messages::send to one still needs the person's approval, like any other write; messages::notes::send needs none.",
  error: Failure,
  id: "messages::chats::own",
  input: Schema.Struct({}),
  output: Schema.Struct({ chats: Schema.Array(OwnChat), ...leftOut }),
});

export const chatsOwnCandidates = defineFunction({
  title: "Find chats that may be your own",
  ...read,
  ...readsForAll,
  description:
    "Chats that look like the person's own (a direct chat with nobody but the account itself), for the person to name. Looking like it decides nothing. has_more means there are more direct chats than the search read.",
  error: Failure,
  id: "messages::chats::own-candidates",
  input: Schema.Struct({}),
  output: Schema.Struct({
    chats: Schema.Array(OwnChat),
    has_more: Schema.Boolean,
    ...leftOut,
    unanswered: Unanswered,
  }),
});

// It reaches nobody but the person: the chat comes from `theOwnChat` at the send, never from the
// call, so it needs no approval.
export const notesSend = defineFunction({
  title: "Send yourself a note",
  ...write,
  description:
    "Tells the person something: sends a plain text to their own chat, the first chat named in MESSAGES_OWN_CHATS that holds nobody but the account when it is sent. It takes no chat and no recipient and reaches nobody else, so it needs no approval and a worker or a schedule may call it unattended; it keeps the pace of other sends. A text over 4,000 characters arrives in several messages, and of one over 20,000 the middle is left out. To write to anyone else, messages::send.",
  error: Schema.Union([OwnWriteFailure, NoOwnChat]),
  id: "messages::notes::send",
  // Other workers tell the person something through it, and are installed apart from the hub: a field
  // this one does not know yet is left out, and the note arrives.
  input: Schema.Struct({
    text: Schema.String.check(Schema.isNonEmpty()).annotate({
      description: "What to tell the person, as plain text.",
    }),
  }),
  onBehalf: "sends_to_person",
  output: op.SendOutput,
});

// Only the hub needs the search that found an unnamed person. A backend write
// still receives the same person fields as before.
const nameLookup = optional(
  Schema.Union([
    Schema.String,
    Schema.Array(Schema.String).check(Schema.isMinLength(2)),
  ]).annotate({
    description:
      "Pass name_lookup from people::search unchanged. Long search terms are in ordered parts so the approval card can show the full query.",
  })
);
const namedContact = Schema.Struct({
  ...op.Named.fields,
  name_lookup: nameLookup,
});
export type NamedContact = typeof namedContact.Type;
const descriptionOf = (schema: Schema.Top) => ({
  description: Schema.resolveAnnotations(schema)?.description,
});
const memberChanges = (fields: typeof op.MembersInput.fields) => ({
  add: optional(Schema.Array(namedContact).annotate(descriptionOf(fields.add))),
  remove: optional(
    Schema.Array(namedContact).annotate(descriptionOf(fields.remove))
  ),
});

export const chatsStart = defineFunction({
  title: "Start a chat with someone",
  ...notCarried("messages::chats::start"),
  description:
    "Opens a direct chat with someone on one account, by id, phone, email or username, and sends a first message if given. Finds the existing chat when there is one.",
  input: onNetwork({
    ...op.ChatsStartInput.fields,
    person: Schema.Struct({
      ...op.ChatsStartInput.fields.person.fields,
      name_lookup: nameLookup,
    }).annotate(descriptionOf(op.ChatsStartInput.fields.person)),
  }).check(contactNames),
  output: op.ChatsStartOutput,
});

export const chatsUpdate = defineFunction({
  title: "Change a group's name or settings",
  ...notCarried("messages::chats::update"),
  description:
    "Renames a group, sets its description, or makes messages disappear: what the others in the chat see. Archiving, muting and pinning a chat are messages::chats::arrange.",
  input: shown(op.ChatsUpdateInput.fields),
  output: op.Done,
});

export const chatsArrange = defineFunction({
  title: "Archive, mute or pin a chat",
  ...ownWrite,
  description:
    "Archives or unarchives, mutes, pins or marks a chat low priority: only the person sees it, so it needs no approval.",
  error: OwnWriteFailure,
  id: "messages::chats::arrange",
  input: shown(op.ChatsArrangeInput.fields),
  output: op.Done,
});

const markReadAsk = asked(
  inChat({ ...op.MarkReadInput.fields, message_text: messageText }),
  markReadLine,
  markReadWrong,
  "it needs a shorter message_text or none, or the person marks it read, in the network's own app"
);
export const markRead = defineFunction({
  title: "Mark a chat as read",
  ...sends("messages::chats::mark-read"),
  description:
    "Marks a chat read, up to a message if given; the network may tell the others it was read.",
  input: markReadAsk.input,
  output: op.Done,
});

export const markUnread = defineFunction({
  title: "Mark a chat as unread",
  ...ownWrite,
  description: "Marks a chat unread, for the person to come back to.",
  error: OwnWriteFailure,
  id: "messages::chats::mark-unread",
  input: shown(op.ChatInput.fields),
  output: op.Done,
});

export const list = defineFunction({
  title: "Read a chat",
  ...read,
  ...readsForAll,
  description:
    "A chat's messages, newest first, and the cursors to page further back or forward.",
  error: Failure,
  id: "messages::list",
  input: op.ListInput,
  output: op.MessagesPage,
});

export const search = defineFunction({
  title: "Search messages",
  ...read,
  ...readsForAll,
  description:
    "Searches messages on every account, or one account or chat: by words, sender, time and media. Networks agents may not read are left out and named in networks_left_out.",
  error: Failure,
  id: "messages::search",
  input: op.SearchInput,
  output: Schema.Struct({
    ...op.SearchPage.fields,
    ...leftOut,
    unanswered: Unanswered,
  }),
});

export const get = defineFunction({
  title: "Read a message",
  ...read,
  ...readsForAll,
  description:
    "One message, also a pending one that send returned, to see whether it went out.",
  error: Failure,
  id: "messages::get",
  input: op.MessageInput,
  output: Schema.Struct({ message: Message }),
});

/** A file a write sends, from storage. */
const fileToSend = (description: string) =>
  op.FileShown.annotate({
    description: `${description} A file in iii's storage worker, in a bucket MESSAGES_FILE_BUCKETS names in the hub's environment: file, mime_type and size_bytes as messages::attachments::get or messages::files::get gave them.`,
  });

const sendAsk = asked(
  inChat({
    ...op.SendInput.fields,
    attachment: optional(
      fileToSend("One file to send, with text as its caption.")
    ),
  }),
  sendLine,
  sendWrong,
  "it needs a shorter text or file name, or no reply_to, or the person sends it themselves"
);
export const send = defineFunction({
  title: "Send a message",
  ...sends("messages::send"),
  description:
    "Sends a message as the person: text, a file from storage with a caption, or a reply to a message. It is sent once; when the answer is lost, check with messages::get before sending again.",
  input: sendAsk.input,
  output: op.SendOutput,
});

const editAsk = asked(
  ofMessage(op.EditInput.fields),
  editLine,
  editWrong,
  "a shorter text may fit, else the person changes it themselves, in the network's own app"
);
export const edit = defineFunction({
  title: "Edit a message",
  ...sends("messages::edit"),
  description:
    "Changes the text of a message the person sent, where the network allows it; one somebody else sent is refused. The new text replaces the old as plain text, so formatting is not kept; a message that is not plain text (a picture, a voice note, a location) may be refused, to be edited in the network's own app.",
  input: editAsk.input,
  inputNames: networkNames,
  output: op.Done,
});

const removeAsk = asked(
  ofMessage({
    ...op.DeleteInput.fields,
    message_kind: optional(
      MessageKind.annotate({
        description:
          "What goes with the message beside its words, and is deleted with it: its kind as messages::get gives it, or of a text with an attachment that one's kind. Leave it out where message_text has to be left out; it may also be for text alone. Checked before anything is done.",
      })
    ),
  }),
  removeLine,
  removeWrong,
  "only the person can delete it, in the network's own app"
);
export const remove = defineFunction({
  title: "Delete a message for everyone",
  ...sends("messages::delete"),
  description:
    "Deletes a message the person sent, for everyone; one somebody else sent is refused, also where the person could delete it as an admin. Deleting only their own copy (for_everyone false) is refused: the network's own app does that.",
  input: removeAsk.input,
  inputNames: networkNames,
  output: op.Done,
});

const reactAsk = asked(
  inChat({ ...op.ReactInput.fields, message_text: messageText }),
  reactLine,
  undefined,
  "it needs a shorter message_text or none, or the person reacts, in the network's own app"
);
export const react = defineFunction({
  title: "React to a message",
  ...sends("messages::react"),
  description:
    "Reacts to a message with an emoji, or takes the person's reaction away.",
  input: reactAsk.input,
  output: op.Done,
});

// It changes nothing a person sees, but it writes a file into the hub's own storage bucket: not
// read-only, and nobody else's.
export const attachmentsGet = defineFunction({
  title: "Open an attachment",
  ...readsForAll,
  description:
    "Puts a photo, voice note or file someone sent into iii's storage worker (MESSAGES_ATTACHMENTS_BUCKET in the hub's environment) and says where, with its etag, type, name and size. It stays there for the attachmentHours setting. Read the message it came in first: the hub tells by it whether agents may read its network.",
  error: Failure,
  id: "messages::attachments::get",
  input: takesOnly(op.AttachmentInput),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Struct.omit(op.AttachmentOutput.fields, ["base64"]),
    ...op.FileInStorage.fields,
    file: op.PinnedFile.annotate({
      description:
        "Where it is in storage and which version: read it with storage::getObject or a signed link from storage::presignUrl, or send it on with messages::send, with mime_type and size_bytes as they are.",
    }),
  }),
});

export const filesGet = defineFunction({
  title: "Check a file before sending it",
  ...read,
  ...readsForAll,
  description:
    "What storage has for a file a write would send, from a bucket MESSAGES_FILE_BUCKETS names: its etag, type and size. Pass file, mime_type and size_bytes to the write as they are, with a file_name.",
  error: Failure,
  id: "messages::files::get",
  input: op.StoredFile,
  output: op.FileInStorage,
});

export const peopleSearch = defineFunction({
  title: "Find people to message",
  ...read,
  ...readsForAll,
  description:
    "Finds people one account can message, by name, handle, phone or email: what chats::start takes.",
  error: Failure,
  id: "messages::people::search",
  input: op.PeopleSearchInput,
  output: Schema.Struct({
    people: Schema.Array(
      Schema.Struct({ ...Person.fields, ...namedContact.fields })
    ),
  }),
});

export const chatsCreate = defineFunction({
  title: "Create a group",
  ...notCarried("messages::chats::create"),
  description:
    "Creates a group on one account with the people named, and sends a first message if given.",
  input: onNetwork({
    ...op.ChatsCreateInput.fields,
    people: Schema.Array(namedContact).annotate(
      descriptionOf(op.ChatsCreateInput.fields.people)
    ),
  }).check(contactNames),
  output: op.ChatsCreateOutput,
});

export const chatsMembers = defineFunction({
  title: "Add or remove group members",
  ...notCarried("messages::chats::members"),
  description: "Adds people to a group or removes them.",
  input: shown({
    ...op.MembersInput.fields,
    ...memberChanges(op.MembersInput.fields),
  }).check(contactNames),
  output: op.Done,
});

export const chatsLeave = defineFunction({
  title: "Leave a group",
  ...notCarried("messages::chats::leave"),
  description: "Leaves a group.",
  input: shown(op.ChatInput.fields),
  output: op.Done,
});

export const peopleBlock = defineFunction({
  title: "Block or unblock someone",
  ...notCarried("messages::people::block"),
  description: "Blocks or unblocks someone on one account.",
  input: onNetwork({ ...op.BlockInput.fields, person: namedContact }).check(
    contactNames
  ),
  output: op.Done,
});

export const typing = defineFunction({
  title: "Show that you're typing",
  ...notCarried("messages::typing"),
  description:
    "Shows the others in a chat that the person is typing, or stops.",
  input: shown(op.TypingInput.fields),
  output: op.Done,
});

export const pin = defineFunction({
  title: "Pin or unpin a message",
  ...notCarried("messages::pin"),
  description: "Pins a message in a chat, or unpins it.",
  input: shown(op.PinInput.fields),
  output: op.Done,
});

export const pollsCreate = defineFunction({
  title: "Start a poll",
  ...notCarried("messages::polls::create"),
  description: "Starts a poll in a chat.",
  input: shown(op.PollInput.fields),
  output: op.Done,
});

export const profileUpdate = defineFunction({
  title: "Change your profile",
  ...notCarried("messages::profile::update"),
  description:
    "Changes the person's own name, about line or photo on one account.",
  input: onNetwork({
    ...op.ProfileInput.fields,
    photo: optional(fileToSend("A new profile photo.")),
  }),
  output: op.Done,
});

export const callsStart = defineFunction({
  title: "Start a call",
  ...notCarried("messages::calls::start"),
  description: "Starts a voice or video call in a chat.",
  input: shown(op.CallInput.fields),
  output: op.Done,
});

export const storiesPost = defineFunction({
  title: "Post a story",
  ...notCarried("messages::stories::post"),
  description: "Posts a story or status on one account.",
  input: onNetwork({
    ...op.StoryInput.fields,
    attachment: fileToSend("The story's photo or video."),
  }),
  output: op.Done,
});

export const locationsShare = defineFunction({
  title: "Share a place",
  ...notCarried("messages::locations::share"),
  description: "Shares a place in a chat, by its coordinates.",
  input: shown(op.LocationInput.fields),
  output: op.Done,
});

export const chatsAdmins = defineFunction({
  title: "Make someone a group admin, or stop it",
  ...notCarried("messages::chats::admins"),
  description: "Makes members of a group its admins, or plain members again.",
  input: shown({
    ...op.AdminsInput.fields,
    ...memberChanges(op.AdminsInput.fields),
  }).check(contactNames),
  output: op.Done,
});

export const report = defineFunction({
  title: "Report a message or chat",
  ...notCarried("messages::report"),
  description:
    "Reports a message, or a chat and in a direct chat its other person, to the network's moderators.",
  input: shown(op.ReportInput.fields),
  output: op.Done,
});

export const forward = defineFunction({
  title: "Forward a message",
  ...notCarried("messages::forward"),
  description:
    "Forwards a message to another chat of the same account, marked as forwarded where the network marks it. The shown fields are the chat it goes to.",
  input: shown(op.ForwardInput.fields),
  output: op.Done,
});

/**
 * What no backend's API can do, refused by the hub itself with the route that can: what is left
 * to the backend's own app or the network's.
 */
const elsewhere = { ...read, error: Failure, output: op.Done };

export const accountsLink = defineFunction({
  title: "Link an account (not offered)",
  ...elsewhere,
  description:
    "Linking another network account to a backend. It always answers NotSupported: the person links one in the backend's own app, signing in or scanning the network's code there.",
  id: "messages::accounts::link",
  input: Schema.Struct({
    backend: BackendName,
    network: said("The network to link, such as WhatsApp."),
  }),
});

export const backupsCreate = defineFunction({
  title: "Back up chats (not offered)",
  ...elsewhere,
  description:
    "Backing up an account's chats. It always answers NotSupported: the network's own app backs up or exports them; messages::list reads the history.",
  id: "messages::backups::create",
  input: Schema.Struct({
    account: said("The account, as accounts::list gave it."),
  }),
});

/**
 * The event: a message arrived, changed or went away, on any account. Ids only: an observer reads
 * the message with messages::get. Raised at least once; `event_id` says which copies are one.
 */
export const onMessage = defineFunction({
  description:
    "Raised by messages when a message arrives, is edited or deleted on any account: ids only, read the message with messages::get. At least once: deduplicate on input.event_id. Observe it, filtering on input.kind or input.account. Only messages calls it.",
  id: "messages::on-message",
  input: MessageEvent,
  output: MessageEvent,
  private: true,
});

const { backend: _backend, ...eventFields } = MessageEvent.fields;
/**
 * An event as a backend hands it over: the network's ids, no backend, and an `event_id` the
 * backend makes from the change alone (for a new message, its chat and id), which the hub puts the
 * backend in front of.
 */
export const BackendEvent = Schema.Struct(eventFields);

/**
 * How a backend hands the hub one event: the hub takes the backend from the engine's name for
 * the calling worker (`messages-<backend>`), puts it in front of every id and raises
 * `messages::on-message` through the engine. An answer means the engine took the event; a
 * failure says whether it surely did not (`landed: "no"`) or may have.
 */
// It raises the hub's own event for what a backend's network already sent: plumbing between the
// hub and its backends that sends nothing to anyone, so nobody else's.
export const deliver = defineFunction({
  callerBound: true,
  description:
    "A backend hands the hub one new, edited or deleted message, with its own ids; the hub raises messages::on-message for it through the engine and answers once the engine took it. The backend is the calling worker, as the engine names it (messages-<backend>). Only backends call it.",
  error: Schema.Union([NotRaised, Refused]),
  guard: {
    unguarded:
      "Called only by backends, to pass on what their network sent; the hub refuses any other caller.",
  },
  id: "messages::backends::deliver",
  input: Schema.Struct({ event: BackendEvent }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    event_id: Schema.String.annotate({
      description: "The event's id as observers see it, the backend in front.",
    }),
  }),
});

// What approval-gate calls to describe a held write in one line, for the person deciding it
// (describe.ts serves them). Each changes nothing.
export const describeSend = describeContract({
  ...send,
  input: sendAsk.described,
});
export const describeEdit = describeContract({
  ...edit,
  input: editAsk.described,
});
export const describeRemove = describeContract({
  ...remove,
  input: removeAsk.described,
});
export const describeReact = describeContract({
  ...react,
  input: reactAsk.described,
});
export const describeMembers = describeContract(chatsMembers);
export const describeLeave = describeContract(chatsLeave);
export const describePin = describeContract(pin);
export const describePoll = describeContract(pollsCreate);
export const describeCall = describeContract(callsStart);
export const describeStart = describeContract(chatsStart);
export const describeCreate = describeContract(chatsCreate);
export const describeBlock = describeContract(peopleBlock);
export const describeProfile = describeContract(profileUpdate);
export const describeStory = describeContract(storiesPost);
export const describeUpdate = describeContract(chatsUpdate);
export const describeMarkRead = describeContract({
  ...markRead,
  input: markReadAsk.described,
});
export const describeTyping = describeContract(typing);
export const describeLocation = describeContract(locationsShare);
export const describeAdmins = describeContract(chatsAdmins);
export const describeReport = describeContract(report);
export const describeForward = describeContract(forward);

/** The line of each write the backends carry, which its input holds a call to (lines.ts). */
export const askedLines = {
  edit: editAsk.line,
  markRead: markReadAsk.line,
  react: reactAsk.line,
  remove: removeAsk.line,
  send: sendAsk.line,
};
