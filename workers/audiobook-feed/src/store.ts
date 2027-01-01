// What the feeds hold: one key per book in iii's state, `book/<asin>`. Only this worker writes
// them, each in one step from what the record says by then (`change`), since calls overlap. The
// state worker failing is the engine's trouble, not a caller's, so it is a defect here.
import { Effect, Schema, Semaphore } from "effect";
import { KeyValueStore } from "effect/persistence";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateSwap } from "iii-effect/state";

import { Entry } from "./contracts.ts";

export const SCOPE = "audiobook-feed";
const PREFIX = "book/";
const Stored = Schema.fromJsonString(Entry);
const decode = Schema.decodeUnknownSync(Stored);
const encode = Schema.encodeSync(Stored);

/** The ASIN of every book the feeds know of, in order. None ever goes, so a place in it lasts. */
export const asins = Effect.gen(function* readAsins() {
  const store = yield* KeyValueStore.KeyValueStore;
  return (yield* store.keys)
    .flatMap((key) =>
      key.startsWith(PREFIX) ? [key.slice(PREFIX.length)] : []
    )
    .toSorted();
}).pipe(Effect.orDie);

/** These books' records, in the order asked. */
export const entriesOf = (wanted: readonly string[]) =>
  Effect.gen(function* readEntries() {
    const store = yield* KeyValueStore.KeyValueStore;
    const found = yield* Effect.forEach(
      wanted,
      (asin) => store.get(`${PREFIX}${asin}`),
      { concurrency: 8 }
    );
    return found.flatMap((value) =>
      value === undefined ? [] : [decode(value)]
    );
  }).pipe(Effect.orDie);

/** Every book the feeds know of, by ASIN. */
export const entries = asins.pipe(Effect.flatMap(entriesOf));

export const entry = (asin: string) =>
  Effect.gen(function* readEntry() {
    const store = yield* KeyValueStore.KeyValueStore;
    const value = yield* store.get(`${PREFIX}${asin}`);
    return value === undefined ? undefined : decode(value);
  }).pipe(Effect.orDie);

/** A record as it was, undefined for none, and as it is after `change`. */
export interface Changed {
  readonly before: Entry | undefined;
  readonly after: Entry;
}

/**
 * Changes a book's record in one step, from what it says by then, or makes its first one: no write
 * in between is lost. `to` answers `since` itself to leave a record as it is; it may run more than
 * once.
 */
export const change = (
  asin: string,
  to: (since: Entry | undefined) => Entry
): Effect.Effect<Changed, never, IIIWorker | KeyValueStore.KeyValueStore> =>
  Effect.gen(function* changeEntry() {
    const store = yield* KeyValueStore.KeyValueStore;
    const key = `${PREFIX}${asin}`;
    let before: Entry | undefined;
    const modified = yield* store.modify(key, (stored) => {
      before = decode(stored);
      return encode(to(before));
    });
    if (modified !== undefined) {
      return { after: decode(modified), before };
    }
    // The store changes only what is there. State itself writes a first record only while there is
    // none; no record ever goes, so a lost race leaves one to change.
    const first = to(undefined);
    const { swapped } = yield* call(stateSwap, {
      key,
      scope: SCOPE,
      value: encode(first),
    });
    return swapped
      ? { after: first, before: undefined }
      : yield* change(asin, to);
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

/** Of these feeds, those that have a token now, each with its token's id; one from before ids has none. */
export const withToken = (wanted: readonly string[]) =>
  Effect.gen(function* readFeeds() {
    const store = yield* KeyValueStore.KeyValueStore;
    const keys = new Set(yield* store.keys);
    const feeds = wanted.filter((feed) => keys.has(`${TOKEN}${feed}`));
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
