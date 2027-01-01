// Reading the history: messages::list, get and search answer from the store while the history is
// on; off, get asks the backend alone here, and history-away.ts and reads.ts send list and search
// to the backends. A chat whose history the store has never read goes through its backend once,
// and what came back is kept; paging back past what the store holds reads the backend's next page
// from the chat's cursor and keeps it too. Cursors given out here name a place in the store (a
// time and a message), never a backend's, and never a row number: rows are counted across every
// chat, so two of them would say how much was stored in between, in chats left out too.
import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { Statement } from "effect/sql";

import { reader, uncheckedReason } from "./agents.ts";
import { ask } from "./backends.ts";
import type * as c from "./contracts.ts";
import { historyIsOn, isHistoryAway, stored } from "./history-state.ts";
import { split, splitSame, tag } from "./ids.ts";
import { BadId } from "./model.ts";
import type { Message } from "./model.ts";
import { accountsSeen } from "./networks.ts";
import { leftOutOf, note } from "./route.ts";
import { settings } from "./settings.ts";
import {
  backendsUnnamed,
  decodeBody,
  Exact,
  foldWords,
  historyOf,
  keepMessages,
  moveHistory,
  networksHeld,
  onNetworks,
  recordAccounts,
  storedMessage,
} from "./store.ts";
import type { History } from "./store.ts";

/** Backend pages one list call reads at most to fill a page the store runs short of. */
const READ_THROUGH_PAGES = 3;

/** A place in the store: a message, and the time it was sent. */
const MessagePlace = Schema.Struct({
  at: Schema.Int,
  chat: Schema.String,
  id: Schema.String,
});
/** The same by its row, as cursors named it before; they still page. */
const RowPlace = Schema.Struct({ at: Schema.Int, n: Schema.Int });
const StorePlace = Schema.Union([MessagePlace, RowPlace]);
type Place = typeof StorePlace.Type;
const PlaceJson = Schema.fromJsonString(Schema.Struct({ history: StorePlace }));
const encodePlace = Schema.encodeSync(PlaceJson);
const decodePlace = Schema.decodeUnknownOption(PlaceJson);

const cursorAt = (place: Place) =>
  Buffer.from(encodePlace({ history: place })).toString("base64url");
const placeOf = (cursor: string) =>
  Option.match(
    decodePlace(Buffer.from(cursor, "base64url").toString("utf-8")),
    {
      onNone: () =>
        Effect.fail(
          new BadId({
            id: cursor,
            reason: "not a cursor this function gave out",
          })
        ),
      onSome: ({ history }) => Effect.succeed(history),
    }
  );

/** A stored message as reads select it: its place (a BIGINT, as a decimal string) and its body. */
const PageRow = Schema.Struct({
  body: Schema.Unknown,
  chat: Schema.String,
  id: Schema.String,
  sent_ms: Exact,
});
type Row = typeof PageRow.Type;
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(PageRow));
const bodies = (rows: readonly Row[]) =>
  Effect.all(rows.map((row) => decodeBody(row.body)));
const placeOfRow = ({ chat, id, sent_ms }: Row): Place => ({
  at: sent_ms,
  chat,
  id,
});

/**
 * The messages on one side of a place, among those `within`, which also bounds what the place may
 * name: a message outside it is as unknown as one that is not there, and the page then starts at
 * its time, so none is skipped and nothing says whether it exists.
 */
const beside = (
  place: Place,
  direction: "newer" | "older",
  within: Statement.Fragment
) =>
  Effect.gen(function* placing() {
    const sql = yield* SqlClient.SqlClient;
    const row = (unknown: Statement.Fragment) =>
      "n" in place
        ? sql`${place.n}`
        : sql`COALESCE((SELECT n FROM messages WHERE chat = ${place.chat} AND id = ${place.id} AND ${within}), ${unknown})`;
    return direction === "older"
      ? sql`(sent_ms, n) < (${place.at}, ${row(sql`9223372036854775807`)})`
      : sql`(sent_ms, n) > (${place.at}, ${row(sql`0`)})`;
  });

/**
 * A backend's page of a chat, kept, and the chat's history moved on from `from`. The first page
 * read (no cursor) is the newest; each next one is older.
 */
export const readThrough = (
  chat: string,
  from: { readonly cursor: string | undefined }
) =>
  Effect.gen(function* reading() {
    const { backend, native } = yield* split(chat);
    const answer = yield* ask(
      backend,
      (b) => b.list,
      from.cursor === undefined
        ? { chat: native }
        : { chat: native, cursor: from.cursor }
    );
    const messages = answer.messages.map(tag(backend).message);
    yield* stored(keepMessages(backend, messages));
    const more = answer.has_more && answer.older !== undefined;
    const to: { history: History; cursor: string | undefined } = more
      ? { cursor: answer.older, history: "paging" }
      : { cursor: undefined, history: "complete" };
    yield* stored(moveHistory(chat, messages[0]?.account, from, to));
    return { messages, to };
  });

/** Reads a never-read chat through its backend once; a failure leaves the store as it was. */
const readOnce = (chat: string) =>
  Effect.gen(function* once() {
    const state = yield* stored(historyOf(chat));
    if (state.history !== "none") {
      return { failed: undefined, state };
    }
    const read = yield* readThrough(chat, { cursor: undefined }).pipe(
      Effect.result
    );
    yield* note({ read_through: read._tag === "Success" });
    return read._tag === "Success"
      ? {
          failed: undefined,
          state: {
            cursor: read.success.to.cursor,
            history: read.success.to.history,
          },
        }
      : { failed: read.failure, state };
  });

const pageQuery = (
  chat: string,
  place: Place | undefined,
  direction: "older" | "newer",
  size: number
) =>
  Effect.gen(function* querying() {
    const sql = yield* SqlClient.SqlClient;
    const inChat = sql`chat = ${chat}`;
    const from =
      place === undefined ? sql`TRUE` : yield* beside(place, direction, inChat);
    if (direction === "newer") {
      const rows = yield* decodeRows(
        yield* sql`SELECT chat, id, sent_ms, body FROM messages WHERE ${inChat} AND ${from} ORDER BY sent_ms ASC, n ASC LIMIT ${size + 1}`
      );
      return [...rows.slice(0, size).toReversed(), ...rows.slice(size)];
    }
    return yield* decodeRows(
      yield* sql`SELECT chat, id, sent_ms, body FROM messages WHERE ${inChat} AND ${from} ORDER BY sent_ms DESC, n DESC LIMIT ${size + 1}`
    );
  });

/** messages::list from the store. */
export const listFromStore = (input: typeof c.list.input.Type) =>
  Effect.gen(function* listing() {
    yield* split(input.chat);
    const place =
      input.cursor === undefined ? undefined : yield* placeOf(input.cursor);
    const direction = input.direction ?? "older";
    const { historyPage } = yield* settings.get;
    const first = yield* readOnce(input.chat);
    let { state } = first;
    let rows = yield* stored(
      pageQuery(input.chat, place, direction, historyPage)
    );
    if (first.failed !== undefined && rows.length === 0) {
      return yield* Effect.fail(first.failed);
    }
    // Paging back past what the store holds reads the backend's next pages, a few at most.
    const mostReads = direction === "older" ? READ_THROUGH_PAGES : 0;
    let read = 0;
    while (
      read < mostReads &&
      rows.length < historyPage &&
      (state.history === "paging" || state.history === "reached")
    ) {
      read += 1;
      const more = yield* readThrough(input.chat, state).pipe(Effect.result);
      if (more._tag === "Failure") {
        yield* note({ read_through_failed: more.failure._tag });
        break;
      }
      state = more.success.to;
      rows = yield* stored(
        pageQuery(input.chat, place, direction, historyPage)
      );
    }
    const page = rows.slice(0, historyPage);
    const messages = yield* stored(bodies(page));
    const beyond = rows.length > historyPage;
    const hasMore =
      direction === "older" ? beyond || state.history !== "complete" : beyond;
    yield* note({ listed: messages.length, read_back: read });
    const [newest] = page;
    const oldest = page.at(-1);
    const olderCursor =
      oldest !== undefined && (direction === "newer" || hasMore)
        ? cursorAt(placeOfRow(oldest))
        : undefined;
    let newerCursor: string | undefined;
    if (newest !== undefined) {
      newerCursor = cursorAt(placeOfRow(newest));
    } else if (direction === "newer") {
      newerCursor = input.cursor;
    }
    const out = { has_more: hasMore, messages };
    const withOlder =
      olderCursor === undefined ? out : { ...out, older: olderCursor };
    return newerCursor === undefined
      ? withOlder
      : { ...withOlder, newer: newerCursor };
  });

/**
 * messages::get from the store. A message the store lacks, one still pending, and one of the
 * person's own, which an edit has to show as it reads now though not every edit is handed over, is
 * asked of its backend and kept; when the backend cannot answer, the stored copy stands. While the history is
 * away or off, the backend answers alone and nothing is kept.
 */
export const getFromStore = (input: typeof c.get.input.Type) =>
  Effect.gen(function* getting() {
    const { backend, native } = yield* split(input.chat);
    const on = yield* historyIsOn;
    const found = on
      ? yield* stored(storedMessage(input.chat, input.message)).pipe(
          Effect.map((held) => ({ away: false, held })),
          Effect.catchIf(isHistoryAway, () =>
            Effect.succeed({ away: true, held: undefined })
          )
        )
      : { away: true, held: undefined };
    const { held } = found;
    const mayHaveChanged =
      held?.pending === true ||
      (held?.message.from_me === true && held.message.deleted !== true);
    if (held !== undefined && !mayHaveChanged) {
      yield* note({ backend, from: "store" });
      return { message: held.message };
    }
    const asked = yield* ask(backend, (b) => b.get, {
      chat: native,
      message: input.message,
    }).pipe(Effect.result);
    if (asked._tag === "Failure") {
      if (held !== undefined) {
        yield* note({ backend, from: "store" });
        return { message: held.message };
      }
      return yield* Effect.fail(asked.failure);
    }
    const message = tag(backend).message(asked.success.message);
    yield* note({
      backend,
      from: "backend",
      history_away: on && found.away,
      history_off: !on,
    });
    if (!found.away) {
      // A store that went away in between costs the read nothing: the message is answered.
      yield* stored(keepMessages(backend, [message])).pipe(
        Effect.catchIf(isHistoryAway, () => note({ kept: false }))
      );
    }
    return { message };
  });

/** The words of a search as the index holds them; every one is required (`plainto_tsquery`). */
const wordsOf = (query: string) => foldWords(query).trim();

const MEDIA_LIKE = {
  file: "%,file,%",
  image: "%,image,%",
  link: "%,link,%",
  video: "%,video,%",
} as const;

/** A time a caller gave, in milliseconds; one that is no time is refused. */
export const timeOr = (at: string) =>
  Effect.gen(function* parsing() {
    const parsed = Date.parse(at);
    if (Number.isNaN(parsed)) {
      return yield* new BadId({ id: at, reason: "not a time in ISO 8601" });
    }
    return parsed;
  });

/**
 * What a search across networks may answer from. Nothing is asked for a caller nothing is closed
 * to. For the others: the networks the store has that are open, and by name those that are not;
 * an account whose network the store does not know yet is asked of its backend first, and one
 * that cannot say is told as unanswered, its messages left out.
 */
const searchable = Effect.gen(function* deciding() {
  const { all, closed } = yield* reader;
  if (all) {
    return { closed: [], open: undefined, unanswered: [] };
  }
  const listed = yield* accountsSeen(yield* stored(backendsUnnamed));
  yield* stored(
    recordAccounts(listed.answers.flatMap(({ answer }) => answer.accounts))
  );
  // A backend that answered may still not list an account it once had.
  const still = new Set(yield* stored(backendsUnnamed));
  const missing = listed.answers
    .filter(({ backend }) => still.has(backend))
    .map(({ backend }) => ({
      backend,
      reason: uncheckedReason("it no longer lists an account it had"),
    }));
  const networks = yield* stored(networksHeld);
  return {
    closed: networks.filter(closed),
    open: networks.filter((network) => !closed(network)),
    unanswered: [...listed.unanswered, ...missing],
  };
});

/** messages::search over the store: every account's history unless an account or chat is named. */
export const searchStore = (input: typeof c.search.input.Type) =>
  Effect.gen(function* searching() {
    yield* splitSame(
      [input.chat, input.account].filter((each) => each !== undefined)
    );
    const place =
      input.cursor === undefined ? undefined : yield* placeOf(input.cursor);
    const first =
      input.chat === undefined ? undefined : yield* readOnce(input.chat);
    const after =
      input.after === undefined ? undefined : yield* timeOr(input.after);
    const before =
      input.before === undefined ? undefined : yield* timeOr(input.before);
    const words = wordsOf(input.query ?? "");
    const limit = input.limit ?? 20;
    // An account or chat named was checked before (reads.ts): it is on one network, which is open.
    const across = input.chat === undefined && input.account === undefined;
    const may = across
      ? yield* searchable
      : { closed: [], open: undefined, unanswered: [] };
    const rows = yield* stored(
      Effect.gen(function* querying() {
        const sql = yield* SqlClient.SqlClient;
        // Filtered here, never after the page was cut: a page is full, and its cursor and
        // has_more speak only of what the caller may read.
        const allowed =
          may.open === undefined ? sql`TRUE` : yield* onNetworks(may.open);
        const within = [allowed];
        if (input.chat !== undefined) {
          within.push(sql`chat = ${input.chat}`);
        }
        if (input.account !== undefined) {
          within.push(sql`account = ${input.account}`);
        }
        const where = [sql`NOT deleted`, ...within];
        if (after !== undefined) {
          where.push(sql`sent_ms > ${after}`);
        }
        if (before !== undefined) {
          where.push(sql`sent_ms < ${before}`);
        }
        if (input.from === "me") {
          where.push(sql`from_me`);
        } else if (input.from === "others") {
          where.push(sql`NOT from_me`);
        } else if (input.from !== undefined) {
          where.push(sql`sender_id = ${input.from}`);
        }
        if (input.media === "any") {
          where.push(sql`media != ''`);
        } else if (input.media !== undefined) {
          where.push(sql`media LIKE ${MEDIA_LIKE[input.media]}`);
        }
        if (words !== "") {
          where.push(sql`search @@ plainto_tsquery('simple', ${words}::text)`);
        }
        if (place !== undefined) {
          where.push(yield* beside(place, "older", sql.and(within)));
        }
        return yield* decodeRows(
          yield* sql`SELECT chat, id, sent_ms, body FROM messages WHERE ${sql.and(where)} ORDER BY sent_ms DESC, n DESC LIMIT ${limit + 1}`
        );
      })
    );
    // Its history was never read, and cannot be now: no match would say there is none.
    if (first?.failed !== undefined && rows.length === 0) {
      return yield* Effect.fail(first.failed);
    }
    const page = rows.slice(0, limit);
    const messages: Message[] = yield* stored(bodies(page));
    const oldest = page.at(-1);
    yield* note({ found: messages.length, words: words !== "" });
    const found = {
      has_more: rows.length > limit,
      messages,
      unanswered: may.unanswered,
      ...leftOutOf(may.closed),
    };
    return rows.length > limit && oldest !== undefined
      ? { ...found, older: cursorAt(placeOfRow(oldest)) }
      : found;
  });
