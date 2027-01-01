// The pieces every request to the server shares: the account, a page, and where the next starts.
import { Effect } from "effect";

import type { Page } from "./plex.ts";
import type { server } from "./server.ts";

export const who = (account: string | undefined) =>
  account === undefined ? {} : { account };
export const paging = (start: number, size: number) => ({
  "X-Plex-Container-Size": size,
  "X-Plex-Container-Start": start,
});
export const metadataOf = ({ MediaContainer }: typeof Page.Type) =>
  MediaContainer.Metadata ?? [];
export const nextOf = (
  start: number,
  got: number,
  size: number,
  total?: number
) =>
  got < size || (total !== undefined && start + got >= total)
    ? null
    : String(start + got);

/** A collection, show or season can have more children even after a short page. */
export const childrenPage = (cursor: string | undefined) => {
  const start = Number(cursor ?? 0);
  const size = 50;
  return {
    query: paging(start, size),
    next: (page: typeof Page.Type) => {
      const got = metadataOf(page).length;
      const { totalSize } = page.MediaContainer;
      if (totalSize === undefined) {
        return nextOf(start, got, size);
      }
      return got > 0 && start + got < totalSize ? String(start + got) : null;
    },
  };
};

/**
 * The name of the account a call reads through: the one named, or, for a call that named none,
 * the default of the service it read through (the server's, or plex.tv's for the watchlist).
 */
export const accountUsed = (
  account: string | undefined,
  through: { readonly find: typeof server.find }
) =>
  account === undefined
    ? Effect.map(through.find(), (found) => found.account)
    : Effect.succeed(account);
