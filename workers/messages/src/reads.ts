// The hub's reads: each takes the backend from an id, asks it with the network's
// id, and puts the backend back on what comes back. A call that names no account asks every
// backend at once and says which could not answer.
import { Effect } from "effect";
import { implement } from "iii-effect";

import { ask, gather } from "./backends.ts";
import * as c from "./contracts.ts";
import { attachmentsBucket, fileIn, keep, mostBytes } from "./files.ts";
import { cursorOf, tag } from "./ids.ts";
import { BadId } from "./model.ts";
import type { Chat, Message } from "./model.ts";
import { namedNow } from "./own-chat.ts";
import { isOwn, OwnChats } from "./own.ts";
import { recipientsOf } from "./recipients.ts";
import { newestFirst, note, pageAcross, plan, via, viaChat } from "./route.ts";

export const backendsListLive = implement(c.backendsList, () =>
  Effect.gen(function* listing() {
    const gathered = yield* gather((backend) =>
      ask(backend, (b) => b.accounts, {})
    );
    yield* note({ backends: gathered.answers.length });
    return {
      backends: gathered.answers.map(({ answer, backend }) => ({
        backend,
        networks: [
          ...new Set(answer.accounts.map((each) => each.network)),
        ].toSorted(),
      })),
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
    yield* note({ backends: backends.length, chats: chats.length });
    return { chats, ...pageAcross(gathered, own) };
  })
);

export const searchLive = implement(c.search, (input) =>
  Effect.gen(function* searching() {
    const { backends, natives, own, rest } = yield* plan(input, [
      input.chat,
      input.account,
    ]);
    // The chat's id first when both are named; an account alone otherwise.
    const [chat, account] =
      input.chat === undefined ? [undefined, natives[0]] : natives;
    const gathered = yield* gather((backend) => {
      const asked = { ...rest, ...own(backend) };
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
      words: input.query !== undefined,
    });
    return { messages, ...pageAcross(gathered, own) };
  })
);

export const chatsGetLive = implement(c.chatsGet, (input) =>
  viaChat(input, (b) => b.chat).pipe(
    Effect.map(({ answer, backend }) => ({
      chat: tag(backend).chat(answer.chat),
      shown: {
        network: answer.chat.network,
        recipients: recipientsOf(answer.chat),
        to: answer.chat.title,
      },
    }))
  )
);

export const listLive = implement(c.list, (input) =>
  Effect.gen(function* listing() {
    const { backends, natives, own, rest } = yield* plan(input, [input.chat]);
    const [backend] = backends;
    const [chat] = natives;
    if (backend === undefined || chat === undefined) {
      return yield* new BadId({ id: input.chat, reason: "it names no chat" });
    }
    const answer = yield* ask(backend, (b) => b.list, {
      ...rest,
      ...own(backend),
      chat,
    });
    yield* note({ backend, listed: answer.messages.length });
    // A chat's history pages both ways: its backend's cursors as they are, each in a joined
    // cursor, and has_more for the direction paged.
    const page = {
      has_more: answer.has_more,
      messages: answer.messages.map(tag(backend).message),
    };
    const older =
      answer.older === undefined
        ? page
        : { ...page, older: cursorOf(backend, answer.older) };
    return answer.newer === undefined
      ? older
      : { ...older, newer: cursorOf(backend, answer.newer) };
  })
);

export const getLive = implement(c.get, (input) =>
  viaChat(input, (b) => b.get).pipe(
    Effect.map(({ answer, backend }) => ({
      message: tag(backend).message(answer.message),
    }))
  )
);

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
    const stored = yield* keep(bucket, input.attachment, answer);
    const { base64: _bytes, ...about } = answer;
    return { ...about, ...stored, attachment: input.attachment };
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
    return answer;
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
