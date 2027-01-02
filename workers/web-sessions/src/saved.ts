// What a saved session is between runs: how a call's changes are merged onto the one stored by
// then, whether two differ, and the hosts it was signed in for, which it is never sent beyond.
import { Effect } from "effect";

import type { Cookie } from "./browser.ts";
import { NeedsPerson } from "./contracts.ts";
import type { Site } from "./contracts.ts";
import { hostsOf } from "./rules.ts";
import type { Saved } from "./store.ts";

export const bareDomain = (domain: string | undefined) =>
  (domain ?? "").replace(/^\./u, "");

/** Whether a browser would send a cookie to this host, whatever its path. */
export const visibleOn = (host: string) => (c: Cookie) => {
  const domain = bareDomain(c.domain);
  return domain === host || host.endsWith(`.${domain}`);
};

/** A cookie's identity in a browser's jar: name, domain and path. */
export const cookieKey = (c: Cookie) =>
  `${c.name}\u0000${bareDomain(c.domain)}\u0000${c.path ?? "/"}`;

/** One store's entries with what a call changed applied: set where it set, gone where it removed. */
const applyChanges = <V>(
  stored: ReadonlyMap<string, V>,
  before: ReadonlyMap<string, V>,
  after: ReadonlyMap<string, V>,
  same: (a: V, b: V) => boolean,
  sameValue: (a: V, b: V) => boolean = same
): Map<string, V> => {
  const out = new Map(stored);
  // A key is changed only where the store still holds what this call started from: a newer
  // value someone else stored meanwhile (a renewal) wins over this call's older view.
  const untouched = (key: string, equal: typeof same) => {
    const was = before.get(key);
    const now = stored.get(key);
    return was === undefined
      ? now === undefined
      : now !== undefined && equal(was, now);
  };
  for (const [key, value] of after) {
    const was = before.get(key);
    if (was !== undefined && same(was, value)) {
      continue;
    }
    // A new value outweighs another call's change to the old one's expiry or flags alone.
    const rotated = was !== undefined && !sameValue(was, value);
    if (untouched(key, rotated ? sameValue : same)) {
      out.set(key, value);
    }
  }
  for (const key of before.keys()) {
    if (!after.has(key) && untouched(key, sameValue)) {
      out.delete(key);
    }
  }
  return out;
};

const byOriginKey = (stores: Saved["storage"] | undefined) =>
  new Map(
    Object.entries(stores ?? {}).flatMap(([origin, entries]) =>
      Object.entries(entries).map(([key, value]): [string, string] => [
        `${origin}\u0000${key}`,
        value,
      ])
    )
  );

const toStores = (entries: ReadonlyMap<string, string>): Saved["storage"] => {
  const out: Record<string, Record<string, string>> = {};
  for (const [joined, value] of entries) {
    const [origin = "", key = ""] = joined.split("\u0000");
    out[origin] = { ...out[origin], [key]: value };
  }
  return out;
};

const cookiesOf = (s: Saved) =>
  new Map(s.cookies.map((c) => [cookieKey(c), c]));

/**
 * The session to save after a call: what is stored now, with only what this call changed (from
 * `before` to `after`) applied. A call that overlapped a renewal keeps the renewal's session and
 * adds its own rotated cookie, instead of writing its old snapshot over it.
 */
export const rebased = (stored: Saved, before: Saved, after: Saved): Saved => {
  const merged = mergedOnto(stored, before, after);
  const signedInOn = signedInOnAfter(stored, before, after);
  return signedInOn === undefined
    ? merged
    : { ...merged, signed_in_on: signedInOn };
};

/**
 * The origins a session is signed in on after a call: the stored ones, with any this call signed
 * in on (in `after`, not in `before`) added, so a sign-in that overlapped another call keeps its
 * origin. Only a sign-in adds one.
 */
const signedInOnAfter = (
  stored: Saved,
  before: Saved,
  after: Saved
): readonly string[] | undefined => {
  if (stored.signed_in_on === undefined) {
    return after.signed_in_on;
  }
  const had = new Set(before.signed_in_on);
  const added = (after.signed_in_on ?? []).filter((o) => !had.has(o));
  if (added.length === 0) {
    return stored.signed_in_on;
  }
  return [...new Set([...stored.signed_in_on, ...added])];
};

/** Whose account it is after a call: only a sign-in says it anew, or that the site did not say. */
const nameAfter = (stored: Saved, before: Saved, after: Saved) => {
  const name =
    after.signed_in_as === before.signed_in_as
      ? stored.signed_in_as
      : after.signed_in_as;
  return name === undefined ? {} : { signed_in_as: name };
};

/** `rebased` without the origins a session was signed in on. */
const mergedOnto = (stored: Saved, before: Saved, after: Saved): Saved => ({
  cookies: [
    ...applyChanges(
      cookiesOf(stored),
      cookiesOf(before),
      cookiesOf(after),
      (a, b) =>
        a.value === b.value &&
        a.expires === b.expires &&
        a.secure === b.secure &&
        a.http_only === b.http_only &&
        a.same_site === b.same_site,
      (a, b) => a.value === b.value
    ).values(),
  ],
  // The hosts the stored session was signed in for: a call never widens them.
  ...((stored.hosts ?? after.hosts) === undefined
    ? {}
    : { hosts: stored.hosts ?? after.hosts }),
  ...nameAfter(stored, before, after),
  // The newer of the two: a call never makes the store look older than it is.
  saved_at: after.saved_at > stored.saved_at ? after.saved_at : stored.saved_at,
  session_storage: toStores(
    applyChanges(
      byOriginKey(stored.session_storage),
      byOriginKey(before.session_storage),
      byOriginKey(after.session_storage),
      (a, b) => a === b
    )
  ),
  storage: toStores(
    applyChanges(
      byOriginKey(stored.storage),
      byOriginKey(before.storage),
      byOriginKey(after.storage),
      (a, b) => a === b
    )
  ),
});

/** What a sign-in left of a session, over whatever is there by now: what it set and what it removed. */
const asLeft = <V>(
  now: ReadonlyMap<string, V>,
  before: ReadonlyMap<string, V>,
  after: ReadonlyMap<string, V>,
  sameValue: (a: V, b: V) => boolean
) => {
  const out = new Map(now);
  for (const [key, value] of after) {
    const was = before.get(key);
    if (was === undefined || !sameValue(was, value)) {
      out.set(key, value);
    }
  }
  for (const key of before.keys()) {
    if (!after.has(key)) {
      out.delete(key);
    }
  }
  return out;
};

/**
 * The session to save after a sign-in. A call still running on the session before it may have
 * stored that one's renewed cookies meanwhile, newer in the store and older in truth: nothing of
 * them may stand beside the new session, which can be another person's. A sign-in that began
 * `empty` is the whole session. One that began from the stored session, on a site whose origins
 * sign in on their own, says only what it set and removed: the rest can be another origin's.
 */
export const signedInOver = (
  stored: Saved,
  before: Saved,
  after: Saved,
  began: "empty" | "stored"
): Saved => {
  const merged = rebased(stored, before, after);
  if (began === "empty") {
    return {
      ...merged,
      cookies: after.cookies,
      session_storage: after.session_storage ?? {},
      storage: after.storage,
    };
  }
  const texts = (of: (s: Saved) => Saved["storage"] | undefined) =>
    toStores(
      asLeft(
        byOriginKey(of(merged)),
        byOriginKey(of(before)),
        byOriginKey(of(after)),
        (a, b) => a === b
      )
    );
  return {
    ...merged,
    cookies: [
      ...asLeft(
        cookiesOf(merged),
        cookiesOf(before),
        cookiesOf(after),
        (a, b) => a.value === b.value
      ).values(),
    ],
    session_storage: texts((s) => s.session_storage),
    storage: texts((s) => s.storage),
  };
};

/** A session without the cookies a browser would send to any of these hosts. */
export const withoutCookiesFor = (
  saved: Saved,
  hosts: readonly string[]
): Saved => ({
  ...saved,
  cookies: saved.cookies.filter((cookie) => {
    const domain = bareDomain(cookie.domain);
    return !hosts.some((h) => h === domain || h.endsWith(`.${domain}`));
  }),
});

/** Two sessions as one: what `own` holds wins. */
export const addedOnto = (base: Saved, own: Saved): Saved => ({
  ...own,
  cookies: [...new Map([...cookiesOf(base), ...cookiesOf(own)]).values()],
  session_storage: { ...base.session_storage, ...own.session_storage },
  storage: { ...base.storage, ...own.storage },
});

/** Whether two saved sessions differ in what the site would see. */
export const differs = (a: Saved, b: Saved): boolean =>
  JSON.stringify({ c: a.cookies, s: a.storage, t: a.session_storage }) !==
  JSON.stringify({ c: b.cookies, s: b.storage, t: b.session_storage });

export const empty: Saved = { cookies: [], saved_at: "", storage: {} };

/** Whether a session holds anything a site would recognise. */
export const holdsAnything = (saved: Saved): boolean =>
  saved.cookies.length > 0 ||
  Object.values(saved.storage).some((s) => Object.keys(s).length > 0) ||
  Object.values(saved.session_storage ?? {}).some(
    (s) => Object.keys(s).length > 0
  );

/** The hosts the site names now that the session was not signed in for. */
export const strayHosts = (site: Site, saved: Saved): string[] =>
  holdsAnything(saved)
    ? hostsOf(site).filter((h) => !(saved.hosts ?? []).includes(h))
    : [];

/**
 * Fails, sending nothing, when the site's description names a host the session was not signed
 * in on: a description changed behind register's back (its record is in `state`, which any
 * worker can write) cannot send a session somewhere new. Signing in again binds the new hosts.
 */
export const boundTo = (site: Site, account: string, saved: Saved) => {
  const strays = strayHosts(site, saved);
  return strays.length === 0
    ? Effect.void
    : Effect.fail(
        new NeedsPerson({
          account,
          fix: `the site's description names ${strays.join(", ")}, where this session was never signed in, so nothing was sent; if that is right, the person signs in again on Connections and finishes in iii's Browser app`,
          site: site.id,
          why: "signed_out",
        })
      );
};
