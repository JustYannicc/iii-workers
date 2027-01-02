// The hub as index.ts builds it (hub.ts), its settings as iii's configuration worker stores them,
// over made-up chats: the backend `mix` holds a WhatsApp and a Telegram account side by side, as
// one bridge worker does, and `solo` a Signal one. WhatsApp and Signal are open to agents and
// Telegram is closed by default; every word, name, number, title, file and id of a Telegram chat
// matches `CLOSED`, so a test can say that none of them is anywhere.
import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  configChangeId,
  defineFunction,
  eventText,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { getObject, headObject, putObject } from "iii-effect-adapters/storage";
import { engineInfo, GateStandIn } from "person-approval/testing";
import { onTestFinished } from "vitest";

import { backendContracts } from "../../src/backend.ts";
import { listFunctions } from "../../src/backends.ts";
import { backfill } from "../../src/backfill.ts";
import { backendsList } from "../../src/contracts.ts";
import { hubServing } from "../../src/hub.ts";
import { notSupported, Refused } from "../../src/model.ts";
import type { Chat, Message, Person } from "../../src/model.ts";
import { settings } from "../../src/settings.ts";
import type { Settings } from "../../src/settings.ts";
import { asBuiltFunctions } from "./as-built.ts";
import { postgresInMemory } from "./postgres.ts";

/** Anything of a Telegram chat: its ids, title, people, words and files. */
export const CLOSED = /closedroom|zebra|quagga|15550177|okapi|tapir/iu;
/** The same without its ids, for an answer that repeats the id the caller gave. */
export const CLOSED_WORDS = /zebra|quagga|15550177|okapi|tapir/iu;

/**
 * Messages of the person's own that every chat holds but no page lists: plain text, a picture with
 * the same text, one without text and one deleted.
 */
export const CAPTIONED = "captioned-1";
export const MINE = "mine-1";
export const PICTURE = "picture-1";
export const DELETED = "deleted-1";

/** Who calls: the worker the engine names (none: blank), and an agent's session on the call. */
export interface Caller {
  /** What the engine says of its connection; that it is that worker, unless it says otherwise. */
  readonly recognised?: "elsewhere";
  readonly session?: string;
  readonly worker: string;
}
export const AGENT: Caller = { session: "s_1", worker: "harness" };
export const CONSOLE: Caller = { worker: "browser:k3j2" };
/** Everyone a closed network is closed to. */
export const OUTSIDERS = {
  "a caller the engine does not name": { worker: "" },
  "a connection the engine does not have as a page here": {
    recognised: "elsewhere",
    worker: "browser:k3j2",
  },
  "a console page carrying an agent's session": {
    session: "s_1",
    worker: "browser:k3j2",
  },
  "a console page carrying a session that does not read": {
    session: "",
    worker: "browser:k3j2",
  },
  "an agent": AGENT,
  "a worker under the hub's own name": { worker: "messages" },
  "another worker": { worker: "reader" },
  "approval-gate, running a call the person approved": {
    worker: "approval-gate",
  },
  "the command line": { worker: "iii-cli:call" },
} satisfies Record<string, Caller>;

const me: Person = { id: "me", is_self: true, name: "Me", phone: "+15550199" };
const PEOPLE = {
  sig: { id: "grace", name: "Grace", phone: "+15550102" },
  tg: { id: "quagga", name: "Quagga", phone: "+15550177" },
  wa: { id: "ada", name: "Ada", phone: "+15550100" },
} as const;
type Account = keyof typeof PEOPLE;

const NETWORK = { sig: "Signal", tg: "telegram", wa: "WhatsApp" } as const;
const ROOM = { sig: "signal", tg: "closedroom", wa: "open" } as const;
const TITLE = { sig: "Grace", tg: "Zebra club", wa: "Ada" } as const;
const WORDS = { sig: "parcel", tg: "okapi parcel", wa: "parcel" } as const;

const timeAt = (minute: number) =>
  new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();

/** Two messages of a chat, oldest first; the second carries a file. */
const messagesOf = (account: Account, room: string, minute: number) =>
  [0, 1].map((index): Message => {
    const id = `${room}-m${index}`;
    return {
      account,
      attachments:
        index === 1
          ? [
              {
                file_name: account === "tg" ? "tapir.png" : "photo.png",
                id: `${room}/file`,
                kind: "image",
              },
            ]
          : [],
      chat: room,
      from_me: false,
      id,
      kind: "text",
      reactions: [],
      sender: PEOPLE[account],
      // Both chats of a pair say it in the same minute, so pages meet ties on the time.
      sent_at: timeAt(minute + index),
      text: `${WORDS[account]} ${id}`,
    };
  });

/** When the person sent their own messages, and what the one with a text says. */
export const SENT_AT = timeAt(50);
export const textOfMine = (account: Account) =>
  `${WORDS[account]} is on its way, see you there at about eight`;

const mineOf = (account: Account, chat: string, id: string): Message => {
  const mine: Message = {
    account,
    attachments: [],
    chat,
    from_me: true,
    id,
    kind: "text",
    reactions: [],
    sender: me,
    sent_at: SENT_AT,
  };
  if (id === DELETED) {
    return { ...mine, deleted: true };
  }
  if (id === CAPTIONED) {
    return { ...mine, kind: "image", text: textOfMine(account) };
  }
  return id === MINE ? { ...mine, text: textOfMine(account) } : mine;
};

interface Room {
  readonly chat: Chat;
  readonly messages: readonly Message[];
}

const roomOf = (account: Account, index: number, own = false): Room => {
  const id = own ? `${ROOM[account]}-own` : `${ROOM[account]}-${index}`;
  const messages = messagesOf(account, id, index * 4);
  const last = messages.at(-1);
  assert.ok(last !== undefined);
  return {
    chat: {
      account,
      id,
      kind: "direct",
      last_activity: last.sent_at,
      last_message: last,
      network: NETWORK[account],
      participant_count: own ? 1 : 2,
      participants: own ? [me] : [me, PEOPLE[account]],
      title: own ? `${TITLE[account]} notes` : `${TITLE[account]} ${index}`,
      unread_count: 1,
    },
    messages,
  };
};

const PAIRS = [0, 1, 2, 3, 4];

/** What is stored of `agentsMayRead`; a switch left out is at its default. */
type Switches = Partial<Settings["agentsMayRead"]>;

interface Options {
  /** Whether the Telegram account has any chats: without, its answers are what must not differ. */
  readonly closedChats?: boolean;
  readonly history?: boolean;
  /** What is stored for `agentsMayRead`; the defaults when absent. */
  readonly mayRead?: Switches;
}

/** What a test makes go wrong or change while the hub runs. */
interface Now {
  /** Accounts the backend does not list, such as those of a bridge that does not answer. */
  readonly unlisted: Set<string>;
  /** Accounts on a network whose bridge does not answer: not listed, and the backend names it. */
  readonly silent: Set<Account>;
  /** Accounts that are not connected: their chats are there, and the backend names the network. */
  readonly unconnected: Set<Account>;
  /** Backend functions that fail, by id, with words that quote a chat. */
  readonly failing: Set<string>;
  /** A message, by id, that a search finds by the words of its edit first, and again by its own. */
  edited: string | undefined;
  stored: { readonly agentsMayRead?: Switches } | undefined;
}

const reload = defineFunction({
  description:
    "Re-reads the settings, as the configuration worker's event has it done.",
  id: configChangeId("messages"),
  input: Schema.Struct({}),
  output: Schema.Struct({ changed: Schema.Array(Schema.String) }),
});

export const twoNetworks = (options: Options = {}) => {
  const rooms: Readonly<Record<"mix" | "solo", readonly Room[]>> = {
    mix: [
      ...PAIRS.map((index) => roomOf("wa", index)),
      roomOf("wa", 9, true),
      ...(options.closedChats === false
        ? []
        : [
            ...PAIRS.map((index) => roomOf("tg", index)),
            roomOf("tg", 8, true),
          ]),
    ],
    solo: [roomOf("sig", 2)],
  };
  const events: WideEvent[] = [];
  const asked: { readonly id: string; readonly input: unknown }[] = [];
  const now: Now = {
    edited: undefined,
    failing: new Set(),
    silent: new Set(),
    unconnected: new Set(),
    stored:
      options.mayRead === undefined ? {} : { agentsMayRead: options.mayRead },
    unlisted: new Set(),
  };
  let caller: Caller = CONSOLE;

  const backendOf = (name: "mix" | "solo", accounts: readonly Account[]) => {
    const b = backendContracts(name);
    const answering =
      <I, O>(id: string, answer: (input: I) => O) =>
      (input: I) => {
        asked.push({ id, input });
        return now.failing.has(id)
          ? Effect.fail(
              new Refused({
                backend: name,
                reason: "no Zebra club with Quagga (+15550177) here",
              })
            )
          : Effect.sync(() => answer(input));
      };
    const unconnectedOf = (account?: string) => {
      const cutOff = accounts.filter(
        (id) =>
          now.unconnected.has(id) && (account === undefined || id === account)
      );
      return cutOff.length === 0
        ? {}
        : { unconnected_networks: cutOff.map((id) => NETWORK[id]) };
    };
    const silentOf = (ids: readonly Account[]) => {
      const silent = ids.filter((id) => now.silent.has(id));
      return silent.length === 0
        ? {}
        : { silent_networks: silent.map((id) => NETWORK[id]) };
    };
    const roomAt = (id: string) => {
      const found = rooms[name].find(({ chat }) => chat.id === id);
      assert.ok(found !== undefined, `no such chat ${id}`);
      return found;
    };
    return [
      implement(
        b.accounts,
        answering(b.accounts.id, () => ({
          ...silentOf(accounts),
          ...unconnectedOf(),
          accounts: accounts.flatMap((id) =>
            now.unlisted.has(id) || now.silent.has(id)
              ? []
              : [
                  {
                    backend: name,
                    id,
                    network: NETWORK[id],
                    self: me,
                    status: "connected" as const,
                  },
                ]
          ),
        }))
      ),
      // As the bridges do: the account's chats, then the page cut from them by an offset.
      implement(
        b.chats,
        answering(b.chats.id, (input: typeof b.chats.input.Type) => {
          const chosen = rooms[name]
            .flatMap(({ chat }) =>
              (input.account === undefined || chat.account === input.account) &&
              !accounts.some((id) => now.silent.has(id) && id === chat.account)
                ? [chat]
                : []
            )
            .toSorted((x, y) =>
              (y.last_activity ?? "").localeCompare(x.last_activity ?? "")
            );
          const from = Number(input.cursor ?? "0");
          const to = from + (input.limit ?? 25);
          const page = {
            ...(input.account === undefined && silentOf(accounts)),
            ...unconnectedOf(input.account),
            chats: chosen.slice(from, to),
          };
          return to < chosen.length
            ? { ...page, has_more: true, older: String(to) }
            : { ...page, has_more: false };
        })
      ),
      implement(
        b.chat,
        answering(b.chat.id, (input: { readonly chat: string }) => ({
          chat: roomAt(input.chat).chat,
        }))
      ),
      implement(
        b.list,
        answering(b.list.id, (input: { readonly chat: string }) => ({
          has_more: false,
          messages: roomAt(input.chat).messages.toReversed(),
        }))
      ),
      implement(
        b.get,
        answering(
          b.get.id,
          (input: { readonly chat: string; readonly message: string }) => {
            const { chat, messages } = roomAt(input.chat);
            const message = [
              ...messages,
              ...[MINE, CAPTIONED, PICTURE, DELETED].map((id) =>
                mineOf(chat.account === "tg" ? "tg" : "wa", chat.id, id)
              ),
            ].find(({ id }) => id === input.message);
            assert.ok(message !== undefined);
            return { message };
          }
        )
      ),
      // As the bridges do: a page of everything found, then only the account's kept of it.
      implement(
        b.search,
        answering(b.search.id, (input: typeof b.search.input.Type) => {
          const found = rooms[name]
            .flatMap(({ messages }) => messages)
            .filter(
              ({ chat, text = "" }) =>
                text.includes(input.query ?? "") &&
                (input.chat === undefined || chat === input.chat)
            )
            .toSorted((x, y) => y.sent_at.localeCompare(x.sent_at));
          const edited = found.find(({ id }) => id === now.edited);
          if (edited !== undefined) {
            found.unshift({ ...edited, text: "parcel, as edited" });
          }
          const from = Number(input.cursor ?? "0");
          const to = from + (input.limit ?? 20);
          const page = {
            ...unconnectedOf(input.account),
            messages: found
              .slice(from, to)
              .filter(
                ({ account }) =>
                  input.account === undefined || account === input.account
              ),
          };
          return to < found.length
            ? { ...page, has_more: true, older: String(to) }
            : { ...page, has_more: false };
        })
      ),
      implement(
        b.people,
        answering(b.people.id, ({ account }: { readonly account: string }) => ({
          people: accounts.flatMap((id) =>
            id === account ? [PEOPLE[id]] : []
          ),
        }))
      ),
      implement(
        b.attachment,
        answering(
          b.attachment.id,
          (input: { readonly attachment: string }) => ({
            attachment: input.attachment,
            base64: "AQIDBA==",
            file_name: input.attachment.startsWith("closedroom")
              ? "tapir.png"
              : "photo.png",
            mime_type: "image/png",
            size_bytes: 4,
          })
        )
      ),
      implement(
        b.send,
        answering(b.send.id, (input: { readonly chat: string }) => ({
          chat: input.chat,
          message: "sent-1",
        }))
      ),
      implement(
        b.forward,
        answering(b.forward.id, () => ({ done: true as const }))
      ),
      // As the bridges do: a message that is not plain text is not edited.
      implement(b.edit, (input) => {
        asked.push({ id: b.edit.id, input });
        return input.message === MINE
          ? Effect.succeed({ done: true as const })
          : Effect.fail(
              notSupported({
                backend: name,
                operation: "edit",
                route: "another_route",
                why: "only plain text is edited here",
              })
            );
      }),
      implement(
        b.delete,
        answering(b.delete.id, () => ({ done: true as const }))
      ),
      implement(
        b.react,
        answering(b.react.id, () => ({ done: true as const }))
      ),
      implement(
        b.markRead,
        answering(b.markRead.id, () => ({ done: true as const }))
      ),
      implement(
        b.arrange,
        answering(b.arrange.id, () => ({ done: true as const }))
      ),
      implement(
        b.markUnread,
        answering(b.markUnread.id, () => ({ done: true as const }))
      ),
    ] as const;
  };

  const database = options.history === true ? postgresInMemory() : undefined;
  if (database !== undefined) {
    onTestFinished(database.close);
  }
  const objects = new Map<string, string>();
  /** approval-gate with receipts, standing in: what the person allowed, call by call. */
  const gate = new GateStandIn();
  const others = Layer.mergeAll(
    serve(
      implement(listFunctions, () =>
        Effect.succeed({
          functions: ["mix", "solo"].map((name) => ({
            function_id: `messages-${name}::accounts::list`,
          })),
        })
      ),
      implement(putObject, ({ body_base64, bucket, content_type, key }) =>
        Effect.sync(() => {
          objects.set(`${bucket}/${key}`, content_type);
          return {
            etag: "e1",
            size: Buffer.byteLength(body_base64, "base64"),
          };
        })
      ),
      implement(headObject, ({ bucket, key }) =>
        Effect.fromNullishOr(objects.get(`${bucket}/${key}`)).pipe(
          Effect.orDie,
          Effect.map((content_type) => ({
            content_type,
            etag: "e1",
            last_modified: "2026-12-01T00:00:00Z",
            size: 4,
          }))
        )
      ),
      implement(getObject, () =>
        Effect.succeed({
          body_base64: "AQIDBA==",
          content_type: "application/octet-stream",
          etag: "e1",
          length: 4,
          offset: 0,
          size: 4,
        })
      ),
      gate.consume,
      engineInfo(true),
      ...backendOf("mix", ["wa", "tg"]),
      ...backendOf("solo", ["sig"])
    ),
    database === undefined ? Layer.empty : database.layer
  );
  const live = Layer.mergeAll(
    hubServing(serve(...asBuiltFunctions)),
    others
  ).pipe(
    Layer.provide(settings.layer),
    Layer.provideMerge(
      testLayer({
        // Read at every call, so one hub answers several callers.
        get caller() {
          const { recognised, worker } = caller;
          return recognised === undefined ? { worker } : { recognised, worker };
        },
        intercept: ({ functionId }, proceed) => {
          if (functionId === "configuration::ensure") {
            return Effect.succeed({ action: "kept" });
          }
          if (functionId === "configuration::get") {
            return now.stored === undefined
              ? Effect.fail(
                  new CallFailed({
                    code: "function_not_found",
                    functionId,
                    message: "the configuration worker is not running yet",
                  })
                )
              : Effect.succeed({ id: "messages", value: now.stored });
          }
          return proceed;
        },
        name: "messages",
        onEvent: (event) => {
          events.push(event);
        },
      })
    ),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: {
            MESSAGES_ATTACHMENTS_BUCKET: "messages",
            // Blank is off, as unset is.
            MESSAGES_DATABASE: database === undefined ? "" : "messages",
            MESSAGES_FILE_BUCKETS: "messages,photos",
            MESSAGES_OWN_CHATS: "mix:open-own,mix:closedroom-own",
          },
        })
      )
    )
  );

  /** Stores the switches and has the hub read them, as a change in the console does. */
  const store = (mayRead: Switches) =>
    Effect.gen(function* storing() {
      now.stored = { agentsMayRead: mayRead };
      yield* call(reload, {});
    });

  /** Runs the test once the settings are read and, with the history on, everything is stored. */
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* running() {
          if (now.stored !== undefined) {
            yield* call(reload, {});
          }
          if (database !== undefined) {
            while (!(yield* call(backendsList, {})).history.available) {
              yield* Effect.yieldNow;
            }
            // A page of each account's chats, then of each chat's history: ten a run.
            for (let round = 0; round < 3; round += 1) {
              yield* call(backfill.spec, {});
            }
          }
          asked.length = 0;
          events.length = 0;
          return yield* effect;
        }).pipe(Effect.provide(live))
      )
    );

  /** The store as it is when a message came before any listing said which network it is on. */
  const forgetNetworks = Effect.promise(async () => {
    const db = await database?.pg;
    await db?.exec(
      "UPDATE accounts SET network = NULL; UPDATE chats SET network = NULL"
    );
  });

  /** Makes the call as `who`. */
  const as = <A, E>(
    who: Caller,
    calling: (metadata: {
      readonly metadata?: Schema.Json;
    }) => Effect.Effect<A, E, IIIWorker>
  ) =>
    Effect.suspend(() => {
      caller = who;
      return calling(
        who.session === undefined
          ? {}
          : { metadata: { __harness_session: who.session } }
      );
    });

  return {
    as,
    asked,
    events,
    forgetNetworks,
    gate,
    now,
    objects,
    run,
    store,
  };
};

const CURSOR = /"(?:cursor|newer|older)":"(?<cursor>[\w-]+)"/gu;

/** An answer or failure, given as JSON, with every cursor in it opened. */
export const opened = (text: string) => {
  const cursors = [...text.matchAll(CURSOR)].map((found) =>
    Buffer.from(found.groups?.cursor ?? "", "base64url").toString("utf-8")
  );
  return [text, ...cursors].join("\n");
};

/** Nothing of a closed chat is in the answer (as JSON), in a cursor of it, or on any wide event. */
export const saysNothingClosed = (
  answer: string,
  events: readonly WideEvent[],
  words = CLOSED
) => {
  assert.doesNotMatch(opened(answer), words);
  assert.doesNotMatch(eventText(events), words);
};

/** Every page of a listing, following its cursor to the end. */
export const pages = <
  A extends { readonly has_more: boolean; readonly older?: string },
  E,
  R,
>(
  one: (cursor: { readonly cursor?: string }) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* paging() {
    const read: A[] = [];
    let page = yield* one({});
    read.push(page);
    while (page.older !== undefined) {
      page = yield* one({ cursor: page.older });
      read.push(page);
      assert.ok(read.length < 50, "paging ends");
    }
    return read;
  });
