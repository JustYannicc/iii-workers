// A feed read from elsewhere from now on, or as what it was not: private, or public.
import { Clock, Effect, Option, Redacted } from "effect";

import { after, dropAddress, ownName } from "./addresses.ts";
import { addressOf } from "./ask-host.ts";
import { hideEpisodes } from "./episode-store.ts";
import { updateFeed } from "./feed-store.ts";
import type { FeedRow } from "./feed-store.ts";
import type { Address } from "./fetch-feed.ts";
import { keysOf } from "./keys.ts";
import { digestOf, keyedDigest, markFor } from "./marks.ts";
import { keepWhileThere, placeOf } from "./place.ts";
import { together } from "./tables.ts";
import { hidden } from "./text.ts";

/** As if never read from where it is read now. */
export const afresh = Clock.currentTimeMillis.pipe(
  Effect.map((nowMs) => ({
    digest: null,
    etag: null,
    failures: 0,
    last_modified: null,
    next_ms: nowMs,
    problem: null,
    problem_ms: null,
  }))
);

/** Takes out of a feed kept as public what a private one's may not show. */
const hide = (row: FeedRow, addresses: readonly Address[]) =>
  Effect.gen(function* hiding() {
    const keys = keysOf(addresses);
    const shown = (text: string) => hidden(text, keys);
    yield* hideEpisodes(row.id, shown, yield* keyedDigest);
    yield* updateFeed(row.id, {
      author: row.author === null ? null : shown(row.author),
      description: shown(row.description),
      image: null,
      podcast_guid: null,
      title: shown(row.title),
      website: null,
    });
  });

/**
 * Reads a feed from another address from now on, which was read already, `through` those its host
 * sent it to. One that was private stays so: what is kept of it was kept as such.
 */
export const readFrom = (
  row: FeedRow,
  given: Address,
  isPrivate: boolean,
  {
    secret,
    through = [],
  }: {
    readonly secret?: string | undefined;
    readonly through?: readonly string[];
  } = {}
) =>
  Effect.gen(function* moving() {
    const own = row.private === 1 || isPrivate;
    // One whose address is gone moves all the same: that is how it gets another.
    const was = own ? yield* Effect.option(addressOf(row)) : Option.none();
    const address = Option.match(was, {
      onNone: () => given,
      onSome: (kept) => after(Redacted.value(kept), given),
    });
    const place = {
      ...placeOf(row.id, address, own, yield* markFor(own), secret),
      ...(yield* afresh),
    };
    if (own && secret === undefined) {
      yield* keepWhileThere(row.id, address);
    }
    yield* together(
      Effect.gen(function* writingPlace() {
        yield* updateFeed(row.id, place);
        if (own && row.private === 0) {
          yield* hide(row, [address, ...through.map((url) => ({ url }))]);
        }
      })
    );
    // Kept under a name of the person's from now on: this worker's copy of the one before goes.
    if (
      secret !== undefined &&
      secret !== row.secret &&
      row.secret === ownName(row.id)
    ) {
      yield* dropAddress(row.secret);
    }
    return { ...row, ...place };
  });

/** Makes a private feed a public one, read anew from its address, which is no secret any more. */
export const openUp = (row: FeedRow, address: Address) =>
  Effect.gen(function* opening() {
    const place = {
      ...placeOf(row.id, address, false, digestOf),
      ...(yield* afresh),
      podcast_guid: null,
    };
    yield* updateFeed(row.id, place);
    yield* dropAddress(ownName(row.id));
    return { ...row, ...place };
  });
