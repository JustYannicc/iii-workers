// When a session's first credential runs out, on the wide event of whatever read or renewed it.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { freshUntil } from "./auth.ts";
import type { Site } from "./contracts.ts";
import type { Saved } from "./store.ts";

// Only a representable time goes on the event. No other part of a credential leaves the session.
export const expiryOf = (site: Site, saved: Saved) => {
  const ms = freshUntil(site, saved);
  return ms !== undefined && Math.abs(ms) < 8.64e15
    ? new Date(ms).toISOString()
    : undefined;
};

/** The end a sign-in still has: none once the session holds a credential that says a later one. */
export const endStill = (
  site: Site,
  saved: Saved,
  endsAt: string | undefined
) => {
  const until = expiryOf(site, saved);
  return endsAt !== undefined &&
    until !== undefined &&
    Date.parse(until) > Date.parse(endsAt)
    ? undefined
    : endsAt;
};

export const noteExpiry = (site: Site, saved: Saved) =>
  Effect.gen(function* note() {
    const until = expiryOf(site, saved);
    if (until !== undefined) {
      (yield* EvlogLogger).set({ web: { fresh_until: until } });
    }
  });
