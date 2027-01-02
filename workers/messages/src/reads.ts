// The hub's reads: each takes the backend from an id, asks it with the network's
// id, and puts the backend back on what comes back. A call that names no account asks every
// backend at once and says which could not answer. A chat's messages are the exception while the
// history is on: list, get and search answer from the store (history.ts), and listings record the
// accounts and chats they saw so the backfill pages their history in. Off, they all go to the
// backends and nothing is recorded.
//
// Each asks first whether the caller may read what it names (networks.ts): a network closed to
// agents is refused to every caller but the console, and a listing leaves it out and names it.
import { Clock, Duration, Effect } from "effect";
import type { Schema } from "effect";
import type { SqlError } from "effect/sql";
import { implement } from "iii-effect";

import { mayRead, reader } from "./agents.ts";
import { ask, gather, silentAt } from "./backends.ts";
import type { Gathered } from "./backends.ts";
import * as c from "./contracts.ts";
import { directoryEntry } from "./display.ts";
import {
  attachmentsBucket,
  fileIn,
  keep,
  mayReadFile,
  mostBytes,
} from "./files.ts";
import { listHistory } from "./history-away.ts";
import { availability, historyIsOn, stored } from "./history-state.ts";
import { getFromStore, searchStore } from "./history.ts";
import { splitSame, tag } from "./ids.ts";
import type { Chat } from "./model.ts";
import {
  learnAccounts,
  learnChats,
  learnMessages,
  mayReadAccount,
  mayReadAttachment,
  mayReadChat,
} from "./networks.ts";
import { namedNow } from "./own-chat.ts";
import { isOwn, OwnChats } from "./own.ts";
import { recipientsOf } from "./recipients.ts";
import {
  askEach,
  leftOutOf,
  newestFirst,
  note,
  pageAcross,
  plan,
  via,
  viaChat,
} from "./route.ts";
import type { Asked } from "./route.ts";
import { searchBackends } from "./search.ts";
import { fromOf } from "./shown.ts";
import { recordAccounts, recordChats } from "./store.ts";

/**
 * What a listing saw, recorded for the backfill. A store that cannot take it now (or is away)
 * costs the listing nothing: the next listing or backfill run records it.
 */
const remember = <E extends SqlError.SqlError | Schema.SchemaError, R>(
  recording: Effect.Effect<void, E, R>
) =>
  Effect.gen(function* recordingIfOn() {
    if (!(yield* historyIsOn)) {
      return;
    }
    yield* stored(recording).pipe(
      Effect.matchEffect({
        onFailure: () => note({ recorded: false }),
        onSuccess: () => Effect.void,
      })
    );
  });

/** The backends that could not list their accounts, and the networks those that did could not ask. */
const unansweredOf = ({
  answers,
  unanswered,
}: Gathered<{ readonly silent_networks?: readonly string[] }>) => [
  ...unanswered,
  ...answers.flatMap(({ answer, backend }) =>
    silentAt(backend, answer.silent_networks)
  ),
];

export const backendsListLive = implement(c.backendsList, () =>
  Effect.gen(function* listing() {
    const gathered = yield* gather((backend) =>
      ask(backend, (b) => b.accounts, {})
    );
    const history = yield* availability;
    yield* note({
      backends: gathered.answers.length,
      history: history.available,
    });
    return {
      backends: gathered.answers.map(({ answer, backend }) => ({
        backend,
        networks: [
          ...new Set(answer.accounts.map((each) => each.network)),
        ].toSorted(),
      })),
      history,
      unanswered: unansweredOf(gathered),
    };
  })
);

export const accountsListLive = implement(c.accountsList, () =>
  Effect.gen(function* listing() {
    const gathered = yield* gather((backend) =>
      ask(backend, (b) => b.accounts, {})
    );
    const accounts = gathered.answers.flatMap(({ answer, backend }) =>
      answer.accounts.map(tag(backend).account)
    );
    yield* learnAccounts(accounts);
    yield* remember(recordAccounts(accounts));
    const unanswered = unansweredOf(gathered);
    yield* note({ accounts: accounts.length, unanswered: unanswered.length });
    return { accounts, unanswered };
  })
);

/** The chats the caller may read, newest activity first; the networks of the others are noted. */
const readable = (chats: readonly Chat[], leftOut: Set<string>) =>
  Effect.gen(function* choosing() {
    yield* learnChats(chats);
    const { closed } = yield* reader;
    return chats
      .filter(({ network }) => {
        // Only a network its backend did not list among its accounts gets this far.
        const shut = closed(network);
        if (shut) {
          leftOut.add(network);
        }
        return !shut;
      })
      .toSorted((a, b) => newestFirst(a.last_activity, b.last_activity));
  });

export const chatsListLive = implement(c.chatsList, (input) =>
  Effect.gen(function* listing() {
    if (input.account !== undefined) {
      yield* mayReadAccount(input.account);
    }
    const planned = yield* plan(input, [input.account]);
    const { leftOut, natives, own, rest } = planned;
    const gathered = yield* askEach(planned, (asked) => {
      const account = asked.account ?? natives[0];
      const page = { ...rest, ...own(asked.key) };
      return ask(
        asked.backend,
        (b) => b.chats,
        account === undefined ? page : { ...page, account }
      );
    });
    const every = gathered.answers.flatMap(({ answer, asked }) =>
      answer.chats.map(tag(asked.backend).chat)
    );
    yield* remember(recordChats(every));
    const chats = yield* readable(every, leftOut);
    yield* note({ backends: planned.asks.length, chats: chats.length });
    return { chats, ...pageAcross(gathered, planned), ...leftOutOf(leftOut) };
  })
);

// Searches the store while the history is on: what backends delivered, reads went through for and
// the backfill paged in. Off, each backend searches its own.
export const searchLive = implement(c.search, (input) =>
  Effect.gen(function* searching() {
    // Ids of two backends are refused before either is asked.
    yield* splitSame(
      [input.chat, input.account].filter((each) => each !== undefined)
    );
    if (input.chat !== undefined) {
      yield* mayReadChat(input.chat);
    }
    // Each on its own: the chat's network being open says nothing of the account's.
    if (input.account !== undefined) {
      yield* mayReadAccount(input.account);
    }
    const page = (yield* historyIsOn)
      ? yield* searchStore(input)
      : yield* searchBackends(input);
    yield* learnMessages(page.messages);
    return page;
  })
);

export const chatsGetLive = implement(c.chatsGet, (input) =>
  Effect.gen(function* reading() {
    yield* mayReadChat(input.chat);
    const { answer, backend } = yield* viaChat(input, (b) => b.chat);
    // As the backend says it now, whatever was known of the chat before.
    yield* mayRead(answer.chat.network);
    // Which of the person's accounts a write here is sent from, as its approval names it: its
    // number or handle beside the hub's id. The accounts list only adds the name, so when it does
    // not answer the chat is still read, its account named by its id alone, which a write takes.
    const accounts = yield* ask(backend, (b) => b.accounts, {}).pipe(
      Effect.map((listed) => listed.accounts),
      Effect.orElseSucceed(() => [])
    );
    const chat = tag(backend).chat(answer.chat);
    yield* learnChats([chat]);
    return {
      chat,
      shown: {
        from: fromOf(
          accounts.find((each) => each.id === answer.chat.account),
          tag(backend).id(answer.chat.account)
        ),
        network: answer.chat.network,
        recipients: recipientsOf(answer.chat),
        to: chat.title,
      },
    };
  })
);

export const listLive = implement(c.list, (input) =>
  Effect.gen(function* listing() {
    yield* mayReadChat(input.chat);
    const page = yield* listHistory(input);
    yield* learnMessages(page.messages);
    return page;
  })
);

export const getLive = implement(c.get, (input) =>
  Effect.gen(function* getting() {
    yield* mayReadChat(input.chat);
    const found = yield* getFromStore(input);
    yield* learnMessages([found.message]);
    return found;
  })
);

// The backend hands over the bytes; the hub puts them into storage and says where, so no file
// crosses a caller's answer.
export const attachmentsGetLive = implement(c.attachmentsGet, (input) =>
  Effect.gen(function* fetching() {
    // Nowhere to put it: refused before the backend is asked for the bytes.
    const bucket = yield* attachmentsBucket;
    const network = yield* mayReadAttachment(input.attachment);
    const most = Math.min(
      input.most_bytes ?? Number.POSITIVE_INFINITY,
      yield* mostBytes
    );
    const { answer } = yield* via(
      "attachment",
      { ...input, most_bytes: most },
      (b) => b.attachment
    );
    yield* note({ bytes: answer.size_bytes, mime_type: answer.mime_type });
    const put = yield* keep(bucket, input.attachment, answer, network);
    const { base64: _bytes, ...about } = answer;
    return { ...about, ...put, attachment: input.attachment };
  })
);

export const filesGetLive = implement(c.filesGet, (input) =>
  Effect.gen(function* looking() {
    yield* mayReadFile(input);
    const found = yield* fileIn(input);
    yield* note({ file_bytes: found.size_bytes, file_type: found.mime_type });
    return found;
  })
);

export const peopleSearchLive = implement(c.peopleSearch, (input) =>
  Effect.gen(function* searching() {
    yield* mayReadAccount(input.account);
    const { answer } = yield* via("account", input, (b) => b.people);
    yield* note({ found: answer.people.length });
    return {
      ...answer,
      people: answer.people.map((person) =>
        directoryEntry(person, input.query)
      ),
    };
  })
);

/**
 * A named chat that cannot be read now, or whose network cannot be told, is listed as such:
 * nothing reaches it, and nothing is said of it but the id the hub's environment names.
 */
const unreadable = (chat: string) => ({
  alone: false,
  chat,
  network: "",
  title: "",
});

export const chatsOwnLive = implement(c.chatsOwn, () =>
  Effect.gen(function* listing() {
    const named = yield* OwnChats;
    const { closed } = yield* reader;
    const chats = yield* Effect.all(
      named.map((id) =>
        namedNow(id).pipe(
          Effect.map(({ alone, network, title }) =>
            network.trim() === "" && closed(network)
              ? unreadable(id)
              : { alone, chat: id, network, title }
          ),
          Effect.catch(() => Effect.succeed(unreadable(id)))
        )
      ),
      { concurrency: "unbounded" }
    );
    const shut = chats.filter(
      ({ network }) => network !== "" && closed(network)
    );
    yield* note({ named: chats.length, networks_left_out: shut.length });
    return {
      chats: chats.filter((each) => !shut.includes(each)),
      ...leftOutOf(shut.map(({ network }) => network)),
    };
  })
);

// A page can cost a backend as much as its whole list, so the search for the person's own chats
// reads a few of 100 direct chats each and stops early when they come slowly.
const MOST_PAGES = 5;
const MOST_TIME = Duration.seconds(20);

/** Keep the same account on every page. A joined cursor can contain account ids, so it stays here. */
const candidatesIn = ({ account, backend }: Asked) =>
  Effect.gen(function* scanning() {
    const direct = { kind: "direct" as const, limit: 100 };
    const input = account === undefined ? direct : { ...direct, account };
    const seen = new Set<string>();
    const chats = new Map<string, Chat>();
    const silent = new Set<string>();
    const until =
      (yield* Clock.currentTimeMillis) + Duration.toMillis(MOST_TIME);
    let page = yield* ask(backend, (b) => b.chats, input);
    let failed = false;
    while (true) {
      for (const chat of page.chats) {
        if (isOwn(chat)) {
          chats.set(chat.id, chat);
        }
      }
      for (const network of page.silent_networks ?? []) {
        silent.add(network);
      }
      const cursor = page.older;
      const left = until - (yield* Clock.currentTimeMillis);
      if (
        !page.has_more ||
        cursor === undefined ||
        seen.has(cursor) ||
        seen.size >= MOST_PAGES - 1 ||
        left <= 0
      ) {
        break;
      }
      seen.add(cursor);
      const next = yield* Effect.result(
        ask(backend, (b) => b.chats, { ...input, cursor }).pipe(
          Effect.timeout(Duration.millis(left))
        )
      );
      if (next._tag === "Failure") {
        failed = true;
        break;
      }
      page = next.success;
    }
    return {
      chats: [...chats.values()],
      failed,
      has_more: page.has_more,
      silent_networks: [...silent],
    };
  });

export const chatsOwnCandidatesLive = implement(c.chatsOwnCandidates, () =>
  Effect.gen(function* proposing() {
    const planned = yield* plan({}, []);
    const gathered = yield* askEach(planned, candidatesIn);
    const every = gathered.answers.flatMap(({ answer, asked }) =>
      answer.chats.map(tag(asked.backend).chat)
    );
    const own = yield* readable(every, planned.leftOut);
    const chats = own.map(({ id, network, title }) => ({
      chat: id,
      network,
      title,
    }));
    yield* note({ candidates: chats.length });
    const missing = [...gathered.missing];
    for (const { answer, asked } of gathered.answers) {
      if (answer.failed) {
        missing.push({
          asked,
          reason: "A later page of direct chats did not answer.",
        });
      }
    }
    const { unanswered } = pageAcross({ ...gathered, missing }, planned);
    return {
      chats,
      has_more: gathered.answers.some(({ answer }) => answer.has_more),
      unanswered,
      ...leftOutOf(planned.leftOut),
    };
  })
);
