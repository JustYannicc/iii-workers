// What the feeds hold: one key per book in iii's state, `book/<asin>`. Only this worker writes
// them, and one book is only ever changed by the one copy under way for it (src/copy.ts). The
// state worker failing is the engine's trouble, not a caller's, so it is a defect here.
import { Effect, Schema } from "effect";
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

const TOKEN = "token/";

/** The kept hash of a feed's token, if it has one. */
export const keptToken = (feed: string) =>
  Effect.gen(function* readToken() {
    const store = yield* KeyValueStore.KeyValueStore;
    return yield* store.get(`${TOKEN}${feed}`);
  }).pipe(Effect.orDie);

/** The feeds that have a token now, by name; never a token or its hash. */
export const feedsWithToken = Effect.gen(function* readFeeds() {
  const store = yield* KeyValueStore.KeyValueStore;
  return new Set(
    (yield* store.keys).flatMap((key) =>
      key.startsWith(TOKEN) ? [key.slice(TOKEN.length)] : []
    )
  );
}).pipe(Effect.orDie);

/** Keep a feed's token hash, replacing the one before. */
export const keepToken = (feed: string, hash: string) =>
  Effect.gen(function* writeToken() {
    const store = yield* KeyValueStore.KeyValueStore;
    yield* store.set(`${TOKEN}${feed}`, hash);
  }).pipe(Effect.orDie);

/** Forget a feed's token: the feed opens for nobody until a new one is minted. */
export const forgetToken = (feed: string) =>
  Effect.gen(function* removeToken() {
    const store = yield* KeyValueStore.KeyValueStore;
    const had = (yield* store.get(`${TOKEN}${feed}`)) !== undefined;
    yield* store.remove(`${TOKEN}${feed}`);
    return had;
  }).pipe(Effect.orDie);
