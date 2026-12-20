// What the person deciding a held write reads in approval-gate, one line per call: what it does,
// in which chat or as which account (ids start with their backend, the network is named too),
// which of the person's accounts sends it (its own number or handle beside its id, else its id),
// who receives it, every word it would send, quoted, and every file by name, type and size. Built
// from the call's arguments alone: nothing is looked up, and nothing changes.
import { createHash } from "node:crypto";

import { implementDescription } from "person-approval";

import {
  describeAdmins,
  describeBlock,
  describeCall,
  describeCreate,
  describeEdit,
  describeForward,
  describeLeave,
  describeLocation,
  describeMarkRead,
  describeMembers,
  describePin,
  describePoll,
  describeProfile,
  describeReact,
  describeRemove,
  describeReport,
  describeSend,
  describeStart,
  describeStory,
  describeTyping,
  describeUpdate,
} from "./contracts.ts";
import type {
  callsStart,
  chatsAdmins,
  chatsCreate,
  chatsLeave,
  chatsMembers,
  chatsStart,
  chatsUpdate,
  edit,
  forward,
  locationsShare,
  markRead,
  peopleBlock,
  pin,
  pollsCreate,
  profileUpdate,
  react,
  remove,
  report,
  send,
  storiesPost,
  typing,
} from "./contracts.ts";
import { fromParts } from "./shown.ts";

type In<S extends { readonly input: { readonly Type: unknown } }> =
  S["input"]["Type"];

/** Words as they would be sent: quoted, a line break shown as `\n`. */
const quoted = (text: string) => JSON.stringify(text);

// Show a stable reference for UUIDs in sender fields so equally named accounts remain
// distinguishable. The approval and dispatch checks still use the full, unmodified id.
const senderLabel = (value: string) =>
  value.replaceAll(
    /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/giu,
    (uuid) => `#${createHash("sha256").update(uuid).digest("hex").slice(0, 12)}`
  );

/**
 * A chat as the call names it: its id, its title, its network, which of the person's accounts it
 * is written from, and who receives what is written.
 */
const chatOf = (input: {
  readonly chat: string;
  readonly from: string;
  readonly network: string;
  readonly recipients?: string;
  readonly to: string;
}) =>
  `chat ${input.chat} (${input.to}, ${input.network}, from ${senderLabel(input.from)}${input.recipients === undefined ? "" : `, seen by ${input.recipients}`})`;
const inChatOf = (input: Parameters<typeof chatOf>[0]) => `in ${chatOf(input)}`;

const asAccountOf = (input: {
  readonly account: string;
  readonly from: string;
  readonly network: string;
}) => {
  // The account's own number or handle as the call names it beside its id, which is the account's.
  const { name } = fromParts(input.from);
  return `as account ${senderLabel(input.account)}${name === undefined ? "" : ` (${senderLabel(name)})`} on ${input.network}`;
};

const named = (person: { readonly id: string; readonly name: string }) =>
  `${person.name} (${person.id})`;

/** People a call names, or nobody. */
const namesOr = (
  people: readonly { readonly id: string; readonly name: string }[] = []
) => people.map(named).join(", ") || "nobody";

/** A size as a person reads it. */
const sizeOf = (bytes: number) => {
  if (bytes < 1000) {
    return `${bytes} bytes`;
  }
  return bytes < 1_000_000
    ? `${(bytes / 1000).toFixed(1)} kB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
};

/** A file as the call names it: its name, type and size. */
const fileOf = (file: {
  readonly file_name: string;
  readonly mime_type: string;
  readonly size_bytes: number;
}) =>
  `the file ${quoted(file.file_name)} (${file.mime_type}, ${sizeOf(file.size_bytes)})`;

const sendWhat = (input: In<typeof send>) => {
  if (input.attachment === undefined) {
    return `Send ${input.text === undefined ? "nothing" : quoted(input.text)}`;
  }
  return `Send ${fileOf(input.attachment)}, ${input.text === undefined ? "with no caption" : `captioned ${quoted(input.text)}`}`;
};

export const describeSendLive = implementDescription(
  describeSend,
  (input: In<typeof send>) =>
    [
      sendWhat(input),
      ...(input.reply_to === undefined
        ? []
        : [`replying to message ${input.reply_to}`]),
      inChatOf(input),
    ].join(", ")
);

export const describeEditLive = implementDescription(
  describeEdit,
  (input: In<typeof edit>) =>
    `Change message ${input.message} ${inChatOf(input)} to say ${quoted(input.text)}`
);

export const describeRemoveLive = implementDescription(
  describeRemove,
  (input: In<typeof remove>) =>
    `Delete message ${input.message} ${inChatOf(input)}, ${input.for_everyone === false ? "only the person's own copy" : "for everyone"}`
);

export const describeReactLive = implementDescription(
  describeReact,
  (input: In<typeof react>) =>
    `${input.remove === true ? "Take away the reaction" : "React with"} ${quoted(input.reaction)} ${input.remove === true ? "from" : "to"} message ${input.message} ${inChatOf(input)}`
);

export const describeMembersLive = implementDescription(
  describeMembers,
  (input: In<typeof chatsMembers>) =>
    `Add ${namesOr(input.add)}, remove ${namesOr(input.remove)} ${inChatOf(input)}`
);

export const describeLeaveLive = implementDescription(
  describeLeave,
  (input: In<typeof chatsLeave>) => `Leave the group ${inChatOf(input)}`
);

export const describePinLive = implementDescription(
  describePin,
  (input: In<typeof pin>) =>
    `${input.pinned ? "Pin" : "Unpin"} message ${input.message} ${inChatOf(input)}`
);

export const describePollLive = implementDescription(
  describePoll,
  (input: In<typeof pollsCreate>) =>
    `Start a poll ${inChatOf(input)}: ${quoted(input.question)}, choices ${input.choices.map(quoted).join(", ")}`
);

export const describeCallLive = implementDescription(
  describeCall,
  (input: In<typeof callsStart>) =>
    `Start a ${input.video === true ? "video" : "voice"} call ${inChatOf(input)}`
);

export const describeStartLive = implementDescription(
  describeStart,
  (input: In<typeof chatsStart>) => {
    const { person } = input;
    const handle =
      person.id ?? person.phone ?? person.email ?? person.username ?? "";
    return [
      `Open a direct chat with ${person.name}${handle === "" ? "" : ` (${handle})`} ${asAccountOf(input)}`,
      ...(input.text === undefined ? [] : [`sending ${quoted(input.text)}`]),
    ].join(", ");
  }
);

export const describeCreateLive = implementDescription(
  describeCreate,
  (input: In<typeof chatsCreate>) =>
    [
      `Create the group ${quoted(input.title)} with ${input.people.map(named).join(", ")} ${asAccountOf(input)}`,
      ...(input.text === undefined ? [] : [`sending ${quoted(input.text)}`]),
    ].join(", ")
);

export const describeBlockLive = implementDescription(
  describeBlock,
  (input: In<typeof peopleBlock>) =>
    `${input.blocked ? "Block" : "Unblock"} ${named(input.person)} ${asAccountOf(input)}`
);

export const describeProfileLive = implementDescription(
  describeProfile,
  (input: In<typeof profileUpdate>) =>
    `Change the profile ${asAccountOf(input)}: ${[
      ...(input.name === undefined ? [] : [`name ${quoted(input.name)}`]),
      ...(input.about === undefined ? [] : [`about ${quoted(input.about)}`]),
      ...(input.photo === undefined
        ? []
        : [`a new photo, ${fileOf(input.photo)}`]),
    ].join(", ")}`
);

export const describeStoryLive = implementDescription(
  describeStory,
  (input: In<typeof storiesPost>) =>
    [
      `Post a story ${asAccountOf(input)}: ${fileOf(input.attachment)}`,
      ...(input.text === undefined ? [] : [`saying ${quoted(input.text)}`]),
    ].join(", ")
);

export const describeUpdateLive = implementDescription(
  describeUpdate,
  (input: In<typeof chatsUpdate>) => {
    const changes = [
      ...(input.title === undefined ? [] : [`name ${quoted(input.title)}`]),
      ...(input.description === undefined
        ? []
        : [`description ${quoted(input.description)}`]),
      ...(input.disappearing_seconds === undefined
        ? []
        : [
            input.disappearing_seconds === null
              ? "messages no longer disappear"
              : `messages disappear after ${input.disappearing_seconds} seconds`,
          ]),
    ];
    return `Change the ${chatOf(input)}: ${changes.join(", ")}`;
  }
);

export const describeMarkReadLive = implementDescription(
  describeMarkRead,
  (input: In<typeof markRead>) =>
    `Mark read ${inChatOf(input)}${input.message === undefined ? "" : `, up to message ${input.message}`}; the others may see it was read`
);

export const describeTypingLive = implementDescription(
  describeTyping,
  (input: In<typeof typing>) =>
    `${input.typing ? "Show" : "Stop showing"} the others ${inChatOf(input)} that the person is typing`
);

export const describeLocationLive = implementDescription(
  describeLocation,
  (input: In<typeof locationsShare>) =>
    `Share the location ${input.latitude}, ${input.longitude}${input.name === undefined ? "" : ` (${quoted(input.name)})`} ${inChatOf(input)}`
);

export const describeAdminsLive = implementDescription(
  describeAdmins,
  (input: In<typeof chatsAdmins>) =>
    `Make ${namesOr(input.add)} admins, and ${namesOr(input.remove)} plain members again, ${inChatOf(input)}`
);

export const describeReportLive = implementDescription(
  describeReport,
  (input: In<typeof report>) =>
    `Report ${input.message === undefined ? "the chat itself" : `message ${input.message}`} to ${input.network}'s moderators, ${inChatOf(input)}`
);

export const describeForwardLive = implementDescription(
  describeForward,
  (input: In<typeof forward>) =>
    `Forward message ${input.message} of chat ${input.from_chat} to ${chatOf(input)}`
);

export const descriptions = [
  describeSendLive,
  describeEditLive,
  describeRemoveLive,
  describeReactLive,
  describeMembersLive,
  describeLeaveLive,
  describePinLive,
  describePollLive,
  describeCallLive,
  describeStartLive,
  describeCreateLive,
  describeBlockLive,
  describeProfileLive,
  describeStoryLive,
  describeUpdateLive,
  describeMarkReadLive,
  describeTypingLive,
  describeLocationLive,
  describeAdminsLive,
  describeReportLive,
  describeForwardLive,
] as const;
