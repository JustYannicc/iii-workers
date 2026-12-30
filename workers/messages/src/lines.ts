// The lines a person approves a write by, for the five writes the backends carry (contracts.ts
// makes them with `asked`, which refuses a call whose line has no room for all that decides it).
// First what happens, then whom it reaches, then the chat and the account. Only words the card
// shows beside the line are ever cut, and it says so: a text, a chat's title, a group's names.
import {
  bare,
  count,
  cut,
  cutName,
  cutSized,
  exact,
  line,
  moment,
  nothing,
  own,
  shorter,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import {
  fromParts,
  NOBODY_ELSE,
  seenBy,
  senderLabel,
  NOT_KNOWN,
} from "./approval-labels.ts";
import { displayName, reference, shortReference } from "./display.ts";
import type { MessageKind } from "./model.ts";
import { tooLate } from "./too-late.ts";

interface InChat {
  readonly chat: string;
  readonly from: string;
  readonly network: string;
  readonly recipients?: string;
  readonly to: string;
}

const NETWORKS: ReadonlyMap<string, Said> = new Map([
  ["signal", own("Signal")],
  ["telegram", own("Telegram")],
  ["whatsapp", own("WhatsApp")],
  ["x", own("X")],
]);
const networkSaid = (network: string) =>
  NETWORKS.get(network.toLowerCase()) ?? exact(network);

/** An id, or, where room is short, its reference, a digest that tells it from any other. */
const idSaid = (id: string) =>
  shorter(bare(reference(id)), bare(shortReference(id)));

/** How recipients.ts begins those of several, then the first of them, whom it may have cut itself. */
const GROUP =
  /^a (?<kind>chat|group) of (?<many>\d+) besides the account(?:: (?<names>.*))?$/su;

/** Somebody by name, and the number or handle that tells them from anybody of that name. */
const PERSON = /^(?<name>.+) \((?<handle>[^()]+)\)$/su;
/** One person. Where room is short their name is cut, never what tells them apart. */
const personSaid = (words: string) => {
  const person = PERSON.exec(words)?.groups;
  return person?.name === undefined || person.handle === undefined
    ? exact(words)
    : shorter(
        exact(words),
        line`${cutName(person.name)} (${exact(person.handle)})`
      );
};

/**
 * Whom it reaches: one person, or how many a group has at least, since a bridge does not always know
 * every member, then its first names.
 */
const seenSaid = ({ network, recipients }: InChat) => {
  if (recipients === undefined || recipients === NOBODY_ELSE) {
    // The hub refuses such a call anywhere but in the person's own chat (shown.ts).
    return own("seen by nobody else");
  }
  if (recipients === NOT_KNOWN) {
    return own("seen by others who are not known here");
  }
  const group = GROUP.exec(recipients)?.groups;
  if (group?.many === undefined) {
    return line`seen by ${personSaid(seenBy(network, recipients))}`;
  }
  const many = line`seen by ${group.kind === "group" ? own("a group of at least ") : own("at least ")}${count(Number(group.many), "other")}`;
  return group.names === undefined
    ? many
    : line`${many}: ${cutName(seenBy(network, group.names))}`;
};

/** Where it happens, whom it reaches, and as which of the person's accounts. */
const inChat = (input: InChat) => {
  // The hub compares title and network without the space around them, so none may fill the line.
  const { chat } = input;
  const [from, network, to] = [
    input.from.trim(),
    input.network.trim(),
    input.to.trim(),
  ];
  const native = chat.slice(chat.indexOf(":") + 1);
  const title = displayName(to, chat, native);
  return line`in ${title === undefined ? line`a ${networkSaid(network)} contact` : cutName(reference(title))} on ${networkSaid(network)}, ${seenSaid(input)}, chat ${idSaid(chat)}. As ${shorter(exact(senderLabel(from)), exact(senderLabel(fromParts(from).id)))}`;
};

/** What follows the length of a text that was cut. */
const CHARACTERS = shorter(own(" characters"), nothing);

const KILO = 1000;
const MEGA = 1_000_000;
/** A size as a person reads it. */
const sizeSaid = (bytes: number) => {
  if (bytes < KILO) {
    return count(bytes, "byte");
  }
  return bytes < MEGA
    ? line`${Number((bytes / KILO).toFixed(1))} kB`
    : line`${Number((bytes / MEGA).toFixed(1))} MB`;
};

interface Send extends InChat {
  readonly attachment?: {
    readonly file: { readonly bucket: string; readonly key: string };
    readonly file_name: string;
    readonly mime_type: string;
    readonly size_bytes: number;
  };
  readonly reply_to?: string;
  readonly text?: string;
}
/** Where messages::attachments::get keeps a received file (files.ts): its name there says nothing. */
const RECEIVED = /^attachments\/(?:[a-z]+\/)?[0-9a-f]{64}$/u;
/** How much of a file's name in storage a line shows, and how much where room is shortest. */
const NAME_START = /^.{0,40}/su;
const SHORTEST_START = /^.{0,16}/su;
const startOf = (name: string, most: RegExp) => {
  const start = most.exec(name)?.[0] ?? "";
  return start === name ? name : `${start}…`;
};
const characters = new Intl.Segmenter("en", { granularity: "grapheme" });
const lettersOf = (name: string) =>
  Array.from(characters.segment(name), ({ segment }) => segment);
/** As much of `stored` as `most` takes, from where it differs when its start is the shown name's too. */
const tellingPart = (stored: string, shown: string, most: RegExp) => {
  const start = startOf(stored, most);
  if (start === stored || !shown.startsWith(start.slice(0, -1))) {
    return start;
  }
  const letters = lettersOf(stored);
  const others = lettersOf(shown);
  const at = letters.findIndex((letter, index) => letter !== others[index]);
  // The shown name has all of it, and more behind it.
  if (at === -1) {
    return start;
  }
  return `…${startOf(letters.slice(at).join(""), most)}`;
};
/**
 * Where a file lies in storage. The name it has there is said by itself where the call shows another
 * one: that is what gives a wrong file away, and a place is cut at its end.
 */
const placeSaid = (
  shown: string,
  { bucket, key }: { readonly bucket: string; readonly key: string }
) => {
  // Of an odd key, such as one that ends with a slash, the last part that says something.
  const stored =
    key.split("/").findLast((part) => !["", ".", ".."].includes(part)) ?? key;
  if (stored === shown || RECEIVED.test(key)) {
    return line` from ${cutName(`${bucket}/${key}`)}`;
  }
  const place = `${bucket}/${key}`;
  const folder = place.endsWith(`/${stored}`)
    ? place.slice(0, -stored.length - 1)
    : place;
  const long = tellingPart(stored, shown, NAME_START);
  return shorter(
    line`, stored as ${exact(long)} in ${cutName(folder)}`,
    line` from ${exact(`…/${long}`)}`,
    line` from ${exact(`…/${tellingPart(stored, shown, SHORTEST_START)}`)}`
  );
};

export const sendLine = (input: Send) => {
  const { attachment, reply_to, text = "" } = input;
  const caption =
    text === ""
      ? shorter(own(" without a caption"), own(", no caption"))
      : shorter(own(" with the caption "), own(", saying "));
  // The hub compares its type and size with what storage holds; its name is the caller's to choose, so
  // the line also says where the file lies, which is not.
  const file =
    attachment === undefined
      ? nothing
      : line`the file ${exact(attachment.file_name)} (${cutName(attachment.mime_type)}, ${sizeSaid(attachment.size_bytes)})${placeSaid(attachment.file_name, attachment.file)}${caption}`;
  const answers =
    reply_to === undefined
      ? nothing
      : line`${shorter(own(" as an answer to message "), own(", answering "))}${idSaid(reply_to)}`;
  return line`Send ${file}${text === "" ? nothing : cutSized(text, CHARACTERS)}${answers} ${inChat(input)}`;
};
export const sendWrong = ({ attachment, text = "" }: Send) =>
  attachment === undefined && text === ""
    ? "a message needs a text or a file"
    : undefined;

interface OnMessage extends InChat {
  readonly message: string;
}

interface OwnMessage extends OnMessage {
  readonly message_kind?: MessageKind;
  readonly message_text?: string;
  readonly sent_at: string;
}
/** From how many characters on a caller may give only the start of a message's text. */
const START_LENGTH = 30;
/**
 * Whether what a call gives of a message's text may be only its start. A shorter one is all of it,
 * or the hub refuses the call (own-message.ts). Blanks in front of it do not count.
 */
export const isStart = (text: string) =>
  text.trimStart().length >= START_LENGTH;

/** Whether a message of that kind is words and nothing else, so that the line says nothing of it. */
export const isWords = (kind: MessageKind) =>
  kind === "text" || kind === "notice";
/** What goes with a message beside its words, which a deletion takes too. */
const HELD: Readonly<Record<MessageKind, Said>> = {
  audio: shorter(own(", with an audio file"), own(", an audio file")),
  file: shorter(own(", with a file"), own(", a file")),
  image: shorter(own(", with a picture"), own(", a picture")),
  location: shorter(own(", with a location"), own(", a location")),
  notice: nothing,
  other: shorter(
    own(", with something not known here"),
    own(", unknown content")
  ),
  sticker: shorter(own(", with a sticker"), own(", a sticker")),
  text: nothing,
  video: shorter(own(", with a video"), own(", a video")),
  voice: shorter(own(", with a voice note"), own(", a voice note")),
};

/** What a message says, in quotes: all of it, or how it begins. */
const wordsSaid = (text: string) =>
  line`${isStart(text) ? own("beginning ") : nothing}${cut(text.trim())}`;

/**
 * One of the person's own messages, by how it begins and when it was sent, which the hub holds to
 * the message of that id (own-message.ts); the id says nothing to a person, and stands on the card.
 */
const messageSaid = ({ message_kind, message_text, sent_at }: OwnMessage) => {
  const held = message_kind === undefined ? nothing : HELD[message_kind];
  const sent = line`${held}${shorter(own(", sent "), own(", "))}${moment(sent_at)}`;
  if (message_text === undefined) {
    const missing =
      message_kind === undefined
        ? shorter(
            own("what it holds is not given here"),
            own("content not given")
          )
        : shorter(own("its text is not given here"), own("text not given"));
    return line`a message${sent} (${missing}),`;
  }
  return message_text.trim() === ""
    ? line`the message without text${sent},`
    : line`the message ${wordsSaid(message_text)}${sent},`;
};

export const editLine = (input: OwnMessage & { readonly text: string }) =>
  line`Change ${messageSaid(input)} to say ${cutSized(input.text, CHARACTERS)} ${inChat(input)}`;

export const editWrong = (input: OwnMessage) => tooLate("edit", input);

export const removeLine = (input: OwnMessage) =>
  line`Delete ${messageSaid(input)} for everyone ${inChat(input)}`;
export const removeWrong = (
  input: OwnMessage & { readonly for_everyone?: boolean }
) =>
  input.for_everyone === false
    ? "here a message is deleted for everyone; the network's own app deletes it for the person alone"
    : tooLate("delete", input);

/** A message somebody may have sent, by its id and what it says, which the hub holds to it. */
const anyMessageSaid = (message: string, text: string | undefined) => {
  if (text === undefined) {
    return line`message ${idSaid(message)}${shorter(own(" (its text is not given here)"), own(" (text not given)"))}`;
  }
  const says = text.trim() === "" ? own("without text") : wordsSaid(text);
  return line`message ${bare(shortReference(message))} (${says})`;
};

export const reactLine = (
  input: OnMessage & {
    readonly message_text?: string;
    readonly reaction: string;
    readonly remove?: boolean;
  }
) => {
  const message = anyMessageSaid(input.message, input.message_text);
  return input.remove === true
    ? line`Take away the reaction ${exact(input.reaction)} from ${message} ${inChat(input)}`
    : line`React with ${exact(input.reaction)} to ${message} ${inChat(input)}`;
};

interface MarkRead extends InChat {
  readonly message?: string;
  readonly message_text?: string;
}
export const markReadLine = (input: MarkRead) =>
  line`Mark read, which the others may see, up to ${input.message === undefined ? own("the newest message") : anyMessageSaid(input.message, input.message_text)} ${inChat(input)}`;
export const markReadWrong = ({ message, message_text }: MarkRead) =>
  message === undefined && message_text !== undefined
    ? "message_text says what message reads, and no message is given"
    : undefined;
