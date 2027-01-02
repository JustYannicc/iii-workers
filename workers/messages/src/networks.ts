// Which network a chat, an account or an attachment is on, for a caller some network is closed to
// (agents.ts). An id does not say it, so the hub looks: in what it has already learned while it
// runs, then in its store while the history is on, then at the backend. What none of them tells is
// treated as closed. A chat or an account never changes its network, so what was learned stays
// true, and most reads look nothing up.
import { Context, Effect, Layer } from "effect";
import type { Schema } from "effect";
import type { SqlClient, SqlError } from "effect/sql";
import { CallFailed } from "iii-effect/contract";

import { mayRead, reader, unchecked, uncheckedReason } from "./agents.ts";
import { ask, gather } from "./backends.ts";
import { historyIsOn, stored } from "./history-state.ts";
import { split, tag } from "./ids.ts";
import { BadId, NoSuchBackend } from "./model.ts";
import type { Account, Chat, Message } from "./model.ts";
import { accountNetwork, attachmentChat, chatNetwork } from "./store.ts";

/** At most this many ids of each kind are remembered; the oldest go first. */
const MOST = 20_000;

/** What the hub learned while it runs, by the hub's ids: ids and network names only. */
interface Learned {
  readonly accounts: Map<string, string>;
  /** The chat each attachment was read in. */
  readonly attachments: Map<string, string>;
  readonly chats: Map<string, string>;
}

export class Known extends Context.Service<Known, Learned>()(
  "messages/Known"
) {}

/** Nothing learned yet. */
export const knownLayer = Layer.effect(Known)(
  Effect.sync(() => ({
    accounts: new Map<string, string>(),
    attachments: new Map<string, string>(),
    chats: new Map<string, string>(),
  }))
);

const put = (into: Map<string, string>, id: string, value: string) => {
  into.delete(id);
  into.set(id, value);
  const [oldest] = into.keys();
  if (into.size > MOST && oldest !== undefined) {
    into.delete(oldest);
  }
};

export const learnAccounts = (accounts: readonly Account[]) =>
  Effect.gen(function* learning() {
    const known = yield* Known;
    for (const { id, network } of accounts) {
      put(known.accounts, id, network);
    }
  });

/** Remembers which chat each attachment a read hands out is in: its id alone does not say. */
export const learnMessages = (messages: readonly Message[]) =>
  Effect.gen(function* learning() {
    const known = yield* Known;
    for (const { attachments, chat } of messages) {
      for (const { id } of attachments) {
        put(known.attachments, id, chat);
      }
    }
  });

export const learnChat = (chat: string, network: string) =>
  Effect.gen(function* learning() {
    put((yield* Known).chats, chat, network);
  });

export const learnChats = (chats: readonly Chat[]) =>
  Effect.gen(function* learning() {
    for (const { id, last_message, network } of chats) {
      yield* learnChat(id, network);
      yield* learnMessages(last_message === undefined ? [] : [last_message]);
    }
  });

/** What the store has, when it can say: off, away or refusing, the backend is asked instead. */
const held = <E extends SqlError.SqlError | Schema.SchemaError>(
  query: Effect.Effect<string | undefined, E, SqlClient.SqlClient>
) =>
  Effect.gen(function* looking() {
    return (yield* historyIsOn)
      ? yield* stored(query).pipe(
          Effect.catch(() => Effect.succeed<string | undefined>(undefined))
        )
      : undefined;
  });

/** A failure's name, or the engine's code: never its words, which could quote a chat. */
const kindOf = (failed: { readonly _tag: string }) =>
  failed instanceof CallFailed ? failed.code : failed._tag;

/**
 * A backend that could not say, as the refusal the caller gets. One that is not running, or an id
 * that is none, says nothing of any chat and stays as it is.
 */
const couldNotSay = (failed: { readonly _tag: string }) =>
  failed instanceof NoSuchBackend || failed instanceof BadId
    ? failed
    : unchecked(kindOf(failed));

/** One backend's accounts with the hub's ids, learned, and its networks that did not answer. */
const accountsOf = (backend: string) =>
  ask(backend, (b) => b.accounts, {}).pipe(
    Effect.map(({ accounts, silent_networks = [], unconnected_networks }) => ({
      accounts: accounts.map(tag(backend).account),
      silent: silent_networks,
      unconnected: unconnected_networks,
    })),
    Effect.tap(({ accounts }) => learnAccounts(accounts))
  );

/**
 * Each backend's accounts and their networks: those it lists now, and those it listed before. A
 * bridge that does not answer just now takes its account off the list, not its chats; its network
 * is in `silent` when the backend says so. A backend
 * that cannot say is unanswered, in the words of a network that could not be checked.
 */
export const accountsSeen = (backends: readonly string[]) =>
  gather(
    (backend) =>
      Effect.gen(function* listing() {
        const { silent, unconnected } = yield* accountsOf(backend);
        const { accounts } = yield* Known;
        return {
          accounts: [...accounts].flatMap(([id, network]) =>
            id.startsWith(`${backend}:`) ? [{ backend, id, network }] : []
          ),
          silent,
          unconnected,
        };
      }).pipe(
        Effect.mapError((failed) => ({
          message: uncheckedReason(kindOf(failed)),
        }))
      ),
    backends
  );

const networkOfChat = (chat: string) =>
  Effect.gen(function* finding() {
    const { backend, native } = yield* split(chat);
    const found =
      (yield* Known).chats.get(chat) ?? (yield* held(chatNetwork(chat)));
    const network =
      found ??
      (yield* ask(backend, (b) => b.chat, { chat: native }).pipe(
        Effect.mapError(couldNotSay)
      )).chat.network;
    yield* learnChat(chat, network);
    return network;
  });

const networkOfAccount = (account: string) =>
  Effect.gen(function* finding() {
    const { backend } = yield* split(account);
    const found =
      (yield* Known).accounts.get(account) ??
      (yield* held(accountNetwork(account)));
    if (found !== undefined) {
      return found;
    }
    const { accounts, silent } = yield* accountsOf(backend).pipe(
      Effect.mapError(couldNotSay)
    );
    const listed = accounts.find((each) => each.id === account);
    return listed === undefined
      ? yield* unchecked(
          silent.length === 0
            ? "its backend lists no such account"
            : "a network of its backend did not answer just now"
        )
      : listed.network;
  });

/** The network a message a backend found is on: its chat's or its account's, else asked for. */
export const networkOfMessage = ({ account, chat }: Message) =>
  Effect.gen(function* finding() {
    const { accounts, chats } = yield* Known;
    return (
      chats.get(chat) ?? accounts.get(account) ?? (yield* networkOfChat(chat))
    );
  });

/** Refuses a chat on a network closed to the call, or whose network cannot be told. */
export const mayReadChat = (chat: string) =>
  Effect.gen(function* checking() {
    if (!(yield* reader).all) {
      yield* mayRead(yield* networkOfChat(chat));
    }
  });

/** The same, for an account and everyone it can reach. */
export const mayReadAccount = (account: string) =>
  Effect.gen(function* checking() {
    if (!(yield* reader).all) {
      yield* mayRead(yield* networkOfAccount(account));
    }
  });

/**
 * The same, for an attachment: by the chat it was read in, which the hub remembers from the read
 * that handed it out and the store keeps. Answers its network, when that is known.
 */
export const mayReadAttachment = (attachment: string) =>
  Effect.gen(function* checking() {
    const known = yield* Known;
    const chat = known.attachments.get(attachment);
    if ((yield* reader).all) {
      return chat === undefined ? undefined : known.chats.get(chat);
    }
    yield* split(attachment);
    const from = chat ?? (yield* held(attachmentChat(attachment)));
    if (from === undefined) {
      return yield* unchecked(
        "the hub has not read the message it came in since it started: read that with messages::get, then ask again"
      );
    }
    const network = yield* networkOfChat(from);
    yield* mayRead(network);
    return network;
  });
