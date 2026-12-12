// The hub's writes. Each shows the person who approves it who it is about and on which network,
// in words, and is checked against the real chat, account or person before anything happens.
// Every write another person sees then runs only on the person's approval of exactly that call,
// spent once (person-approval); the one exception is a plain text to a chat the person named as
// their own while it holds nobody else (own.ts). Writes that reach people keep a person's pace,
// whoever calls. Only archiving, muting, pinning or marking a chat unread changes nothing others
// see. write.ts holds how each runs; a file is read from storage here (files.ts).
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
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
import { bytesOf } from "./files.ts";
import { splitSame, tag } from "./ids.ts";
import type { ProfileInput, SendInput } from "./operations.ts";
import { note } from "./route.ts";
import {
  answerOf,
  asAccount,
  inChat,
  plainInChat,
  withoutNetwork,
  withoutShown,
} from "./write.ts";

/** Everyone a write about a group's members names. */
const everyoneNamed = (input: {
  readonly add?: readonly { readonly id: string; readonly name: string }[];
  readonly remove?: readonly { readonly id: string; readonly name: string }[];
}) => [...(input.add ?? []), ...(input.remove ?? [])];

export const sendLive = implement(send, (input) =>
  Effect.gen(function* sending() {
    yield* note({
      attachment: input.attachment?.mime_type,
      reply: input.reply_to !== undefined,
    });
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
    // A plain text may go to a named chat of nobody else unapproved; a file never does.
    const { answer, backend } = yield* inChat(
      input,
      native,
      (b) => b.send,
      attachment === undefined ? "text" : "others",
      requirePersonApproval(send)
    );
    return { ...answer, chat: tag(backend).id(answer.chat) };
  })
);
export const editLive = implement(edit, (input) =>
  plainInChat(input, (b) => b.edit, "others", requirePersonApproval(edit))
);
export const removeLive = implement(remove, (input) =>
  plainInChat(input, (b) => b.delete, "others", requirePersonApproval(remove))
);
export const reactLive = implement(react, (input) =>
  plainInChat(input, (b) => b.react, "others", requirePersonApproval(react))
);
export const membersLive = implement(chatsMembers, (input) =>
  plainInChat(
    input,
    (b) => b.members,
    "others",
    requirePersonApproval(chatsMembers),
    everyoneNamed(input)
  )
);
export const adminsLive = implement(chatsAdmins, (input) =>
  plainInChat(
    input,
    (b) => b.admins,
    "others",
    requirePersonApproval(chatsAdmins),
    everyoneNamed(input)
  )
);
export const pollLive = implement(pollsCreate, (input) =>
  plainInChat(
    input,
    (b) => b.poll,
    "others",
    requirePersonApproval(pollsCreate)
  )
);
export const callLive = implement(callsStart, (input) =>
  plainInChat(input, (b) => b.call, "others", requirePersonApproval(callsStart))
);
export const locationLive = implement(locationsShare, (input) =>
  plainInChat(
    input,
    (b) => b.location,
    "others",
    requirePersonApproval(locationsShare)
  )
);
export const reportLive = implement(report, (input) =>
  plainInChat(input, (b) => b.report, "others", requirePersonApproval(report))
);
export const forwardLive = implement(forward, (input) =>
  Effect.gen(function* forwarding() {
    // Both chats belong to one backend, which gets the network's id of each.
    const { natives } = yield* splitSame([input.from_chat, input.chat]);
    const [fromChat = input.from_chat] = natives;
    const { answer } = yield* inChat(
      input,
      Effect.succeed({ ...withoutShown(input), from_chat: fromChat }),
      (b) => b.forward,
      "others",
      requirePersonApproval(forward)
    );
    return answer;
  })
);

export const startLive = implement(chatsStart, (input) =>
  Effect.gen(function* starting() {
    yield* note({ first_message: input.text !== undefined });
    const { person } = input;
    const named =
      person.id === undefined ? [] : [{ id: person.id, name: person.name }];
    const { answer, backend } = yield* asAccount(
      input,
      Effect.succeed(withoutNetwork(input)),
      (b) => b.start,
      requirePersonApproval(chatsStart),
      named
    );
    return { ...answer, chat: tag(backend).id(answer.chat) };
  })
);
export const createLive = implement(chatsCreate, (input) =>
  Effect.gen(function* creating() {
    yield* note({
      first_message: input.text !== undefined,
      people: input.people.length,
    });
    const { answer, backend } = yield* asAccount(
      input,
      Effect.succeed(withoutNetwork(input)),
      (b) => b.create,
      requirePersonApproval(chatsCreate),
      input.people
    );
    return { chat: tag(backend).id(answer.chat) };
  })
);
export const storyLive = implement(storiesPost, (input) =>
  Effect.gen(function* posting() {
    const { attachment, ...rest } = withoutNetwork(input);
    return yield* asAccount(
      input,
      bytesOf(attachment, "attachment").pipe(
        Effect.map((bytes) => ({ ...rest, attachment: bytes }))
      ),
      (b) => b.story,
      requirePersonApproval(storiesPost)
    ).pipe(Effect.map(answerOf));
  })
);

// Others see these too: leaving, a pinned message, a block, a profile, a read receipt, typing, a
// group's name, description or disappearing timer. Like a message, each runs on the person's
// approval. Archiving, muting, pinning a chat, low priority and marking unread change only what
// the owner sees: none needed.
const seenByOthers = (input: typeof chatsUpdate.input.Type) =>
  input.title !== undefined ||
  input.description !== undefined ||
  input.disappearing_seconds !== undefined;

export const leaveLive = implement(chatsLeave, (input) =>
  plainInChat(
    input,
    (b) => b.leave,
    "others",
    requirePersonApproval(chatsLeave)
  )
);
export const pinLive = implement(pin, (input) =>
  plainInChat(input, (b) => b.pin, "others", requirePersonApproval(pin))
);
export const blockLive = implement(peopleBlock, (input) =>
  asAccount(
    input,
    Effect.succeed(withoutNetwork(input)),
    (b) => b.block,
    requirePersonApproval(peopleBlock),
    [input.person]
  ).pipe(Effect.map(answerOf))
);
export const profileLive = implement(profileUpdate, (input) =>
  Effect.gen(function* changing() {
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
    return yield* asAccount(
      input,
      native,
      (b) => b.profile,
      requirePersonApproval(profileUpdate)
    ).pipe(Effect.map(answerOf));
  })
);
export const updateLive = implement(chatsUpdate, (input) =>
  plainInChat(
    input,
    (b) => b.update,
    seenByOthers(input) ? "others" : "owner",
    requirePersonApproval(chatsUpdate)
  )
);
export const markReadLive = implement(markRead, (input) =>
  plainInChat(
    input,
    (b) => b.markRead,
    "others",
    requirePersonApproval(markRead)
  )
);
export const markUnreadLive = implement(markUnread, (input) =>
  plainInChat(input, (b) => b.markUnread, "owner", Effect.void)
);
export const typingLive = implement(typing, (input) =>
  plainInChat(input, (b) => b.typing, "others", requirePersonApproval(typing))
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
  markReadLive,
  markUnreadLive,
  typingLive,
] as const;
