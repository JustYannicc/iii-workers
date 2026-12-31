// Whether a search can be relied on to know everybody. Google answers it from a cache that each request
// refreshes for the next one, some seconds later:
// https://developers.google.com/people/v1/contacts#search_the_users_contacts
import { Context, Layer } from "effect";

/** How long Google may take to fill the cache after a request; its guide waits "several seconds". */
const FILLS_IN_MS = 5000;
/** How long after a request what it filled counts as current. */
const CURRENT_FOR_MS = 10 * 60 * 1000;

interface Asked {
  /** The request that began to fill the cache, and the last one since. */
  readonly filled: number;
  readonly last: number;
}

/** When each account and source was asked. */
export class SearchCache extends Context.Service<
  SearchCache,
  Map<string, Asked>
>()("google-contacts/SearchCache") {
  static readonly layer = Layer.sync(SearchCache)(() => new Map());
}

const isCurrent = (asked: Asked | undefined, now: number): asked is Asked =>
  asked !== undefined && now - asked.last <= CURRENT_FOR_MS;

/** Notes a request to `key` at `now`, and says whether the cache it was answered from was ready. */
export const askedAt = (
  cache: Map<string, Asked>,
  key: string,
  now: number
): boolean => {
  const before = cache.get(key);
  const current = isCurrent(before, now);
  cache.set(key, { filled: current ? before.filled : now, last: now });
  return current && now - before.filled >= FILLS_IN_MS;
};
