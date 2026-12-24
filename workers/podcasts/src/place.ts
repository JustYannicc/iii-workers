// Where a feed lives: how that is written, when it moves, and keeping a private one's address.
import { Effect, Option, Redacted } from "effect";

import {
  after,
  dropAddress,
  holdsKey,
  keepAddress,
  ownName,
  sameDoor,
  siteOf,
} from "./addresses.ts";
import { askHost } from "./ask-host.ts";
import { feedById } from "./feed-store.ts";
import type { FeedRow } from "./feed-store.ts";
import type { Address } from "./fetch-feed.ts";
import { alikeOf, digestOf } from "./marks.ts";
import type { Mark } from "./marks.ts";
import type { ReadFeed } from "./read-feed.ts";

/** Where a feed is read from now on, as it is written. Its own address is a secret's to keep. */
export const placeOf = (
  id: string,
  { url }: Address,
  isPrivate: boolean,
  mark: Mark,
  secret = ownName(id)
) => ({
  address: isPrivate ? null : url,
  alike: alikeOf(mark, url),
  host: siteOf(url),
  private: isPrivate ? 1 : 0,
  secret: isPrivate ? secret : null,
});

/**
 * Keeps a feed's private address, and not for one removed meanwhile: a removal deletes the feed and
 * then its address, so whichever of the two comes last leaves nothing.
 */
export const keepWhileThere = (id: string, address: Address) =>
  Effect.gen(function* keepIt() {
    yield* keepAddress(id, Redacted.make(address));
    yield* feedById(id).pipe(
      Effect.tapErrorTag("NoSuchFeed", () => dropAddress(ownName(id)))
    );
  });

/** The address a feed is read from now on, when it may be. */
export const mayMove = (
  row: FeedRow,
  from: Address,
  to: string | undefined
) => {
  if (to === undefined) {
    return;
  }
  const [was, will] = [new URL(from.url), new URL(to)];
  const refused =
    (was.protocol === "https:" && will.protocol !== "https:") ||
    // A sign-in is for the host it was given for.
    (from.username !== undefined && !sameDoor(was, will)) ||
    // An address with a key in it is no public feed's.
    (row.private === 0 && holdsKey(will)) ||
    // An address the person keeps under a name of their own is theirs to change.
    (row.private === 1 && row.secret !== ownName(row.id));
  if (refused) {
    return;
  }
  const next = { ...from, url: to };
  return row.private === 1 ? after(from, next) : next;
};

/** Whether a public feed says it lives elsewhere now. */
export const announcesMove = (
  { alike, private: isPrivate }: Pick<FeedRow, "alike" | "private">,
  { movedTo }: ReadFeed
) =>
  isPrivate === 0 &&
  movedTo !== undefined &&
  alikeOf(digestOf, movedTo) !== alike;

/** What became of a move a feed announces: made, not to be made, or not known yet. */
export type Announced =
  | { readonly kind: "moved"; readonly to: string }
  | { readonly kind: "stays" }
  | { readonly kind: "unproven" };

/**
 * Whether a public feed moves to where it says it lives now: once that address was read and is the
 * same show, having an episode this feed has. What a feed merely claims never moves it, and an
 * address that leads back here, or says the show lives here, is no move.
 */
export const announcedMove = (row: FeedRow, feed: ReadFeed) =>
  Effect.gen(function* proving() {
    const { movedTo } = feed;
    if (movedTo === undefined || !announcesMove(row, feed)) {
      return { kind: "stays" } satisfies Announced;
    }
    // Also when it leads to a key: a feed's word alone makes no feed private.
    const there = yield* askHost(Redacted.make({ url: movedTo }), false).pipe(
      Effect.orElseSucceed(() => Option.none())
    );
    if (Option.isNone(there)) {
      return { kind: "unproven" } satisfies Announced;
    }
    const { at, feed: found } = there.value;
    const leadsBack = [at, found.movedTo].some(
      (address) =>
        address !== undefined && alikeOf(digestOf, address) === row.alike
    );
    if (leadsBack) {
      return { kind: "stays" } satisfies Announced;
    }
    const guids = new Set(feed.episodes.map(({ guid }) => guid));
    return found.episodes.some(({ guid }) => guids.has(guid))
      ? ({ kind: "moved", to: movedTo } satisfies Announced)
      : ({ kind: "unproven" } satisfies Announced);
  });
