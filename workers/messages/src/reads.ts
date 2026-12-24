// The hub's reads: each takes the backend from an id, asks it with the network's
// id, and puts the backend back on what comes back. A call that names no account asks every
// backend at once and says which could not answer. A chat's messages are the exception while the
// history is on: list, get and search answer from the store (history.ts), and listings record the
// accounts and chats they saw so the backfill pages their history in. Off, they all go to the
// backends and nothing is recorded.
import { Effect } from "effect";
import type { Schema, Types } from "effect";
import type { SqlError } from "effect/sql";
import { implement } from "iii-effect";

import { ask, gather } from "./backends.ts";
import * as c from "./contracts.ts";
import { directoryEntry } from "./display.ts";
import { attachmentsBucket, fileIn, keep, mostBytes } from "./files.ts";
import { listHistory } from "./history-away.ts";
import { availability, historyIsOn, stored } from "./history-state.ts";
import { getFromStore, searchStore, timeOr } from "./history.ts";
import { tag } from "./ids.ts";
import type { Chat, Message } from "./model.ts";
import { namedNow } from "./own-chat.ts";
import { isOwn, OwnChats } from "./own.ts";
import { recipientsOf } from "./recipients.ts";
import { newestFirst, note, pageAcross, plan, via, viaChat } from "./route.ts";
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
      unanswered: gathered.unanswered,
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
    yield* remember(recordAccounts(accounts));
    yield* note({
      accounts: accounts.length,
      unanswered: gathered.unanswered.length,
    });
    return { accounts, unanswered: gathered.unanswered };
  })
);

export const chatsListLive = implement(c.chatsList, (input) =>
  Effect.gen(function* listing() {
    const { backends, natives, own, rest } = yield* plan(input, [
      input.account,
    ]);
    const [account] = natives;
    const gathered = yield* gather((backend) => {
      const asked = { ...rest, ...own(backend) };
      return ask(
        backend,
        (b) => b.chats,
        account === undefined ? asked : { ...asked, account }
      );
    }, backends);
    const chats: Chat[] = gathered.answers
      .flatMap(({ answer, backend }) => answer.chats.map(tag(backend).chat))
      .toSorted((a, b) => newestFirst(a.last_activity, b.last_activity));
    yield* remember(recordChats(chats));
    yield* note({ backends: backends.length, chats: chats.length });
    return { chats, ...pageAcross(gathered, own) };
  })
);

/** A time as a backend compares it with `sent_at`, as text: ISO 8601 in UTC, to the millisecond. */
const inUtc = (at: string) =>
  timeOr(at).pipe(Effect.map((ms) => new Date(ms).toISOString()));

/** messages::search through the backends' own search, newest first across them. */
const searchBackends = (input: typeof c.search.input.Type) =>
  Effect.gen(function* searching() {
    const { backends, natives, own, rest } = yield* plan(input, [
      input.chat,
      input.account,
    ]);
    // The chat's id first when both are named; an account alone otherwise.
    const [chat, account] =
      input.chat === undefined ? [undefined, natives[0]] : natives;
    const times: Types.Mutable<Pick<typeof input, "after" | "before">> = {};
    if (input.after !== undefined) {
      times.after = yield* inUtc(input.after);
    }
    if (input.before !== undefined) {
      times.before = yield* inUtc(input.before);
    }
    const gathered = yield* gather((backend) => {
      const asked = { ...rest, ...times, ...own(backend) };
      const inAccount = account === undefined ? asked : { ...asked, account };
      return ask(
        backend,
        (b) => b.search,
        chat === undefined ? inAccount : { ...inAccount, chat }
      );
    }, backends);
    const messages: Message[] = gathered.answers
      .flatMap(({ answer, backend }) =>
        answer.messages.map(tag(backend).message)
      )
      .toSorted((a, b) => newestFirst(a.sent_at, b.sent_at));
    yield* note({
      backends: backends.length,
      found: messages.length,
      history_off: true,
      words: input.query !== undefined,
    });
    return { messages, ...pageAcross(gathered, own) };
  });

// Searches the store while the history is on: what backends delivered, reads went through for and
// the backfill paged in. Off, each backend searches its own.
export const searchLive = implement(c.search, (input) =>
  Effect.gen(function* searching() {
    return (yield* historyIsOn)
      ? yield* searchStore(input)
      : yield* searchBackends(input);
  })
);

export const chatsGetLive = implement(c.chatsGet, (input) =>
  Effect.gen(function* reading() {
    const { answer, backend } = yield* viaChat(input, (b) => b.chat);
    // Which of the person's accounts a write here is sent from, as its approval names it: its
    // number or handle beside the hub's id. The accounts list only adds the name, so when it does
    // not answer the chat is still read, its account named by its id alone, which a write takes.
    const accounts = yield* ask(backend, (b) => b.accounts, {}).pipe(
      Effect.map((listed) => listed.accounts),
      Effect.orElseSucceed(() => [])
    );
    const chat = tag(backend).chat(answer.chat);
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

export const listLive = implement(c.list, (input) => listHistory(input));

export const getLive = implement(c.get, (input) => getFromStore(input));

// The backend hands over the bytes; the hub puts them into storage and says where, so no file
// crosses a caller's answer.
export const attachmentsGetLive = implement(c.attachmentsGet, (input) =>
  Effect.gen(function* fetching() {
    // Nowhere to put it: refused before the backend is asked for the bytes.
    const bucket = yield* attachmentsBucket;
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
    const put = yield* keep(bucket, input.attachment, answer);
    const { base64: _bytes, ...about } = answer;
    return { ...about, ...put, attachment: input.attachment };
  })
);

export const filesGetLive = implement(c.filesGet, (input) =>
  Effect.gen(function* looking() {
    const found = yield* fileIn(input);
    yield* note({ file_bytes: found.size_bytes, file_type: found.mime_type });
    return found;
  })
);

export const peopleSearchLive = implement(c.peopleSearch, (input) =>
  Effect.gen(function* searching() {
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

export const chatsOwnLive = implement(c.chatsOwn, () =>
  Effect.gen(function* listing() {
    const named = yield* OwnChats;
    const chats = yield* Effect.all(
      named.map((id) =>
        namedNow(id).pipe(
          Effect.map(({ alone, network, title }) => ({
            alone,
            chat: id,
            network,
            title,
          })),
          // A named chat that cannot be read now is listed as such; nothing reaches it.
          Effect.catch(() =>
            Effect.succeed({ alone: false, chat: id, network: "", title: "" })
          )
        )
      ),
      { concurrency: "unbounded" }
    );
    yield* note({ named: chats.length });
    return { chats };
  })
);

export const chatsOwnCandidatesLive = implement(c.chatsOwnCandidates, () =>
  Effect.gen(function* proposing() {
    const gathered = yield* gather((backend) =>
      ask(backend, (b) => b.chats, { kind: "direct", limit: 100 })
    );
    const chats = gathered.answers.flatMap(({ answer, backend }) =>
      answer.chats
        .map(tag(backend).chat)
        .filter(isOwn)
        .map((each) => ({
          chat: each.id,
          network: each.network,
          title: each.title,
        }))
    );
    yield* note({ candidates: chats.length });
    return { chats, unanswered: gathered.unanswered };
  })
);
