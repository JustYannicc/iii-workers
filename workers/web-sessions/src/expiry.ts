// When a session's first credential runs out, on the wide event of whatever read or renewed it.
import { Effect, Option } from "effect";
import { EvlogLogger } from "iii-effect";

import { freshUntil } from "./auth.ts";
import type { Site } from "./contracts.ts";
import { cookiePages } from "./login-pages.ts";
import { apiSignIn } from "./rules.ts";
import { cookieKey, visibleOn } from "./saved.ts";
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

/** The login cookies a site's login pages answer for, and when the token's next renewal is due. */
const renewalOf = (site: Site, saved: Saved) => {
  const minutes = apiSignIn(site)?.renew_before_end_minutes;
  const until = freshUntil(site, saved);
  if (minutes === undefined || until === undefined) {
    return;
  }
  const hosts = cookiePages(site)
    .filter(({ loginField }) => loginField !== undefined)
    .map(({ url }) => visibleOn(url.hostname));
  return {
    due: until - minutes * 60_000,
    logins: saved.cookies.filter((cookie) =>
      hosts.some((visible) => visible(cookie))
    ),
  };
};

/** A cookie's end in milliseconds; 0 for one of the browser's session, which says none. */
const endMs = ({ expires }: Saved["cookies"][number]) =>
  Math.max(0, (expires ?? 0) * 1000);

/**
 * When a sign-in ends for good on a site that renews before the end: with the token held now, once
 * every login cookie runs out before that token's own renewal is due. Undefined while a login can
 * outlast it, or when a cookie does not say when it ends.
 */
export const lastEnd = (site: Site, saved: Saved) => {
  const { due, logins = [] } = renewalOf(site, saved) ?? {};
  return due !== undefined &&
    logins.length > 0 &&
    logins.every((cookie) => endMs(cookie) > 0 && endMs(cookie) <= due)
    ? expiryOf(site, saved)
    : undefined;
};

/**
 * Whether an end told from the login cookies no longer holds: the site has since put one's end past
 * the token's next renewal. An end the login page itself told stays, whatever its cookies do.
 */
export const loginExtended = (site: Site, before: Saved, after: Saved) => {
  const { due, logins = [] } = renewalOf(site, after) ?? {};
  const had = new Map(before.cookies.map((c) => [cookieKey(c), c]));
  return (
    due !== undefined &&
    lastEnd(site, before) !== undefined &&
    logins.some((cookie) => {
      const old = had.get(cookieKey(cookie));
      return (
        old !== undefined &&
        endMs(cookie) > due &&
        endMs(old) > 0 &&
        endMs(cookie) > endMs(old)
      );
    })
  );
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
