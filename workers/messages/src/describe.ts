// What the person deciding a held write reads in approval-gate, one line per call: what it does,
// in which chat or as which account (ids start with their backend, the network is named too),
// which of the person's accounts sends it (its own number or handle beside its id, else its id),
// who receives it, every word it would send, quoted, and every file by name, type and size. Built
// from the call's arguments alone: nothing is looked up, and nothing changes.
import { implementDescription } from "person-approval";
import { REFUSED } from "person-approval/line";

import {
  fromParts,
  named,
  namesOf,
  seenBy,
  senderLabel,
} from "./approval-labels.ts";
import {
  askedLines,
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
  forward,
  locationsShare,
  peopleBlock,
  pin,
  pollsCreate,
  profileUpdate,
  report,
  storiesPost,
  typing,
} from "./contracts.ts";
import { displayName, reference } from "./display.ts";
import { notCarriedBy } from "./model.ts";

type In<S extends { readonly input: { readonly Type: unknown } }> =
  S["input"]["Type"];

/** Words as they would be sent: quoted, a line break shown as `\n`. */
const quoted = (text: string) => JSON.stringify(text);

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
}) => {
  const native = input.chat.slice(input.chat.indexOf(":") + 1);
  const title =
    displayName(input.to, input.chat, native) ?? `a ${input.network} contact`;
  const seen =
    input.recipients === undefined
      ? ""
      : `, seen by ${seenBy(input.network, input.recipients)}`;
  return `chat ${reference(input.chat)} (${title}, ${input.network}, from ${senderLabel(input.from)}${seen})`;
};
/**
 * The line of a write no backend carries yet: that it is refused, before what it would have done, so
 * no cut hides it from a person whose gate asks them all the same.
 */
const refusedFirst =
  <I extends { readonly network: string }>(lineOf: (input: I) => string) =>
  (input: I) =>
    `${REFUSED}${notCarriedBy(input.network)}. ${lineOf(input)}`;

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

export const describeSendLive = implementDescription(
  describeSend,
  askedLines.send
);

export const describeEditLive = implementDescription(
  describeEdit,
  askedLines.edit
);

export const describeRemoveLive = implementDescription(
  describeRemove,
  askedLines.remove
);

export const describeReactLive = implementDescription(
  describeReact,
  askedLines.react
);

export const membersLine = (input: In<typeof chatsMembers>) =>
  `Add ${namesOf(input.network, input.add)}, remove ${namesOf(input.network, input.remove)} ${inChatOf(input)}`;
export const describeMembersLive = implementDescription(
  describeMembers,
  refusedFirst(membersLine)
);

export const leaveLine = (input: In<typeof chatsLeave>) =>
  `Leave the group ${inChatOf(input)}`;
export const describeLeaveLive = implementDescription(
  describeLeave,
  refusedFirst(leaveLine)
);

export const pinLine = (input: In<typeof pin>) =>
  `${input.pinned ? "Pin" : "Unpin"} message ${reference(input.message)} ${inChatOf(input)}`;
export const describePinLive = implementDescription(
  describePin,
  refusedFirst(pinLine)
);

export const pollLine = (input: In<typeof pollsCreate>) =>
  `Start a poll ${inChatOf(input)}: ${quoted(input.question)}, choices ${input.choices.map(quoted).join(", ")}`;
export const describePollLive = implementDescription(
  describePoll,
  refusedFirst(pollLine)
);

export const callLine = (input: In<typeof callsStart>) =>
  `Start a ${input.video === true ? "video" : "voice"} call ${inChatOf(input)}`;
export const describeCallLive = implementDescription(
  describeCall,
  refusedFirst(callLine)
);

export const startLine = (input: In<typeof chatsStart>) =>
  [
    `Open a direct chat with ${named(input.network, input.person)} ${asAccountOf(input)}`,
    ...(input.text === undefined ? [] : [`sending ${quoted(input.text)}`]),
  ].join(", ");
export const describeStartLive = implementDescription(
  describeStart,
  refusedFirst(startLine)
);

export const createLine = (input: In<typeof chatsCreate>) =>
  [
    `Create the group ${quoted(input.title)} with ${namesOf(input.network, input.people, "")} ${asAccountOf(input)}`,
    ...(input.text === undefined ? [] : [`sending ${quoted(input.text)}`]),
  ].join(", ");
export const describeCreateLive = implementDescription(
  describeCreate,
  refusedFirst(createLine)
);

export const blockLine = (input: In<typeof peopleBlock>) =>
  `${input.blocked ? "Block" : "Unblock"} ${named(input.network, input.person)} ${asAccountOf(input)}`;
export const describeBlockLive = implementDescription(
  describeBlock,
  refusedFirst(blockLine)
);

export const profileLine = (input: In<typeof profileUpdate>) =>
  `Change the profile ${asAccountOf(input)}: ${[
    ...(input.name === undefined ? [] : [`name ${quoted(input.name)}`]),
    ...(input.about === undefined ? [] : [`about ${quoted(input.about)}`]),
    ...(input.photo === undefined
      ? []
      : [`a new photo, ${fileOf(input.photo)}`]),
  ].join(", ")}`;
export const describeProfileLive = implementDescription(
  describeProfile,
  refusedFirst(profileLine)
);

export const storyLine = (input: In<typeof storiesPost>) =>
  [
    `Post a story ${asAccountOf(input)}: ${fileOf(input.attachment)}`,
    ...(input.text === undefined ? [] : [`saying ${quoted(input.text)}`]),
  ].join(", ");
export const describeStoryLive = implementDescription(
  describeStory,
  refusedFirst(storyLine)
);

export const updateLine = (input: In<typeof chatsUpdate>) => {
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
};
export const describeUpdateLive = implementDescription(
  describeUpdate,
  refusedFirst(updateLine)
);

export const describeMarkReadLive = implementDescription(
  describeMarkRead,
  askedLines.markRead
);

export const typingLine = (input: In<typeof typing>) =>
  `${input.typing ? "Show" : "Stop showing"} the others ${inChatOf(input)} that the person is typing`;
export const describeTypingLive = implementDescription(
  describeTyping,
  refusedFirst(typingLine)
);

export const locationLine = (input: In<typeof locationsShare>) =>
  `Share the location ${input.latitude}, ${input.longitude}${input.name === undefined ? "" : ` (${quoted(input.name)})`} ${inChatOf(input)}`;
export const describeLocationLive = implementDescription(
  describeLocation,
  refusedFirst(locationLine)
);

export const adminsLine = (input: In<typeof chatsAdmins>) =>
  `Make ${namesOf(input.network, input.add)} admins, and ${namesOf(input.network, input.remove)} plain members again, ${inChatOf(input)}`;
export const describeAdminsLive = implementDescription(
  describeAdmins,
  refusedFirst(adminsLine)
);

export const reportLine = (input: In<typeof report>) =>
  `Report ${input.message === undefined ? "the chat itself" : `message ${reference(input.message)}`} to ${input.network}'s moderators, ${inChatOf(input)}`;
export const describeReportLive = implementDescription(
  describeReport,
  refusedFirst(reportLine)
);

export const forwardLine = (input: In<typeof forward>) =>
  `Forward message ${reference(input.message)} of chat ${reference(input.from_chat)} to ${chatOf(input)}`;
export const describeForwardLive = implementDescription(
  describeForward,
  refusedFirst(forwardLine)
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
