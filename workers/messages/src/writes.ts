// The hub's writes. Each shows the person who approves it who it is about and on which network,
// in words. Every write another person sees, messages::send to the person's own chat included,
// runs only on the person's approval of exactly that call, spent once (person-approval), and asks
// for it before anything else: before the chat, account, people and file it shows are checked
// against the network, so a call refused there has spent its approval. Writes that reach people
// keep a person's pace, whoever calls. Arranging a chat (archive, mute, pin, low priority) and
// marking it unread change only what the owner sees: no approval. write.ts holds how each runs;
// a file is read from storage here (files.ts).
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { hidingWhy } from "./agents.ts";
import {
  callsStart,
  chatsAdmins,
  chatsArrange,
  chatsCreate,
  chatsLeave,
  chatsMembers,
  chatsStart,
  chatsUpdate,
  edit,
  forward,
  locationsShare,
  markRead,
  markUnread,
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
import type { NamedContact } from "./contracts.ts";
import { bytesOf } from "./files.ts";
import { splitSame, tag } from "./ids.ts";
import { mayReadChat } from "./networks.ts";
import type { ProfileInput, SendInput } from "./operations.ts";
import {
  answerOf,
  asAccount,
  inChat,
  plainInChat,
  withoutNetwork,
  withoutShown,
} from "./write.ts";

const withoutLookup = <P extends Pick<NamedContact, "name_lookup">>({
  name_lookup: _lookup,
  ...person
}: P) => person;

type MemberChanges = typeof chatsMembers.input.Type;
const everyoneNamed = (input: MemberChanges) => [
  ...(input.add ?? []),
  ...(input.remove ?? []),
];
const membersForBackend = (input: MemberChanges) => {
  const members = { ...input };
  if (input.add !== undefined) {
    members.add = input.add.map(withoutLookup);
  }
  if (input.remove !== undefined) {
    members.remove = input.remove.map(withoutLookup);
  }
  return members;
};

export const sendLive = implement(send, (input) =>
  Effect.gen(function* sending() {
    // Noted before the approval, so a refused send still says what it was; content never.
    const log = yield* EvlogLogger;
    log.set({
      messages: {
        attachment: input.attachment?.mime_type,
        reply: input.reply_to !== undefined,
      },
    });
    yield* requirePersonApproval(send);
    const { attachment, ...text } = withoutShown(input);
    // Read from storage only once the chat checks out.
    const native: Effect.Effect<
      typeof SendInput.Type,
      Effect.Error<ReturnType<typeof bytesOf>>,
      Effect.Services<ReturnType<typeof bytesOf>>
    > = attachment === undefined
      ? Effect.succeed(text)
      : bytesOf(attachment, "attachment").pipe(
          Effect.map((bytes) => ({ ...text, attachment: bytes }))
        );
    const { answer, backend } = yield* inChat(
      input,
      native,
      (b) => b.send,
      "others"
    );
    return { ...answer, chat: tag(backend).id(answer.chat) };
  })
);
export const editLive = implement(edit, (input) =>
  Effect.gen(function* editing() {
    yield* requirePersonApproval(edit);
    return yield* plainInChat(input, (b) => b.edit, "others").pipe(
      hidingWhy(input.network)
    );
  })
);
export const removeLive = implement(remove, (input) =>
  Effect.gen(function* removing() {
    yield* requirePersonApproval(remove);
    return yield* plainInChat(input, (b) => b.delete, "others");
  })
);
export const reactLive = implement(react, (input) =>
  Effect.gen(function* reacting() {
    yield* requirePersonApproval(react);
    return yield* plainInChat(input, (b) => b.react, "others");
  })
);
export const membersLive = implement(chatsMembers, (input) =>
  Effect.gen(function* changingMembers() {
    yield* requirePersonApproval(chatsMembers);
    return yield* plainInChat(
      membersForBackend(input),
      (b) => b.members,
      "others",
      everyoneNamed(input)
    );
  })
);
export const adminsLive = implement(chatsAdmins, (input) =>
  Effect.gen(function* changingAdmins() {
    yield* requirePersonApproval(chatsAdmins);
    return yield* plainInChat(
      membersForBackend(input),
      (b) => b.admins,
      "others",
      everyoneNamed(input)
    );
  })
);
export const pollLive = implement(pollsCreate, (input) =>
  Effect.gen(function* polling() {
    yield* requirePersonApproval(pollsCreate);
    return yield* plainInChat(input, (b) => b.poll, "others");
  })
);
export const callLive = implement(callsStart, (input) =>
  Effect.gen(function* calling() {
    yield* requirePersonApproval(callsStart);
    return yield* plainInChat(input, (b) => b.call, "others");
  })
);
export const locationLive = implement(locationsShare, (input) =>
  Effect.gen(function* sharing() {
    yield* requirePersonApproval(locationsShare);
    return yield* plainInChat(input, (b) => b.location, "others");
  })
);
export const reportLive = implement(report, (input) =>
  Effect.gen(function* reporting() {
    yield* requirePersonApproval(report);
    return yield* plainInChat(input, (b) => b.report, "others");
  })
);
export const forwardLive = implement(forward, (input) =>
  Effect.gen(function* forwarding() {
    yield* requirePersonApproval(forward);
    // Into an open chat it would hand over a message of a closed one.
    yield* mayReadChat(input.from_chat);
    // Both chats belong to one backend, which gets the network's id of each.
    const { natives } = yield* splitSame([input.from_chat, input.chat]);
    const [fromChat = input.from_chat] = natives;
    const { answer } = yield* inChat(
      input,
      Effect.succeed({ ...withoutShown(input), from_chat: fromChat }),
      (b) => b.forward,
      "others"
    );
    return answer;
  })
);

export const startLive = implement(chatsStart, (input) =>
  Effect.gen(function* starting() {
    const log = yield* EvlogLogger;
    log.set({ messages: { first_message: input.text !== undefined } });
    yield* requirePersonApproval(chatsStart);
    const { person } = input;
    const named = person.id === undefined ? [] : [{ ...person, id: person.id }];
    const { answer, backend } = yield* asAccount(
      input,
      Effect.succeed({
        ...withoutNetwork(input),
        person: withoutLookup(input.person),
      }),
      (b) => b.start,
      named
    );
    return { ...answer, chat: tag(backend).id(answer.chat) };
  })
);
export const createLive = implement(chatsCreate, (input) =>
  Effect.gen(function* creating() {
    const log = yield* EvlogLogger;
    log.set({
      messages: {
        first_message: input.text !== undefined,
        people: input.people.length,
      },
    });
    yield* requirePersonApproval(chatsCreate);
    const { answer, backend } = yield* asAccount(
      input,
      Effect.succeed({
        ...withoutNetwork(input),
        people: input.people.map(withoutLookup),
      }),
      (b) => b.create,
      input.people
    );
    return { chat: tag(backend).id(answer.chat) };
  })
);
export const storyLive = implement(storiesPost, (input) =>
  Effect.gen(function* posting() {
    yield* requirePersonApproval(storiesPost);
    const { attachment, ...rest } = withoutNetwork(input);
    return yield* asAccount(
      input,
      bytesOf(attachment, "attachment").pipe(
        Effect.map((bytes) => ({ ...rest, attachment: bytes }))
      ),
      (b) => b.story
    ).pipe(Effect.map(answerOf));
  })
);

// Others see these too: leaving, a pinned message, a block, a profile, a read receipt, typing, a
// group's name, description or disappearing timer. Like a message, each runs on the person's
// approval.
export const leaveLive = implement(chatsLeave, (input) =>
  Effect.gen(function* leaving() {
    yield* requirePersonApproval(chatsLeave);
    return yield* plainInChat(input, (b) => b.leave, "others");
  })
);
export const pinLive = implement(pin, (input) =>
  Effect.gen(function* pinning() {
    yield* requirePersonApproval(pin);
    return yield* plainInChat(input, (b) => b.pin, "others");
  })
);
export const blockLive = implement(peopleBlock, (input) =>
  Effect.gen(function* blocking() {
    yield* requirePersonApproval(peopleBlock);
    return yield* asAccount(
      input,
      Effect.succeed({
        ...withoutNetwork(input),
        person: withoutLookup(input.person),
      }),
      (b) => b.block,
      [input.person]
    ).pipe(Effect.map(answerOf));
  })
);
export const profileLive = implement(profileUpdate, (input) =>
  Effect.gen(function* changing() {
    yield* requirePersonApproval(profileUpdate);
    const { photo, ...rest } = withoutNetwork(input);
    const native: Effect.Effect<
      typeof ProfileInput.Type,
      Effect.Error<ReturnType<typeof bytesOf>>,
      Effect.Services<ReturnType<typeof bytesOf>>
    > = photo === undefined
      ? Effect.succeed(rest)
      : bytesOf(photo, "photo").pipe(
          Effect.map(({ base64, mime_type }) => ({
            ...rest,
            photo: { base64, mime_type },
          }))
        );
    return yield* asAccount(input, native, (b) => b.profile).pipe(
      Effect.map(answerOf)
    );
  })
);
export const updateLive = implement(chatsUpdate, (input) =>
  Effect.gen(function* updating() {
    yield* requirePersonApproval(chatsUpdate);
    return yield* plainInChat(input, (b) => b.update, "others");
  })
);
export const markReadLive = implement(markRead, (input) =>
  Effect.gen(function* markingRead() {
    yield* requirePersonApproval(markRead);
    return yield* plainInChat(input, (b) => b.markRead, "others");
  })
);
export const typingLive = implement(typing, (input) =>
  Effect.gen(function* showingTyping() {
    yield* requirePersonApproval(typing);
    return yield* plainInChat(input, (b) => b.typing, "others");
  })
);

// Only the owner sees these: archiving, muting, pinning a chat, low priority, marking unread. No
// approval, no pace: so a chat the caller may not read is refused whole, or a caller could try
// titles and people until one is right.
export const arrangeLive = implement(chatsArrange, (input) =>
  Effect.gen(function* arranging() {
    yield* mayReadChat(input.chat);
    return yield* plainInChat(input, (b) => b.arrange, "owner");
  })
);
export const markUnreadLive = implement(markUnread, (input) =>
  Effect.gen(function* marking() {
    yield* mayReadChat(input.chat);
    return yield* plainInChat(input, (b) => b.markUnread, "owner");
  })
);

export const writes = [
  sendLive,
  editLive,
  removeLive,
  reactLive,
  membersLive,
  adminsLive,
  leaveLive,
  pinLive,
  pollLive,
  callLive,
  locationLive,
  reportLive,
  forwardLive,
  startLive,
  createLive,
  blockLive,
  profileLive,
  storyLive,
  updateLive,
  arrangeLive,
  markReadLive,
  markUnreadLive,
  typingLive,
] as const;
