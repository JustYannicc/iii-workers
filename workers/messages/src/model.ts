/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes every backend and caller imports from one place; a schema and its type share a name. */
// What a chat network holds, the same for every backend: accounts, chats, messages, people,
// attachments, and the failures every operation shares. The hub's functions speak it with ids that
// name their backend (`bridges:!room:example.org`); a backend's own functions speak it with the
// network's ids as they are, and the hub adds and strips the prefix.
import { Schema } from "effect";

export const said = (description: string) =>
  Schema.String.annotate({ description });
export const optional = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(schema);

/** A backend's name: what its worker is called after `messages-`, and what its ids start with. */
export const BACKEND_NAME = "[a-z][a-z0-9-]{0,30}";

/** A backend's name: the part of its worker's name after `messages-`. */
export const BackendName = Schema.String.check(
  Schema.isPattern(new RegExp(`^${BACKEND_NAME}$`, "u"))
).annotate({ description: "A backend, such as bridges." });

export const Person = Schema.Struct({
  email: optional(said("Their email address, where the network shows one.")),
  id: said(
    "Who they are on the network, within the account: what chats::start and the sender filter take."
  ),
  is_self: optional(
    Schema.Boolean.annotate({
      description: "Whether this is the account itself.",
    })
  ),
  name: optional(said("Their name as the network shows it.")),
  phone: optional(said("Their phone number, where the network shows one.")),
  username: optional(said("Their handle on the network.")),
});
export type Person = typeof Person.Type;

export const AccountStatus = Schema.Literals([
  "connected",
  "connecting",
  "needs_person",
  "disconnected",
]).annotate({
  description:
    "connected: works. connecting: catching up, history may be incomplete. needs_person: the network wants its owner to sign in again or confirm something in the backend's app. disconnected: switched off.",
});

export const Account = Schema.Struct({
  backend: BackendName,
  id: said(
    "The account: <backend>:<the backend's id>. What every function's account argument takes."
  ),
  network: said("The network, such as WhatsApp, Instagram or Signal."),
  note: optional(said("What the backend says about its state.")),
  self: optional(Person),
  status: AccountStatus,
});
export type Account = typeof Account.Type;

export const AttachmentKind = Schema.Literals([
  "image",
  "video",
  "audio",
  "voice",
  "sticker",
  "file",
]);

export const Attachment = Schema.Struct({
  duration_seconds: optional(Schema.Finite),
  file_name: optional(Schema.String),
  height: optional(Schema.Int),
  id: said("What attachments::get takes to fetch its bytes."),
  kind: AttachmentKind,
  mime_type: optional(Schema.String),
  size_bytes: optional(Schema.Int),
  width: optional(Schema.Int),
});
export type Attachment = typeof Attachment.Type;

/** What a message holds beside its text, or in its place: its kind, unless it is only words. */
export const HeldKind = Schema.Literals([
  "image",
  "video",
  "voice",
  "audio",
  "file",
  "sticker",
  "location",
  "other",
]);
export type HeldKind = typeof HeldKind.Type;

export const Reaction = Schema.Struct({
  person: said("Who reacted, by their id."),
  reaction: said("The emoji, or the network's key for a custom one."),
});

export const MessageKind = Schema.Literals([
  "text",
  "notice",
  "image",
  "video",
  "voice",
  "audio",
  "file",
  "sticker",
  "location",
  "other",
]);

export const Message = Schema.Struct({
  account: said("The account that holds the chat."),
  attachments: Schema.Array(Attachment),
  chat: said("The chat it is in."),
  deleted: optional(Schema.Boolean),
  edited_at: optional(said("When it was last edited, ISO 8601.")),
  from_me: Schema.Boolean.annotate({
    description: "Whether the account's owner sent it.",
  }),
  id: said("The message, within its chat."),
  kind: MessageKind,
  reactions: Schema.Array(Reaction),
  reply_to: optional(said("The message it answers, within the same chat.")),
  sender: Person,
  sent_at: said("When it was sent, ISO 8601."),
  status: optional(
    Schema.Literals(["sent", "pending", "failed"]).annotate({
      description: "For a message of the owner's: whether the network has it.",
    })
  ),
  text: optional(Schema.String),
  unread: optional(Schema.Boolean),
});
export type Message = typeof Message.Type;

export const Chat = Schema.Struct({
  account: said("The account that holds it."),
  archived: optional(Schema.Boolean),
  id: said("The chat: <backend>:<the network's id>."),
  kind: Schema.Literals(["direct", "group"]),
  last_activity: optional(
    said("When something last happened in it, ISO 8601.")
  ),
  last_message: optional(Message),
  low_priority: optional(Schema.Boolean),
  muted: optional(Schema.Boolean),
  network: Schema.String,
  participant_count: Schema.Int,
  participants: Schema.Array(Person).annotate({
    description:
      "The first participants; participant_count says how many in all.",
  }),
  pinned: optional(Schema.Boolean),
  read_only: optional(Schema.Boolean),
  title: Schema.String,
  unread_count: Schema.Int,
});
export type Chat = typeof Chat.Type;

export const Direction = Schema.Literals(["older", "newer"]).annotate({
  description:
    "older (the default) pages back in time from cursor; newer pages forward.",
});

/** One page of a backend's answer, with the cursors to page further either way. */
export const PageCursors = {
  has_more: Schema.Boolean.annotate({
    description: "Whether there is more before this page.",
  }),
  older: optional(said("Pass as cursor for what came before.")),
};

/** A chat's history also pages forward, to what arrived after a page. */
export const HistoryCursors = {
  has_more: Schema.Boolean.annotate({
    description: "Whether there is more in the direction paged.",
  }),
  older: PageCursors.older,
  newer: optional(
    said("Pass as cursor with direction newer for what came after.")
  ),
};

/**
 * The event: a message arrived, changed or went away. Ids only, never what it says or who sent
 * it: an observer that needs the message reads it with messages::get.
 */
export const MessageEvent = Schema.Struct({
  account: Schema.String,
  backend: BackendName,
  chat: Schema.String,
  event_id: Schema.NonEmptyString.annotate({
    description:
      "Stable for this change of this message: the same in every copy of the event, different for every change. Events are raised at least once: an observer that must act once deduplicates on it.",
  }),
  from_me: optional(
    Schema.Boolean.annotate({
      description: "Whether the person sent it, where the backend knows.",
    })
  ),
  kind: Schema.Literals(["new", "edited", "deleted"]),
  message_id: Schema.String,
  network: optional(Schema.String),
  sent_at: said("When the message was sent, ISO 8601."),
});
export type MessageEvent = typeof MessageEvent.Type;

/**
 * The hub did not raise an event a backend handed it. `landed: "no"` when it surely did not
 * reach observers (the engine refused it, or the hub refused the caller), so the backend hands it
 * over again without counting the attempt; `"unknown"` when it may have (a timeout, a lost answer).
 */
export class NotRaised extends Schema.TaggedError<NotRaised>()("NotRaised", {
  code: Schema.String,
  event_id: Schema.String,
  landed: Schema.Literals(["no", "unknown"]),
  reason: Schema.String,
}) {
  override get message() {
    return `${this.event_id} was not raised (${this.code}): ${this.reason}`;
  }
}

export class NotSupported extends Schema.TaggedError<NotSupported>()(
  "NotSupported",
  {
    backend: Schema.String,
    network: optional(Schema.String),
    operation: Schema.String,
    reason: Schema.String,
    route: Schema.Literals(["another_route", "not_possible"]).annotate({
      description:
        "another_route: the network allows it and no backend here does it; reason names the route that does (needs another route: …). not_possible: the network does not allow it; reason says why (not possible: …).",
    }),
  }
) {
  override get message() {
    return `${this.operation} through ${this.backend}${this.network === undefined ? "" : ` for ${this.network}`}: ${this.reason}`;
  }
}

/** The words a NotSupported reason starts with, by its route. */
export const ROUTE_LEAD = {
  another_route: "needs another route: ",
  not_possible: "not possible: ",
} as const;

/** NotSupported, its reason led by the words of its route. */
export const notSupported = ({
  network,
  why,
  ...fields
}: {
  readonly backend: string;
  readonly network?: string | undefined;
  readonly operation: string;
  readonly route: keyof typeof ROUTE_LEAD;
  readonly why: string;
}) => {
  const reason = `${ROUTE_LEAD[fields.route]}${why}`;
  return network === undefined
    ? new NotSupported({ ...fields, reason })
    : new NotSupported({ ...fields, network, reason });
};

/**
 * Why a write that no backend carries yet is refused, and who does it instead, where the network has
 * such a thing at all: not every one has a status or a poll.
 */
const notCarriedIn = (app: string) =>
  `no backend of messages does this yet; the person does it in ${app}, where that has it`;
/** The same for every network, as a contract says it. */
export const NOT_CARRIED = notCarriedIn("the network's own app");

/** The networks a refusal names, as backends name them: any other word of a caller's is not said. */
const NAMED = [
  "Discord",
  "Instagram",
  "LinkedIn",
  "Messenger",
  "Signal",
  "Telegram",
  "WhatsApp",
  "X",
] as const;
/** Why, naming the app of the network the call is for, where that is one of them. */
export const notCarriedBy = (network: string) => {
  const name = NAMED.find(
    (each) => each.toLowerCase() === network.trim().toLowerCase()
  );
  return name === undefined ? NOT_CARRIED : notCarriedIn(`${name}'s own app`);
};

/** A write no backend carries yet: refused before the person is asked, and nothing was sent. */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { operation: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.operation} needs another route: ${this.reason}`;
  }
}

export class BackendUnavailable extends Schema.TaggedError<BackendUnavailable>()(
  "BackendUnavailable",
  { backend: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.backend} cannot be reached: ${this.reason}`;
  }
}

export class Refused extends Schema.TaggedError<Refused>()("Refused", {
  backend: Schema.String,
  reason: Schema.String,
  status: optional(Schema.Int),
}) {
  override get message() {
    return `${this.backend} refused${this.status === undefined ? "" : ` (${this.status})`}: ${this.reason}`;
  }
}

/**
 * A write that may have happened: it reached the backend or the network, and no answer that can be
 * read came back. It may even happen later: a slow backend goes on after the hub stopped waiting.
 * Never said of a read, or of a write that surely changed nothing.
 */
export class OutcomeUnknown extends Schema.TaggedError<OutcomeUnknown>()(
  "OutcomeUnknown",
  { backend: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `this may have gone through, or still go through (${this.backend}: ${this.reason}): wait a minute and look in the chat, or ask the person to, before doing it again`;
  }
}

export class NoSuchBackend extends Schema.TaggedError<NoSuchBackend>()(
  "NoSuchBackend",
  { backend: Schema.String, running: Schema.Array(Schema.String) }
) {
  override get message() {
    return this.running.length === 0
      ? `no messages backend is running, so ${this.backend} is not either: start one, such as messages-bridges`
      : `no backend ${this.backend} is running; running: ${this.running.join(", ")}`;
  }
}

/**
 * A write's input named a chat, network, recipient or file other than the one its id points to.
 * What a person approved is what the input shows, so a write whose shown recipient is not the real
 * one is refused before it reaches the network.
 */
export class NotWhatWasShown extends Schema.TaggedError<NotWhatWasShown>()(
  "NotWhatWasShown",
  {
    actual: Schema.String,
    field: Schema.String,
    id: Schema.String.annotate({
      description: "The chat, account or person the write is about.",
    }),
    shown: Schema.String,
  }
) {
  // Names stay in the fields: a failure's message reaches wide events.
  override get message() {
    return `the call's ${this.field} for ${this.id} is not what the network or storage has: nothing was sent`;
  }
}

/** More writes to people than a person's pace allows; nothing was sent. */
export class TooFast extends Schema.TaggedError<TooFast>()("TooFast", {
  /** The account whose pace it is, as messages::accounts::list names it: each keeps its own. */
  account: Schema.String,
  network: Schema.String,
  retry_after_seconds: Schema.Int,
}) {
  override get message() {
    return `that is faster than a person writes as ${this.account} on ${this.network}: try again in ${this.retry_after_seconds} seconds, or raise the pace in the messages settings`;
  }
}

export class BadId extends Schema.TaggedError<BadId>()("BadId", {
  id: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `${JSON.stringify(this.id)} is not an id messages gave out: ${this.reason}`;
  }
}

/**
 * No chat named as the person's own (`MESSAGES_OWN_CHATS`) holds nobody but the account now, as
 * its backend reports it: none is named, each has someone else in it, or none could be read.
 * Nothing was sent.
 */
export class NoOwnChat extends Schema.TaggedError<NoOwnChat>()("NoOwnChat", {
  reason: Schema.String,
}) {
  override get message() {
    return `no chat of the person's own to send to: ${this.reason}; nothing was sent`;
  }
}

/** What a backend's reads fail with. */
export const BackendFailure = Schema.Union([
  NotSupported,
  BackendUnavailable,
  Refused,
]);

/** What a backend's writes fail with. */
export const BackendWriteFailure = Schema.Union([
  ...BackendFailure.members,
  OutcomeUnknown,
]);
