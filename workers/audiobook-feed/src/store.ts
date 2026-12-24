// What the feeds hold: one key per book in iii's state, `book/<asin>`. Only this worker writes
// them, and one book is only ever changed by the one copy under way for it (src/copy.ts). The
// state worker failing is the engine's trouble, not a caller's, so it is a defect here.
import { Effect, Schema, Semaphore } from "effect";
import { KeyValueStore } from "effect/persistence";

import { Entry } from "./contracts.ts";

export const SCOPE = "audiobook-feed";
const PREFIX = "book/";
const Stored = Schema.fromJsonString(Entry);
const decode = Schema.decodeUnknownSync(Stored);
const encode = Schema.encodeSync(Stored);

/** Every book the feeds know of, by ASIN. */
export const entries = Effect.gen(function* readEntries() {
  const store = yield* KeyValueStore.KeyValueStore;
  const keys = (yield* store.keys).filter((key) => key.startsWith(PREFIX));
  const found = yield* Effect.forEach(keys, (key) => store.get(key), {
    concurrency: 8,
  });
  return found.flatMap((value) => (value === undefined ? [] : [decode(value)]));
}).pipe(Effect.orDie);

export const entry = (asin: string) =>
  Effect.gen(function* readEntry() {
    const store = yield* KeyValueStore.KeyValueStore;
    const value = yield* store.get(`${PREFIX}${asin}`);
    return value === undefined ? undefined : decode(value);
  }).pipe(Effect.orDie);

export const save = (value: Entry) =>
  Effect.gen(function* saveEntry() {
    const store = yield* KeyValueStore.KeyValueStore;
    yield* store.set(`${PREFIX}${value.asin}`, encode(value));
    return value;
  }).pipe(Effect.orDie);

/**
 * Changes a book's record in one step, from what it says by then: no write in between is lost.
 * Undefined for a book without a record, which stays without one.
 */
export const change = (asin: string, to: (since: Entry) => Entry) =>
  Effect.gen(function* changeEntry() {
    const store = yield* KeyValueStore.KeyValueStore;
    const value = yield* store.modify(`${PREFIX}${asin}`, (since) =>
      encode(to(decode(since)))
    );
    return value === undefined ? undefined : decode(value);
  }).pipe(Effect.orDie);

const TOKEN = "token/";

/** The kept hash of a feed's token, if it has one. */
export const keptToken = (feed: string) =>
  Effect.gen(function* readToken() {
    const store = yield* KeyValueStore.KeyValueStore;
    return yield* store.get(`${TOKEN}${feed}`);
  }).pipe(Effect.orDie);

/** Which token a feed has, by an id of its own: neither the token nor made from it. */
const TOKEN_ID = "token-id/";

/**
 * One change of a feed's token at a time. The engine gives a function one host and only this worker
 * writes these keys, so of two calls that find no token, the second finds the first one's.
 */
const oneAtATime = Semaphore.makeUnsafe(1);

/** The feeds that have a token now, each with its token's id; one from before ids has none. */
export const feedsWithToken = Effect.gen(function* readFeeds() {
  const store = yield* KeyValueStore.KeyValueStore;
  const feeds = (yield* store.keys).flatMap((key) =>
    key.startsWith(TOKEN) ? [key.slice(TOKEN.length)] : []
  );
  const ids = yield* Effect.forEach(
    feeds,
    (feed) => store.get(`${TOKEN_ID}${feed}`),
    { concurrency: 8 }
  );
  return new Map(feeds.map((feed, index) => [feed, ids[index]]));
}).pipe(Effect.orDie);

/**
 * Keep a feed's token hash and the token's id. Without `replace`, only where the feed has no token:
 * false then, and nothing was written.
 */
export const keepToken = (
  feed: string,
  { hash, id, replace }: { hash: string; id: string; replace: boolean }
) =>
  Effect.gen(function* writeToken() {
    const store = yield* KeyValueStore.KeyValueStore;
    if (!replace && (yield* store.get(`${TOKEN}${feed}`)) !== undefined) {
      return false;
    }
    // The id first: were the second write lost, the token before it would still open the feed.
    yield* store.set(`${TOKEN_ID}${feed}`, id);
    yield* store.set(`${TOKEN}${feed}`, hash);
    return true;
  }).pipe(oneAtATime.withPermits(1), Effect.orDie);

/** Forget a feed's token: the feed opens for nobody until a new one is minted. */
export const forgetToken = (feed: string) =>
  Effect.gen(function* removeToken() {
    const store = yield* KeyValueStore.KeyValueStore;
    const had = (yield* store.get(`${TOKEN}${feed}`)) !== undefined;
    yield* store.remove(`${TOKEN}${feed}`);
    yield* store.remove(`${TOKEN_ID}${feed}`);
    return had;
  }).pipe(oneAtATime.withPermits(1), Effect.orDie);
