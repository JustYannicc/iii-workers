// The hub's writes. Each shows the person who approves it who it is about and on which network,
// in words, and is checked against the real chat, account or person before anything happens.
// Every write another person sees (allow.ts) also needs a person's recorded allow, which nothing
// gives yet, so it is refused; the one exception is a plain text to a chat the person named as
// their own while it holds nobody else. Writes that reach people keep a person's pace, whoever
// calls. Only archiving, muting, pinning or marking a chat unread changes nothing others see.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { allowed, isOwn } from "./allow.ts";
import type { BackendContracts } from "./backend.ts";
import { ask } from "./backends.ts";
import * as c from "./contracts.ts";
import { split, tag } from "./ids.ts";
import { BadId, NotWhatWasShown } from "./model.ts";
import { OwnChats } from "./own.ts";
import { pace } from "./pace.ts";
import { note } from "./route.ts";

const same = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

const differs = (id: string, field: string, shown: string, actual: string) =>
  same(shown, actual)
    ? Effect.void
    : Effect.fail(new NotWhatWasShown({ actual, field, id, shown }));

/**
 * Whether others see a write: `others` needs the allow (and keeps the pace), `text` is a plain
 * text, exempt only in a named chat of nobody else, `owner` changes only what the owner sees.
 */
type Reach = "others" | "text" | "owner";

/**
 * Each person a write names, checked: the account must still find them under that id with that
 * name. An id that no longer resolves to the name shown is refused.
 */
const checkedPeople = (
  backend: string,
  account: string,
  people: readonly { readonly id: string; readonly name: string }[]
) =>
  Effect.all(
    people.map((person) =>
      Effect.gen(function* checking() {
        const { people: found } = yield* ask(backend, (b) => b.people, {
          account,
          query: person.name,
        });
        const match = found.find((each) => each.id === person.id);
        yield* differs(
          person.id,
          "person",
          person.name,
          match?.name ?? "nobody of that id"
        );
      })
    )
  ).pipe(Effect.asVoid);

/** The chat a write is about, after checking the title and network the call shows. */
const checkedChat = (input: {
  readonly chat: string;
  readonly network: string;
  readonly to: string;
}) =>
  Effect.gen(function* checking() {
    const { backend, native } = yield* split(input.chat);
    const { chat } = yield* ask(backend, (b) => b.chat, { chat: native });
    yield* differs(input.chat, "network", input.network, chat.network);
    yield* differs(input.chat, "to", input.to, chat.title);
    // Named by its exact id in the hub's environment, and holding nobody else as the backend
    // reports it now: both, at each write.
    const named = (yield* OwnChats).includes(input.chat);
    const alone = named && isOwn(chat);
    yield* note({ alone, backend, named, network: chat.network });
    return {
      account: chat.account,
      alone,
      backend,
      native,
      network: chat.network,
    };
  });

/** The account a write acts as, after checking the network the call shows. */
const checkedAccount = (input: {
  readonly account: string;
  readonly network: string;
}) =>
  Effect.gen(function* checking() {
    const { backend, native } = yield* split(input.account);
    const { accounts } = yield* ask(backend, (b) => b.accounts, {});
    const found = accounts.find((each) => each.id === native);
    if (found === undefined) {
      return yield* new BadId({
        id: input.account,
        reason: "no such account: messages::accounts::list has them",
      });
    }
    yield* differs(input.account, "network", input.network, found.network);
    yield* note({ backend, network: found.network });
    return { backend, native, network: found.network };
  });

type Pick<I, O, E> = (contracts: BackendContracts) => FunctionSpec<I, O, E>;
type People = readonly { readonly id: string; readonly name: string }[];

/**
 * A write in a chat: the chat and the people it names checked, then, when it reaches others,
 * the person's allow and the pace; then asked of the backend with the network's id and without
 * what was only shown.
 */
const inChat = <
  I extends {
    readonly chat: string;
    readonly network: string;
    readonly to: string;
  },
  O,
  E,
>(
  input: I,
  pick: Pick<Omit<I, "network" | "to">, O, E>,
  reach: Reach,
  people: People = []
) =>
  Effect.gen(function* writing() {
    const target = yield* checkedChat(input);
    yield* checkedPeople(target.backend, target.account, people);
    if (reach !== "owner") {
      yield* allowed({
        chat: input.chat,
        exempt: reach === "text" && target.alone,
        network: target.network,
        to: input.to,
      });
      yield* pace(target.network);
    }
    const { network: _network, to: _to, ...rest } = input;
    const answer = yield* ask(target.backend, pick, {
      ...rest,
      chat: target.native,
    });
    return { answer, backend: target.backend };
  });

/**
 * A write as an account: the account and the people it names checked; one that reaches others
 * needs the person's allow and keeps the pace. It never goes to a chat the person named as their own.
 */
const asAccount = <
  I extends { readonly account: string; readonly network: string },
  O,
  E,
>(
  input: I,
  pick: Pick<Omit<I, "network">, O, E>,
  reach: Reach,
  people: People,
  to: string
) =>
  Effect.gen(function* writing() {
    const target = yield* checkedAccount(input);
    yield* checkedPeople(target.backend, target.native, people);
    if (reach !== "owner") {
      yield* allowed({
        chat: input.account,
        exempt: false,
        network: target.network,
        to,
      });
      yield* pace(target.network);
    }
    const { network: _network, ...rest } = input;
    const answer = yield* ask(target.backend, pick, {
      ...rest,
      account: target.native,
    });
    return { answer, backend: target.backend };
  });

const answerOf = <A>({ answer }: { readonly answer: A }) => answer;
const namesOf = (people: People) => people.map((each) => each.name).join(", ");

export const sendLive = implement(c.send, (input) =>
  Effect.gen(function* sending() {
    yield* note({
      attachment: input.attachment?.mime_type,
      reply: input.reply_to !== undefined,
    });
    // A plain text may go to a named chat of nobody else; a file never goes without the allow.
    const reach = input.attachment === undefined ? "text" : "others";
    const { answer, backend } = yield* inChat(input, (b) => b.send, reach);
    return { ...answer, chat: tag(backend).id(answer.chat) };
  })
);
export const editLive = implement(c.edit, (input) =>
  inChat(input, (b) => b.edit, "others").pipe(Effect.map(answerOf))
);
export const removeLive = implement(c.remove, (input) =>
  inChat(input, (b) => b.delete, "others").pipe(Effect.map(answerOf))
);
export const reactLive = implement(c.react, (input) =>
  inChat(input, (b) => b.react, "others").pipe(Effect.map(answerOf))
);
export const membersLive = implement(c.chatsMembers, (input) =>
  inChat(input, (b) => b.members, "others", [
    ...(input.add ?? []),
    ...(input.remove ?? []),
  ]).pipe(Effect.map(answerOf))
);
export const pollLive = implement(c.pollsCreate, (input) =>
  inChat(input, (b) => b.poll, "others").pipe(Effect.map(answerOf))
);
export const callLive = implement(c.callsStart, (input) =>
  inChat(input, (b) => b.call, "others").pipe(Effect.map(answerOf))
);

export const startLive = implement(c.chatsStart, (input) =>
  Effect.gen(function* starting() {
    yield* note({ first_message: input.text !== undefined });
    const { person } = input;
    const named =
      person.id === undefined ? [] : [{ id: person.id, name: person.name }];
    const { answer, backend } = yield* asAccount(
      input,
      (b) => b.start,
      "others",
      named,
      person.name
    );
    return { ...answer, chat: tag(backend).id(answer.chat) };
  })
);
export const createLive = implement(c.chatsCreate, (input) =>
  Effect.gen(function* creating() {
    yield* note({
      first_message: input.text !== undefined,
      people: input.people.length,
    });
    const { answer, backend } = yield* asAccount(
      input,
      (b) => b.create,
      "others",
      input.people,
      `${input.title} (${namesOf(input.people)})`
    );
    return { chat: tag(backend).id(answer.chat) };
  })
);
export const storyLive = implement(c.storiesPost, (input) =>
  asAccount(
    input,
    (b) => b.story,
    "others",
    [],
    "everyone who sees the account's stories"
  ).pipe(Effect.map(answerOf))
);

// Others see these too: leaving, a pinned message, a block, a profile, a read receipt, typing, a
// group's name, description or disappearing timer. Like a message, each waits on the allow.
// Archiving, muting, pinning a chat, low priority and marking unread change only what the owner
// sees: approval alone.
const seenByOthers = (input: typeof c.chatsUpdate.input.Type) =>
  input.title !== undefined ||
  input.description !== undefined ||
  input.disappearing_seconds !== undefined;

export const leaveLive = implement(c.chatsLeave, (input) =>
  inChat(input, (b) => b.leave, "others").pipe(Effect.map(answerOf))
);
export const pinLive = implement(c.pin, (input) =>
  inChat(input, (b) => b.pin, "others").pipe(Effect.map(answerOf))
);
export const blockLive = implement(c.peopleBlock, (input) =>
  asAccount(
    input,
    (b) => b.block,
    "others",
    [input.person],
    input.person.name
  ).pipe(Effect.map(answerOf))
);
export const profileLive = implement(c.profileUpdate, (input) =>
  asAccount(
    input,
    (b) => b.profile,
    "others",
    [],
    "the account's own profile"
  ).pipe(Effect.map(answerOf))
);
export const updateLive = implement(c.chatsUpdate, (input) =>
  inChat(input, (b) => b.update, seenByOthers(input) ? "others" : "owner").pipe(
    Effect.map(answerOf)
  )
);
export const markReadLive = implement(c.markRead, (input) =>
  inChat(input, (b) => b.markRead, "others").pipe(Effect.map(answerOf))
);
export const markUnreadLive = implement(c.markUnread, (input) =>
  inChat(input, (b) => b.markUnread, "owner").pipe(Effect.map(answerOf))
);
export const typingLive = implement(c.typing, (input) =>
  inChat(input, (b) => b.typing, "others").pipe(Effect.map(answerOf))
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
