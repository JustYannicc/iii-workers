// Google answers a contacts search from a cache that each request refreshes for the next one, and
// asks clients to send one search with an empty query first ("warm-up"):
// https://developers.google.com/people/v1/contacts#search_the_users_contacts
// This remembers, for as long as the worker runs, which account and source had theirs.
import { Context, Layer } from "effect";

export class WarmedUp extends Context.Service<WarmedUp, Set<string>>()(
  "contacts/WarmedUp"
) {
  /** An empty memory: every account and source warms up once more. */
  static readonly layer = Layer.sync(WarmedUp)(() => new Set<string>());
}

/** How one account and source is remembered; no account is the default account. */
export const warmUpKey = (account: string | undefined, source: string) =>
  JSON.stringify([account ?? null, source]);
