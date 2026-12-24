import { Option, Schema } from "effect";
import type { Attachment, Message } from "messages/backend";

// Room events as messages of the model: `m.room.message` (text, notices, media, locations) and
// `m.sticker`. An edit (`m.replace`) is not a message of its own: it changes the message it
// replaces when both are read together. Reactions (`m.reaction`) read with a page are put on the
// messages they react to. A redacted message is deleted, with nothing left of what it said. An
// event's content is read through the schemas below, each part on its own, so a part this version
// does not know is left out rather than failing the page.
import type { Building } from "./building.ts";
import type { RoomEvent } from "./matrix.ts";
import { personOf } from "./portals.ts";

type Kind = Message["kind"];
type AttachmentKind = Attachment["kind"];

const KINDS = new Map<string, Kind>([
  ["m.audio", "audio"],
  ["m.emote", "text"],
  ["m.file", "file"],
  ["m.image", "image"],
  ["m.location", "location"],
  ["m.notice", "notice"],
  ["m.text", "text"],
  ["m.video", "video"],
]);
const MEDIA = new Map<string, AttachmentKind>([
  ["m.audio", "audio"],
  ["m.file", "file"],
  ["m.image", "image"],
  ["m.video", "video"],
]);

const Text = Schema.optionalKey(Schema.String);
const Count = Schema.optionalKey(Schema.Finite);

/** What a message's content says, as far as the model reads it. */
const Said = Schema.Struct({
  body: Text,
  filename: Text,
  msgtype: Text,
  "org.matrix.msc3245.voice": Schema.optionalKey(Schema.Unknown),
  url: Text,
});
const Info = Schema.Struct({
  duration: Count,
  h: Count,
  mimetype: Text,
  size: Count,
  w: Count,
});
const Relates = Schema.Struct({
  event_id: Text,
  key: Text,
  "m.in_reply_to": Schema.optionalKey(Schema.Struct({ event_id: Text })),
  rel_type: Text,
});
const NewContent = Schema.Struct({ body: Text });
const Bundled = Schema.Struct({
  "m.replace": Schema.optionalKey(
    Schema.Struct({
      content: Schema.optionalKey(
        Schema.Struct({ "m.new_content": Schema.optionalKey(NewContent) })
      ),
    })
  ),
});

const read =
  <A, I>(schema: Schema.Codec<A, I>, empty: A) =>
  (value: RoomEvent["content"][string]) =>
    Option.getOrElse(Schema.decodeUnknownOption(schema)(value), () => empty);

const saidIn = (each: RoomEvent) => read(Said, {})(each.content);
const infoIn = (each: RoomEvent) => read(Info, {})(each.content.info);
const relatesIn = (each: RoomEvent) =>
  read(Relates, {})(each.content["m.relates_to"]);

/** The parts of a message's content the backend uses: what it says, its file and its type. */
export const contentOf = (each: RoomEvent) => ({
  ...saidIn(each),
  info: infoIn(each),
});

/** The id `attachments::get` takes: the room and the event that holds the file. */
export const attachmentId = (room: string, eventId: string) =>
  `${encodeURIComponent(room)}/${encodeURIComponent(eventId)}`;

/** The room and event of an attachment id, or none. */
export const attachmentParts = (id: string) => {
  const [room, eventId, ...rest] = id.split("/");
  if (room === undefined || eventId === undefined || rest.length > 0) {
    return;
  }
  return {
    eventId: decodeURIComponent(eventId),
    room: decodeURIComponent(room),
  };
};

/** What an event relates to, as it says. */
export const relation = (each: RoomEvent) => {
  const related = relatesIn(each);
  return {
    key: related.key,
    replyTo: related["m.in_reply_to"]?.event_id,
    target: related.event_id,
    type: related.rel_type,
  };
};

/** Whether an event replaces another: an edit. */
export const isEdit = (each: RoomEvent) => relation(each).type === "m.replace";

/** The reply fallback a client quotes above its answer, taken off. */
const withoutFallback = (body: string) => {
  const lines = body.split("\n");
  if (lines[0]?.startsWith("> ") !== true) {
    return body;
  }
  const end = lines.findIndex((line) => !line.startsWith(">"));
  return end === -1 ? body : lines.slice(end).join("\n").replace(/^\n/u, "");
};

const kindOf = (each: RoomEvent): Kind => {
  if (each.type === "m.sticker") {
    return "sticker";
  }
  const said = saidIn(each);
  const msgtype = said.msgtype ?? "";
  if (msgtype === "m.audio" && said["org.matrix.msc3245.voice"] !== undefined) {
    return "voice";
  }
  return KINDS.get(msgtype) ?? "other";
};

const whole = (value: number | undefined) =>
  value !== undefined && Number.isInteger(value) ? value : undefined;

const attachmentOf = (
  room: string,
  each: RoomEvent,
  kind: Kind
): Attachment[] => {
  const said = saidIn(each);
  const media =
    kind === "sticker" || kind === "voice"
      ? kind
      : MEDIA.get(said.msgtype ?? "");
  if (media === undefined || said.url === undefined) {
    return [];
  }
  const info = infoIn(each);
  const attachment: Building<Attachment> = {
    id: attachmentId(room, each.event_id),
    kind: media,
  };
  const name = said.filename ?? said.body;
  if (name !== undefined) {
    attachment.file_name = name;
  }
  if (info.mimetype !== undefined) {
    attachment.mime_type = info.mimetype;
  }
  const size = whole(info.size);
  if (size !== undefined) {
    attachment.size_bytes = size;
  }
  const width = whole(info.w);
  if (width !== undefined) {
    attachment.width = width;
  }
  const height = whole(info.h);
  if (height !== undefined) {
    attachment.height = height;
  }
  if (info.duration !== undefined) {
    attachment.duration_seconds = info.duration / 1000;
  }
  return [attachment];
};

/** What a message says: its body, the caption of a file, nothing for a file without one. */
const textOf = (
  each: RoomEvent,
  kind: Kind,
  attachments: readonly Attachment[]
) => {
  const said = saidIn(each);
  if (said.body === undefined) {
    return;
  }
  if (attachments.length > 0) {
    return said.filename !== undefined && said.filename !== said.body
      ? said.body
      : undefined;
  }
  return kind === "sticker" ? undefined : withoutFallback(said.body);
};

export interface Seen {
  readonly room: string;
  readonly account: string;
  readonly names: ReadonlyMap<string, string>;
  readonly self: (sender: string) => boolean;
}

/** The newest edit's text, where the homeserver bundles it with the message it replaces. */
const bundledEdit = (each: RoomEvent) =>
  read(Bundled, {})(each.unsigned?.["m.relations"])["m.replace"]?.content?.[
    "m.new_content"
  ]?.body;

/** One message event as a message of the model. */
export const messageOf = (seen: Seen, each: RoomEvent): Message => {
  const kind = kindOf(each);
  const deleted = each.unsigned?.redacted_because !== undefined;
  const message: Building<Message> = {
    account: seen.account,
    attachments: deleted ? [] : attachmentOf(seen.room, each, kind),
    chat: seen.room,
    from_me: seen.self(each.sender),
    id: each.event_id,
    kind: deleted ? "other" : kind,
    reactions: [],
    sender: personOf(each.sender, seen.names, seen.self),
    sent_at: new Date(each.origin_server_ts).toISOString(),
  };
  if (deleted) {
    message.deleted = true;
    return message;
  }
  const said = bundledEdit(each) ?? textOf(each, kind, message.attachments);
  if (said !== undefined) {
    message.text = said;
  }
  const { replyTo } = relation(each);
  if (replyTo !== undefined) {
    message.reply_to = replyTo;
  }
  return message;
};

/** A message with a reaction or an edit read beside it applied. */
const applied = (target: Message, each: RoomEvent): Message | undefined => {
  const related = relation(each);
  if (
    each.type === "m.reaction" &&
    related.type === "m.annotation" &&
    related.key !== undefined
  ) {
    return {
      ...target,
      reactions: [
        ...target.reactions,
        { person: each.sender, reaction: related.key },
      ],
    };
  }
  if (!isEdit(each)) {
    return;
  }
  const replaced = read(NewContent, {})(each.content["m.new_content"]).body;
  const editedAt = new Date(each.origin_server_ts).toISOString();
  return replaced !== undefined &&
    (target.edited_at === undefined || target.edited_at < editedAt)
    ? { ...target, edited_at: editedAt, text: replaced }
    : undefined;
};

/**
 * A page of events as messages, newest first: edits applied to what they replace, reactions put
 * on what they react to, both left out as messages of their own. A deleted message gets nothing
 * back, since the homeserver may still keep its edits, and nobody else's edit changes a message.
 */
export const pageOf = (seen: Seen, events: readonly RoomEvent[]): Message[] => {
  const shown = events.filter(
    (each) =>
      (each.type === "m.room.message" || each.type === "m.sticker") &&
      !isEdit(each)
  );
  const messages = new Map(
    shown.map((each) => [each.event_id, messageOf(seen, each)])
  );
  const authors = new Map(shown.map((each) => [each.event_id, each.sender]));
  // An edit by the person's account counts for any message: what they wrote on their phone can come
  // from a ghost not known as theirs (WhatsApp names one by an id of its own, not the number).
  const mayEdit = (author: string | undefined, sender: string) =>
    author === sender || seen.self(sender);
  for (const each of events) {
    const { target } = relation(each);
    const found = target === undefined ? undefined : messages.get(target);
    const changed =
      found === undefined ||
      found.deleted === true ||
      each.unsigned?.redacted_because !== undefined ||
      (isEdit(each) && !mayEdit(authors.get(found.id), each.sender))
        ? undefined
        : applied(found, each);
    if (changed !== undefined) {
      messages.set(changed.id, changed);
    }
  }
  return [...messages.values()].toSorted(
    (a, b) => Date.parse(b.sent_at) - Date.parse(a.sent_at)
  );
};
