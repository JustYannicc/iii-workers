// What the person deciding a held write reads in approval-gate, one line per call: what it does,
// in which chat or as which account (ids start with their backend, the network is named too), to
// whom, and every word it would send, quoted. Built from the call's arguments alone: nothing is
// looked up, and nothing changes.
import { implementDescription } from "person-approval";

import {
  describeBlock,
  describeCall,
  describeCreate,
  describeEdit,
  describeLeave,
  describeMarkRead,
  describeMembers,
  describePin,
  describePoll,
  describeProfile,
  describeReact,
  describeRemove,
  describeSend,
  describeStart,
  describeStory,
  describeTyping,
  describeUpdate,
} from "./contracts.ts";
import type {
  callsStart,
  chatsCreate,
  chatsLeave,
  chatsMembers,
  chatsStart,
  chatsUpdate,
  edit,
  markRead,
  peopleBlock,
  pin,
  pollsCreate,
  profileUpdate,
  react,
  remove,
  send,
  storiesPost,
  typing,
} from "./contracts.ts";

type In<S extends { readonly input: { readonly Type: unknown } }> =
  S["input"]["Type"];

/** Words as they would be sent: quoted, a line break shown as `\n`. */
const quoted = (text: string) => JSON.stringify(text);

/** A chat as the call names it: its id, and who and which network the call says it is. */
const inChatOf = (input: {
  readonly chat: string;
  readonly network: string;
  readonly to: string;
}) => `in chat ${input.chat} (${input.to}, ${input.network})`;

const asAccountOf = (input: {
  readonly account: string;
  readonly network: string;
}) => `as account ${input.account} on ${input.network}`;

const named = (person: { readonly id: string; readonly name: string }) =>
  `${person.name} (${person.id})`;

const attachments = (count: number) =>
  `${count} attachment${count === 1 ? "" : "s"}`;

export const describeSendLive = implementDescription(
  describeSend,
  (input: In<typeof send>) =>
    [
      `Send ${input.text === undefined ? "no text" : quoted(input.text)}`,
      `with ${attachments(input.attachment === undefined ? 0 : 1)}`,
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
    `Add ${(input.add ?? []).map(named).join(", ") || "nobody"}, remove ${(input.remove ?? []).map(named).join(", ") || "nobody"} ${inChatOf(input)}`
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
      ...(input.photo === undefined ? [] : ["a new photo"]),
    ].join(", ")}`
);

export const describeStoryLive = implementDescription(
  describeStory,
  (input: In<typeof storiesPost>) =>
    [
      `Post a story ${asAccountOf(input)}, with ${attachments(1)}`,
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
      ...(input.archived === undefined
        ? []
        : [input.archived ? "archived" : "unarchived"]),
      ...(input.muted === undefined ? [] : [input.muted ? "muted" : "unmuted"]),
      ...(input.pinned === undefined
        ? []
        : [input.pinned ? "pinned" : "unpinned"]),
      ...(input.low_priority === undefined
        ? []
        : [input.low_priority ? "low priority" : "not low priority"]),
    ];
    return `Change the chat ${input.chat} (${input.to}, ${input.network}): ${changes.join(", ")}`;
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
] as const;
