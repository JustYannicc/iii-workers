// When a session's first credential runs out, on the wide event of whatever read or renewed it.
import { Effect, Option } from "effect";
import { EvlogLogger } from "iii-effect";

import { freshUntil } from "./auth.ts";
import type { Site } from "./contracts.ts";
import { cookiePages } from "./login-pages.ts";
import { apiSignIn } from "./rules.ts";
import { visibleOn } from "./saved.ts";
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

/** Whether a credential that runs out at `until` is to be renewed now, before its end. */
export const endsSoon = (
  site: Site,
  until: number | undefined,
  nowMs: number
) => {
  const minutes = apiSignIn(site)?.renew_before_end_minutes;
  return (
    minutes !== undefined &&
    until !== undefined &&
    until - nowMs <= minutes * 60_000
  );
};

/**
 * When a sign-in ends for good on a site that renews before the end: with the token held now, once
 * every login cookie runs out before that token's own renewal is due. Undefined while a login can
 * outlast it, or when a cookie does not say when it ends.
 */
export const lastEnd = (site: Site, saved: Saved) => {
  const minutes = apiSignIn(site)?.renew_before_end_minutes;
  const until = freshUntil(site, saved);
  if (minutes === undefined || until === undefined) {
    return;
  }
  const hosts = cookiePages(site)
    .filter(({ loginField }) => loginField !== undefined)
    .map(({ url }) => visibleOn(url.hostname));
  const logins = saved.cookies.filter((cookie) =>
    hosts.some((visible) => visible(cookie))
  );
  const renewal = until - minutes * 60_000;
  // A cookie of the browser's session says no end, as null, none at all or -1.
  const over = ({ expires }: Saved["cookies"][number]) =>
    (expires ?? 0) > 0 && (expires ?? 0) * 1000 <= renewal;
  return logins.length > 0 && logins.every(over)
    ? expiryOf(site, saved)
    : undefined;
};

/** Whether the app gave a new credential before the old one ran out. */
export const noteRenewedEarly = (renewed: boolean) =>
  Effect.gen(function* note() {
    const log = yield* Effect.serviceOption(EvlogLogger);
    if (Option.isSome(log)) {
      log.value.set({ web: { renewed_early: renewed } });
    }
  });

export const noteExpiry = (site: Site, saved: Saved) =>
  Effect.gen(function* note() {
    const until = expiryOf(site, saved);
    if (until !== undefined) {
      (yield* EvlogLogger).set({ web: { fresh_until: until } });
    }
  });
