// A sign-in the person finished and the site's own check could not confirm. It waits beside the
// account's session, for seven days at most, and nothing but another check may open it: whether it
// may still be used, and when it may be checked again.
import { createHash } from "node:crypto";

import { Clock, Effect, Option } from "effect";

import type { Site, Why } from "./contracts.ts";
import { noteKept } from "./kept.ts";
import { reorder } from "./origin.ts";
import { canonical } from "./preview.ts";
import { apiSignIn, hostsOf } from "./rules.ts";
import { withSessionLock } from "./session-lock.ts";
import { Sessions } from "./store.ts";
import type { Unconfirmed } from "./store.ts";

const HOUR_MS = 3_600_000;
const KEPT_MS = 7 * 24 * HOUR_MS;
/** The least time between two checks a person asks for, and between two the hourly job makes. */
export const BY_HAND_MS = 60_000;
const BY_ITSELF_MS = 6 * HOUR_MS;

/** The site as the person signed in to it: the origin they signed in for first. */
export const siteAsKept = (site: Site, kept: Unconfirmed) =>
  reorder(site, kept.origin);

/** What of a description decides the check's answer, as one digest. A name or a pace does not. */
export const checkedBy = (site: Site): string =>
  createHash("sha256")
    .update(
      canonical({
        api: apiSignIn(site) !== undefined,
        home: site.origins[0],
        hosts: hostsOf(site).toSorted(),
        keys: (site.apis ?? []).flatMap((api) =>
          (api.auth ?? [])
            .filter((auth) => "storage" in auth)
            .map((auth) => ({ at: api.origin, auth }))
        ),
        sign_in: {
          code: site.sign_in?.code?.css,
          next: site.sign_in?.next,
          password: site.sign_in?.password,
          username: site.sign_in?.username,
        },
        sign_in_at: site.sign_in_at,
        signed_in: site.signed_in,
        trouble: site.trouble,
      })
    )
    .digest("hex");

export const hasExpired = (kept: Pick<Unconfirmed, "kept_at">, nowMs: number) =>
  // An unreadable time counts as expired.
  !(nowMs - Date.parse(kept.kept_at) < KEPT_MS);

/** Whether the description still names only hosts the person signed in for. */
export const stillFits = (site: Site, kept: Unconfirmed) => {
  const hosts = new Set(kept.session.hosts);
  return (
    site.origins.includes(kept.origin) &&
    hostsOf(site).every((h) => hosts.has(h))
  );
};

/** The account's unconfirmed sign-in while it may still be checked. */
export const usableSignIn = (site: Site, account: string) =>
  Effect.gen(function* usable() {
    const sessions = yield* Sessions;
    const nowMs = yield* Clock.currentTimeMillis;
    return (yield* sessions.readUnconfirmed(site.id, account)).pipe(
      Option.filter((kept) => !hasExpired(kept, nowMs) && stillFits(site, kept))
    );
  });

/** Reasons that say the account's own session is over, the vault's try included. */
const LAPSED: ReadonlySet<Why> = new Set<Why>([
  "never_signed_in",
  "sign_in_failed",
  "signed_out",
]);

/** Whether an account about to be marked with `why` has a kept sign-in to say instead. */
export const saysKept = (site: Site, account: string, why: Why) =>
  LAPSED.has(why)
    ? usableSignIn(site, account).pipe(Effect.map(Option.isSome))
    : Effect.succeed(false);

/** How long until `least` has passed since its last check; nothing or less when it has. */
export const waitLeft = (kept: Unconfirmed, nowMs: number, least: number) => {
  const since = nowMs - Date.parse(kept.checked_at);
  return Number.isNaN(since) ? 0 : least - since;
};

/** Whether the hourly job checks it: once for each change of what the check depends on. */
export const dueByItself = (site: Site, kept: Unconfirmed, nowMs: number) =>
  kept.checked_by !== checkedBy(siteAsKept(site, kept)) &&
  waitLeft(kept, nowMs, BY_ITSELF_MS) <= 0;

/** Drops this very sign-in; a newer one that took its place stays. */
export const dropSignIn = (site: string, account: string, id: string) =>
  Effect.gen(function* drop() {
    const sessions = yield* Sessions;
    const kept = yield* sessions.readUnconfirmed(site, account);
    if (Option.exists(kept, (current) => current.id === id)) {
      yield* sessions.dropUnconfirmed(site, account);
      yield* noteKept({ account, site }, Option.none());
    }
  }).pipe(withSessionLock(site, account));
