// The hub's writes. Each shows the person who approves it who it is about and on which network,
// in words, and is checked against the real chat, account or person before anything happens.
// Every write another person sees then runs only on the person's approval of exactly that call,
// spent once (person-approval); the one exception is a plain text to a chat the person named as
// their own while it holds nobody else (own.ts). Writes that reach people keep a person's pace,
// whoever calls. Only archiving, muting, pinning or marking a chat unread changes nothing others
// see.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { requirePersonApproval } from "person-approval";
import type { NeedsPersonApproval } from "person-approval/contract";

import type { BackendContracts } from "./backend.ts";
import { ask } from "./backends.ts";
import {
  callsStart,
  chatsCreate,
  chatsLeave,
  chatsMembers,
  chatsStart,
  chatsUpdate,
  edit,
  markRead,
  markUnread,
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
import { tag } from "./ids.ts";
import { pace } from "./pace.ts";
import { note } from "./route.ts";
import { checkedAccount, checkedChat, checkedPeople } from "./shown.ts";

/**
 * Who sees a write. `others`: it runs on the person's approval and keeps the pace. `text`: a
 * plain text, the same unless its chat is named as the person's own and holds nobody else.
 * `owner`: it changes only what the owner sees, so neither.
 */
type Seen = "others" | "text" | "owner";

/**
 * The person's approval (`approve`, the handler's `requirePersonApproval`, run only here and only
 * when needed), then the pace, for a write others see that is not spared. After the checks, so a
 * call that shows the wrong chat spends no approval; before the pace, so a call nobody approved
 * spends no slot.
 */
const approvedAndPaced = <E, R>(
  seen: Seen,
  approve: Effect.Effect<unknown, E, R>,
  network: string,
  spared: boolean
) =>
  Effect.gen(function* approving() {
    if (seen === "owner") {
      return;
    }
    if (!spared) {
      yield* approve;
    }
    yield* pace(network);
  });

type Pick<I, O, E> = (contracts: BackendContracts) => FunctionSpec<I, O, E>;
type People = readonly { readonly id: string; readonly name: string }[];

/**
 * A write in a chat: the chat and the people it names checked, then, when it reaches others,
 * the person's approval and the pace; then asked of the backend with the network's id and
 * without what was only shown.
 */
const inChat = <
  I extends {
    readonly chat: string;
    readonly network: string;
    readonly to: string;
  },
  O,
  E,
  AE,
  R,
>(
  input: I,
  pick: Pick<Omit<I, "network" | "to">, O, E>,
  seen: Seen,
  approve: Effect.Effect<unknown, AE, R>,
  people: People = []
) =>
  Effect.gen(function* writing() {
    const target = yield* checkedChat(input);
    yield* checkedPeople(target.backend, target.account, people);
    yield* approvedAndPaced(
      seen,
      approve,
      target.network,
      seen === "text" && target.alone
    );
    const { network: _network, to: _to, ...rest } = input;
    const answer = yield* ask(target.backend, pick, {
      ...rest,
      chat: target.native,
    });
    return { answer, backend: target.backend };
  });

/**
 * A write as an account: the account and the people it names checked, then the person's approval
 * and the pace. None is spared: it never goes to a chat the person named as their own.
 */
const asAccount = <
  I extends { readonly account: string; readonly network: string },
  O,
  E,
  R,
>(
  input: I,
  pick: Pick<Omit<I, "network">, O, E>,
  approve: Effect.Effect<unknown, NeedsPersonApproval, R>,
  people: People = []
) =>
  Effect.gen(function* writing() {
    const target = yield* checkedAccount(input);
    yield* checkedPeople(target.backend, target.native, people);
    yield* approvedAndPaced("others", approve, target.network, false);
    const { network: _network, ...rest } = input;
    const answer = yield* ask(target.backend, pick, {
      ...rest,
      account: target.native,
    });
    return { answer, backend: target.backend };
  });

const answerOf = <A>({ answer }: { readonly answer: A }) => answer;

export const sendLive = implement(send, (input) =>
  Effect.gen(function* sending() {
    yield* note({
      attachment: input.attachment?.mime_type,
      reply: input.reply_to !== undefined,
    });
    // A plain text may go to a named chat of nobody else unapproved; a file never does.
    const { answer, backend } = yield* inChat(
      input,
      (b) => b.send,
      input.attachment === undefined ? "text" : "others",
      requirePersonApproval(send)
    );
    return { ...answer, chat: tag(backend).id(answer.chat) };
  })
);
export const editLive = implement(edit, (input) =>
  inChat(input, (b) => b.edit, "others", requirePersonApproval(edit)).pipe(
    Effect.map(answerOf)
  )
);
export const removeLive = implement(remove, (input) =>
  inChat(input, (b) => b.delete, "others", requirePersonApproval(remove)).pipe(
    Effect.map(answerOf)
  )
);
export const reactLive = implement(react, (input) =>
  inChat(input, (b) => b.react, "others", requirePersonApproval(react)).pipe(
    Effect.map(answerOf)
  )
);
export const membersLive = implement(chatsMembers, (input) =>
  inChat(
    input,
    (b) => b.members,
    "others",
    requirePersonApproval(chatsMembers),
    [...(input.add ?? []), ...(input.remove ?? [])]
  ).pipe(Effect.map(answerOf))
);
export const pollLive = implement(pollsCreate, (input) =>
  inChat(
    input,
    (b) => b.poll,
    "others",
    requirePersonApproval(pollsCreate)
  ).pipe(Effect.map(answerOf))
);
export const callLive = implement(callsStart, (input) =>
  inChat(
    input,
    (b) => b.call,
    "others",
    requirePersonApproval(callsStart)
  ).pipe(Effect.map(answerOf))
);

export const startLive = implement(chatsStart, (input) =>
  Effect.gen(function* starting() {
    yield* note({ first_message: input.text !== undefined });
    const { person } = input;
    const named =
      person.id === undefined ? [] : [{ id: person.id, name: person.name }];
    const { answer, backend } = yield* asAccount(
      input,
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
      (b) => b.create,
      requirePersonApproval(chatsCreate),
      input.people
    );
    return { chat: tag(backend).id(answer.chat) };
  })
);
export const storyLive = implement(storiesPost, (input) =>
  asAccount(input, (b) => b.story, requirePersonApproval(storiesPost)).pipe(
    Effect.map(answerOf)
  )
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
  inChat(
    input,
    (b) => b.leave,
    "others",
    requirePersonApproval(chatsLeave)
  ).pipe(Effect.map(answerOf))
);
export const pinLive = implement(pin, (input) =>
  inChat(input, (b) => b.pin, "others", requirePersonApproval(pin)).pipe(
    Effect.map(answerOf)
  )
);
export const blockLive = implement(peopleBlock, (input) =>
  asAccount(input, (b) => b.block, requirePersonApproval(peopleBlock), [
    input.person,
  ]).pipe(Effect.map(answerOf))
);
export const profileLive = implement(profileUpdate, (input) =>
  asAccount(input, (b) => b.profile, requirePersonApproval(profileUpdate)).pipe(
    Effect.map(answerOf)
  )
);
export const updateLive = implement(chatsUpdate, (input) =>
  inChat(
    input,
    (b) => b.update,
    seenByOthers(input) ? "others" : "owner",
    requirePersonApproval(chatsUpdate)
  ).pipe(Effect.map(answerOf))
);
export const markReadLive = implement(markRead, (input) =>
  inChat(
    input,
    (b) => b.markRead,
    "others",
    requirePersonApproval(markRead)
  ).pipe(Effect.map(answerOf))
);
export const markUnreadLive = implement(markUnread, (input) =>
  inChat(input, (b) => b.markUnread, "owner", Effect.void).pipe(
    Effect.map(answerOf)
  )
);
export const typingLive = implement(typing, (input) =>
  inChat(input, (b) => b.typing, "others", requirePersonApproval(typing)).pipe(
    Effect.map(answerOf)
  )
);

export const writes = [
  sendLive,
  editLive,
  removeLive,
  reactLive,
  membersLive,
  leaveLive,
  pinLive,
  pollLive,
  callLive,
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
