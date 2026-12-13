/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Beeper Desktop's answers as this worker reads them, and how each becomes the messages model.
// Only the fields used are decoded; Beeper adds fields between releases and those are ignored.
// Shapes from @beeper/desktop-api 6.0.0's types.
import { pipe, Predicate, Record, Schema } from "effect";
import {
  Account,
  Attachment,
  Chat,
  HistoryCursors,
  Message,
  Person,
} from "messages/backend";

const opt = <S extends Schema.Top>(schema: S) => Schema.optionalKey(schema);

export const User = Schema.Struct({
  email: opt(Schema.String),
  fullName: opt(Schema.String),
  id: Schema.String,
  isSelf: opt(Schema.Boolean),
  phoneNumber: opt(Schema.String),
  username: opt(Schema.String),
});

const BeeperAttachment = Schema.Struct({
  duration: opt(Schema.Finite),
  fileName: opt(Schema.String),
  fileSize: opt(Schema.Finite),
  id: opt(Schema.String),
  isGif: opt(Schema.Boolean),
  isSticker: opt(Schema.Boolean),
  isVoiceNote: opt(Schema.Boolean),
  mimeType: opt(Schema.String),
  size: opt(
    Schema.Struct({ height: opt(Schema.Finite), width: opt(Schema.Finite) })
  ),
  srcURL: opt(Schema.String),
  type: Schema.String,
});

export const BeeperMessage = Schema.Struct({
  accountID: Schema.String,
  attachments: opt(Schema.Array(BeeperAttachment)),
  chatID: Schema.String,
  editedTimestamp: opt(Schema.String),
  id: Schema.String,
  isDeleted: opt(Schema.Boolean),
  isSender: opt(Schema.Boolean),
  isUnread: opt(Schema.Boolean),
  linkedMessageID: opt(Schema.String),
  reactions: opt(
    Schema.Array(
      Schema.Struct({
        participantID: Schema.String,
        reactionKey: Schema.String,
      })
    )
  ),
  senderID: Schema.String,
  senderName: opt(Schema.String),
  sendStatus: opt(Schema.Struct({ status: Schema.String })),
  text: opt(Schema.String),
  timestamp: Schema.String,
  type: opt(Schema.String),
});
export type BeeperMessage = typeof BeeperMessage.Type;

/**
 * What a chat's network allows, as Beeper's bridges declare it: -2 refused, -1 dropped, 0 not
 * supported, 1 partly, 2 fully. Above 0 the network does it.
 */
const Level = opt(Schema.Finite);
export const Capabilities = Schema.Struct({
  delete: Level,
  edit: Level,
  reaction: Level,
  reply: Level,
});

export const BeeperChat = Schema.Struct({
  accountID: Schema.String,
  capabilities: opt(Capabilities),
  id: Schema.String,
  isArchived: opt(Schema.Boolean),
  isLowPriority: opt(Schema.Boolean),
  isMuted: opt(Schema.Boolean),
  isPinned: opt(Schema.Boolean),
  isReadOnly: opt(Schema.Boolean),
  lastActivity: opt(Schema.String),
  network: Schema.String,
  participants: Schema.Struct({
    items: Schema.Array(User),
    total: Schema.Finite,
  }),
  preview: opt(BeeperMessage),
  title: Schema.String,
  type: Schema.String,
  unreadCount: Schema.Finite,
});

export const BeeperAccount = Schema.Struct({
  accountID: Schema.String,
  network: opt(Schema.String),
  status: Schema.String,
  statusText: opt(Schema.String),
  user: opt(User),
});

/** A page of Beeper's cursor listings. */
export const pageOf = <S extends Schema.Top>(item: S) =>
  Schema.Struct({
    hasMore: Schema.Boolean,
    items: Schema.Array(item),
    newestCursor: opt(Schema.NullOr(Schema.String)),
    oldestCursor: opt(Schema.NullOr(Schema.String)),
  });

/**
 * The model's `schema` read from `fields`: keys whose value is undefined are left out, as its
 * optional keys want, and what is left is decoded, so the result is what the schema says.
 */
export const given = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  schema: S,
  fields: { readonly [K in keyof S["Type"]]?: S["Type"][K] | undefined }
): S["Type"] =>
  Schema.decodeUnknownSync(schema)(
    pipe(fields, Record.filter(Predicate.isNotUndefined))
  );

export const person = (user: typeof User.Type): Person =>
  given(Person, {
    email: user.email,
    id: user.id,
    is_self: user.isSelf,
    name: user.fullName,
    phone: user.phoneNumber,
    username: user.username,
  });

const STATUS = new Map<string, Account["status"]>([
  ["attention_required", "needs_person"],
  ["backfilling", "connecting"],
  ["connected", "connected"],
  ["connecting", "connecting"],
  ["connection_required", "needs_person"],
  ["disabled", "disconnected"],
  ["disconnected", "disconnected"],
  ["reconnect_required", "needs_person"],
]);

export const account = (each: typeof BeeperAccount.Type): Account =>
  given(Account, {
    backend: "beeper",
    id: each.accountID,
    network: each.network ?? each.accountID,
    note: each.statusText,
    self: each.user === undefined ? undefined : person(each.user),
    status: STATUS.get(each.status) ?? "disconnected",
  });

const attachmentKind = (
  each: typeof BeeperAttachment.Type
): Attachment["kind"] => {
  if (each.isSticker === true) {
    return "sticker";
  }
  if (each.isVoiceNote === true) {
    return "voice";
  }
  switch (each.type) {
    case "img": {
      return "image";
    }
    case "video":
    case "audio": {
      return each.type;
    }
    default: {
      return "file";
    }
  }
};

const whole = (value: number | undefined) =>
  value === undefined ? undefined : Math.round(value);

/**
 * An attachment's id: which message holds it and where, never Beeper's address for it. The
 * address is read from the message again when the file is fetched, so a caller can only ever
 * fetch what Beeper put in a message.
 */
export const attachmentId = (chat: string, message: string, index: number) =>
  Buffer.from(JSON.stringify([chat, message, index])).toString("base64url");

const AttachmentRef = Schema.fromJsonString(
  Schema.Tuple([Schema.String, Schema.String, Schema.Int])
);
const refOf = Schema.decodeUnknownOption(AttachmentRef);

/** Where an attachment id points: chat, message and position, or nothing for a made-up id. */
export const attachmentRef = (id: string) =>
  refOf(Buffer.from(id, "base64url").toString("utf-8"));

const attachment = (
  each: typeof BeeperAttachment.Type,
  index: number,
  where: { readonly chatID: string; readonly id: string }
): Attachment[] =>
  // An attachment Beeper gives no address for cannot be fetched, so it is not offered.
  each.srcURL === undefined
    ? []
    : [
        given(Attachment, {
          duration_seconds: each.duration,
          file_name: each.fileName,
          height: whole(each.size?.height),
          id: attachmentId(where.chatID, where.id, index),
          kind: attachmentKind(each),
          mime_type: each.mimeType,
          size_bytes: whole(each.fileSize),
          width: whole(each.size?.width),
        }),
      ];

const KIND = new Map<string, Message["kind"]>([
  ["AUDIO", "audio"],
  ["FILE", "file"],
  ["IMAGE", "image"],
  ["LOCATION", "location"],
  ["NOTICE", "notice"],
  ["STICKER", "sticker"],
  ["TEXT", "text"],
  ["VIDEO", "video"],
  ["VOICE", "voice"],
]);

const SEND_STATUS = new Map<string, NonNullable<Message["status"]>>([
  ["FAIL_PERMANENT", "failed"],
  ["FAIL_RETRIABLE", "pending"],
  ["PENDING", "pending"],
  ["SUCCESS", "sent"],
]);

export const message = (each: BeeperMessage): Message =>
  given(Message, {
    account: each.accountID,
    attachments: (each.attachments ?? []).flatMap((one, index) =>
      attachment(one, index, each)
    ),
    chat: each.chatID,
    deleted: each.isDeleted,
    edited_at: each.editedTimestamp,
    from_me: each.isSender ?? false,
    id: each.id,
    kind: KIND.get(each.type ?? "TEXT") ?? "other",
    reactions: (each.reactions ?? []).map((reaction) => ({
      person: reaction.participantID,
      reaction: reaction.reactionKey,
    })),
    reply_to: each.linkedMessageID,
    sender: given(Person, { id: each.senderID, name: each.senderName }),
    sent_at: each.timestamp,
    status:
      each.isSender === true && each.sendStatus !== undefined
        ? SEND_STATUS.get(each.sendStatus.status)
        : undefined,
    text: each.text,
    unread: each.isUnread,
  });

export const chat = (each: typeof BeeperChat.Type): Chat =>
  given(Chat, {
    account: each.accountID,
    archived: each.isArchived,
    id: each.id,
    kind: each.type === "group" ? ("group" as const) : ("direct" as const),
    last_activity: each.lastActivity,
    last_message:
      each.preview === undefined ? undefined : message(each.preview),
    low_priority: each.isLowPriority,
    muted: each.isMuted,
    network: each.network,
    participant_count: Math.round(each.participants.total),
    participants: each.participants.items.map(person),
    pinned: each.isPinned,
    read_only: each.isReadOnly,
    title: each.title,
    unread_count: Math.round(each.unreadCount),
  });

/** The cursors of a Beeper page as the model names them. */
export const cursors = (page: {
  readonly hasMore: boolean;
  readonly newestCursor?: string | null;
  readonly oldestCursor?: string | null;
}) =>
  given(Schema.Struct(HistoryCursors), {
    has_more: page.hasMore,
    newer: page.newestCursor ?? undefined,
    older: page.oldestCursor ?? undefined,
  });
