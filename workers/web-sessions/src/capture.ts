// What a tab can give back to a saved session, one page at a time.
import { Clock, Effect, Schedule } from "effect";
import { constUndefined } from "effect/Function";

import type { RenewalWindow } from "./app-check.ts";
import { holdsKey } from "./auth.ts";
import type { Cookie, Probe, Tab } from "./browser.ts";
import { SiteUnavailable } from "./contracts.ts";
import type { Site, TooFast } from "./contracts.ts";
import { cookiePages, noteCapture, saysHeld } from "./login-pages.ts";
import type { Visited } from "./login-pages.ts";
import { familyOf, speaksFor } from "./origin.ts";
import type { Pace } from "./pace.ts";
import { apiSignIn, hostsOf } from "./rules.ts";
import { cookieKey, visibleOn } from "./saved.ts";
import type { Saved } from "./store.ts";
import { asksToSignIn, lookedAgain, showsSignIn } from "./turned-away.ts";

/** Whether a cookie's path applies to a page's path, as a browser decides it. */
const pathCovers = (cookiePath: string, pagePath: string) =>
  pagePath === cookiePath ||
  pagePath.startsWith(cookiePath.endsWith("/") ? cookiePath : `${cookiePath}/`);

/**
 * The addresses of the site's GET token endpoints: where path-scoped session cookies are sent. One
 * that takes a one-use code has nothing for a visit without it, and a visitor's would hand the
 * customer's tab a visitor's session.
 */
const tokenPages = (site: Site): string[] =>
  (site.apis ?? []).flatMap((api) =>
    (api.auth ?? []).flatMap((auth) =>
      "token" in auth &&
      auth.token.method === "GET" &&
      auth.token.code_from === undefined &&
      auth.only !== "visitor" &&
      familyOf(site).includes(auth.token.origin ?? api.origin)
        ? [new URL(auth.token.path, auth.token.origin ?? api.origin).href]
        : []
    )
  );

export const readHere = (
  tab: Tab,
  saved: Saved,
  seen: Probe,
  cookiesOnly: boolean
) =>
  Effect.gen(function* snapshot() {
    const { origin, path } = seen;
    const visible = visibleOn(new URL(origin).hostname);
    const sent = (c: Cookie) => visible(c) && pathCovers(c.path ?? "/", path);
    // The list includes embedded frames. Keep only cookies sent to the page itself.
    const current = (yield* tab.cookies).filter(sent);
    const after = yield* tab.probe({});
    if (after.origin !== origin || after.path !== path) {
      return;
    }
    // Keep what this page cannot see, including cookies scoped to a deeper path.
    const merged = new Map<string, Cookie>();
    const kept = saved.cookies.filter((c) => !sent(c));
    for (const c of [...kept, ...current]) {
      merged.set(cookieKey(c), c);
    }
    const next = { ...saved, cookies: [...merged.values()] };
    const count = current.length;
    if (cookiesOnly) {
      return { count, next };
    }
    const local = yield* tab.storage("local", origin);
    const tabOnly = yield* tab.storage("session", origin);
    if (local === undefined || tabOnly === undefined) {
      return;
    }
    return {
      count,
      next: {
        ...next,
        session_storage: { ...saved.session_storage, [origin]: tabOnly },
        storage: { ...saved.storage, [origin]: local },
      },
    };
  });

interface Place {
  readonly cookiesOnly: boolean;
  /** Where the page says whether it holds a login. */
  readonly loginField?: string | undefined;
  /** A token endpoint, which may refuse the account. */
  readonly token?: boolean;
  readonly url: URL;
}

/** Only the origins of this sign-in, plus explicit cookie pages. Never visit an API by default. */
const placesFor = (site: Site, here: string): readonly Place[] => {
  const family = familyOf(site);
  const homes = family.filter((o) => o !== here).map((o) => `${o}/`);
  // Token endpoints last: the pages before them never see what one that refuses leaves behind.
  return [
    ...homes.map((url) => ({ url: new URL(url), cookiesOnly: false })),
    ...cookiePages(site),
    ...tokenPages(site).map((url) => ({
      url: new URL(url),
      cookiesOnly: false,
      token: true,
    })),
  ];
};

/**
 * The places in the order a tab opens them. A check stops at the first that turns the account away, as
 * another origin's home can that sends on to a form. The login's cookies are what the next renewal
 * needs, so a check reads them first, and once more after those homes, which may have changed them. It
 * leaves the home of such a login host out, which could change what was just read there.
 */
const inOrder = (
  places: readonly Place[],
  mode: "check" | "sign-in"
): readonly Place[] => {
  if (mode === "sign-in") {
    return places;
  }
  const logins = places.filter(({ cookiesOnly }) => cookiesOnly);
  const hosts = new Set(logins.map(({ url }) => url.origin));
  const tokens = places.filter(({ token }) => token === true);
  const homes = places.filter(
    (place) =>
      !logins.includes(place) &&
      !tokens.includes(place) &&
      !hosts.has(place.url.origin)
  );
  return [
    ...logins,
    ...homes,
    ...(homes.length === 0 ? [] : logins),
    ...tokens,
  ];
};

/** Whether the app's own page holds all of a sign-in: no other page is read for its cookies. */
export const isAllHere = (site: Site) =>
  placesFor(site, site.origins[0] ?? "").length === 0;

// A login can redirect again between reading the two stores. First wait for it to
// settle, then reopen home once per retry if it did not come back by itself.
const readApp = (
  tab: Tab,
  saved: Saved,
  site: Site,
  take: Effect.Effect<void, TooFast, Pace>,
  renewal: RenewalWindow
) =>
  Effect.gen(function* retrySnapshot() {
    const [origin] = site.origins;
    const api = apiSignIn(site);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) {
        yield* take;
        yield* renewal === undefined
          ? tab.go(`${origin}/`)
          : renewal.within(renewal.open(tab));
      }
      // A page may land on a shared origin (apex to www). Once a read starts,
      // a move to another origin must wait for the next visit.
      let landed = api === undefined ? undefined : origin;
      const read = Effect.gen(function* app() {
        const seen = yield* tab.probe({});
        if (!speaksFor(site, seen.origin)) {
          return;
        }
        landed ??= seen.origin;
        if (seen.origin !== landed) {
          return;
        }
        const page = yield* readHere(tab, saved, seen, false);
        if (page === undefined) {
          return;
        }
        if (
          renewal !== undefined &&
          !renewal.keys.every((key) => holdsKey(page.next, key))
        ) {
          return;
        }
        return { here: seen.origin, next: page.next };
      });
      const reading = read.pipe(
        Effect.catchTag("BrowserFailed", () => Effect.void),
        Effect.repeat({
          schedule: Schedule.spaced(250),
          times: 2,
          while: (current) => current === undefined,
        })
      );
      const snapshot = yield* renewal === undefined
        ? reading
        : renewal.within(reading);
      if (snapshot !== undefined) {
        return snapshot;
      }
    }
    return yield* new SiteUnavailable({
      reason: "the app moved before the sign-in could be saved",
      site: site.id,
    });
  });

const visitPage = (
  tab: Tab,
  site: Site,
  saved: Saved,
  { cookiesOnly, token = false, url }: Place,
  mode: "check" | "sign-in"
) =>
  Effect.gen(function* visit() {
    // Right after a sign-in there is no older session to protect, and a provider may show its form,
    // or a token endpoint refuse a bare visit, and hold the new sign-in all the same.
    const checks = mode === "check";
    const refused = checks ? ("refused" as const) : undefined;
    const opened = yield* tab.go(url.href).pipe(
      Effect.as(true),
      Effect.catchTag("BrowserFailed", () => Effect.succeed(false))
    );
    // A page that never opened can have set cookies on the way, as a redirect loop does.
    if (!opened) {
      return refused;
    }
    const seen = lookedAgain(tab.probe({}, token ? "document" : undefined));
    const landed = yield* seen.pipe(Effect.orElseSucceed(constUndefined));
    if (landed === undefined) {
      return refused;
    }
    const allowed = cookiesOnly
      ? landed.origin === url.origin
      : familyOf(site).includes(landed.origin);
    if (!allowed) {
      return refused;
    }
    // A token endpoint and a cookie page answer in place. Sent elsewhere, it may be to a form.
    const inPlace =
      landed.path === url.pathname && !(token && landed.status >= 400);
    if (checks && (cookiesOnly || token) && !inPlace) {
      return refused;
    }
    const page = yield* readHere(tab, saved, landed, cookiesOnly).pipe(
      Effect.orElseSucceed(constUndefined)
    );
    // Looked at after the read: a page can still move to its form. One that cannot be looked at
    // may have.
    const away =
      checks &&
      !cookiesOnly &&
      (yield* showsSignIn(tab, site).pipe(Effect.orElseSucceed(() => true)));
    return away ? refused : page;
  });

// A run may end anywhere on the site. Wait for that origin to settle without navigating.
const readInPlace = (tab: Tab, saved: Saved, first: Probe) => {
  let seen: Probe | undefined = first;
  return Effect.gen(function* snapshot() {
    const page = seen ?? (yield* tab.probe({}));
    seen = undefined;
    if (page.origin !== first.origin) {
      return;
    }
    return yield* readHere(tab, saved, page, false);
  }).pipe(
    Effect.catchTag("BrowserFailed", () => Effect.void),
    Effect.repeat({
      schedule: Schedule.spaced(250),
      times: 2,
      while: (current) => current === undefined,
    })
  );
};

// Separate store sign-ins share a saved session. Never seed this sign-in's cookie
// pages with a previous person's login, even if both visits fail.
const withoutOldLogins = (site: Site, saved: Saved) => {
  if (saved.cookies.length === 0) {
    return saved;
  }
  const hosts = cookiePages(site).map(({ url }) => visibleOn(url.hostname));
  return {
    ...saved,
    cookies: saved.cookies.filter(
      (cookie) => !hosts.some((visible) => visible(cookie))
    ),
  };
};

/** Every other place of this sign-in, one paced visit each, added onto `saved`. */
export const visitOthers = (
  tab: Tab,
  site: Site,
  saved: Saved,
  here: string,
  mode: "check" | "sign-in",
  take: Effect.Effect<void, TooFast, Pace>
): Effect.Effect<Visited, TooFast, Pace> =>
  Effect.gen(function* others() {
    // By address: a check opens a cookie page twice, and what the last visit gave counts.
    const unread = new Map<string, string>();
    const counts = new Map<string, { host: string; count: number }>();
    const logins: (boolean | undefined)[] = [];
    let next = saved;
    // Once a page turned the account away, the tab holds a visitor's cookies: it opens no other.
    let away = false;
    let hasRead = false;
    for (const place of inOrder(placesFor(site, here), mode)) {
      const { cookiesOnly, loginField, url } = place;
      const visit = visitPage(tab, site, next, place, mode);
      const retry = cookiesOnly && mode === "sign-in";
      // What a check has read is kept when a later page finds no turn.
      const keeps = mode === "check" && hasRead;
      const visited: Effect.Success<typeof visit> = away
        ? undefined
        : yield* take.pipe(
            Effect.andThen(visit),
            Effect.flatMap((first) =>
              first === undefined && retry
                ? take.pipe(Effect.andThen(visit))
                : Effect.succeed(first)
            ),
            Effect.catchTag("TooFast", (tooFast) =>
              keeps ? Effect.succeed("refused" as const) : Effect.fail(tooFast)
            )
          );
      away ||= visited === "refused";
      const snapshot = visited === "refused" ? undefined : visited;
      if (snapshot === undefined) {
        unread.set(url.href, url.origin);
      } else {
        ({ next } = snapshot);
        hasRead = true;
        unread.delete(url.href);
      }
      if (cookiesOnly && (snapshot !== undefined || !counts.has(url.href))) {
        counts.set(url.href, { count: snapshot?.count ?? 0, host: url.host });
      }
      // Asked only of a new sign-in, whose cookies are here already: no answer never fails it.
      if (loginField !== undefined && mode === "sign-in") {
        logins.push(
          snapshot === undefined
            ? undefined
            : yield* take.pipe(
                Effect.andThen(saysHeld(tab, url, loginField)),
                Effect.catchTag("TooFast", () =>
                  Effect.succeed<undefined>(undefined)
                )
              )
        );
      }
    }
    const known = logins.filter((login) => login !== undefined);
    const held = known.length === 0 ? undefined : known.every(Boolean);
    return {
      counts: [...counts.values()],
      held,
      next,
      unread: new Set(unread.values()),
    };
  });

/** The event of a check that read nothing: its own page, seen on `here` if at all, and every other. */
const noteUnread = (site: Site, saved: Saved, here?: string) => {
  const left = placesFor(site, here ?? "");
  return noteCapture(site, {
    before: saved,
    counts: left.flatMap(({ cookiesOnly, url }) =>
      cookiesOnly ? [{ count: 0, host: url.host }] : []
    ),
    next: saved,
    unread: new Set([
      ...(here === undefined ? [] : [here]),
      ...left.map(({ url }) => url.origin),
    ]),
  });
};

/** What a tab holds, and for a new sign-in whether the site's login pages say they hold it. */
export const captureLogin = (
  tab: Tab,
  saved: Saved,
  site: Site,
  mode: "run" | "check" | "sign-in" = "run",
  take: Effect.Effect<void, TooFast, Pace> = Effect.void,
  renewal?: RenewalWindow
) =>
  Effect.gen(function* read() {
    const now = new Date(yield* Clock.currentTimeMillis).toISOString();
    let next = saved;
    let here = site.origins[0] ?? "";
    const noted =
      mode === "check"
        ? Effect.suspend(() => noteUnread(site, saved))
        : Effect.void;
    if (mode === "sign-in" || renewal !== undefined) {
      const base = mode === "sign-in" ? withoutOldLogins(site, saved) : saved;
      ({ here, next } = yield* readApp(tab, base, site, take, renewal).pipe(
        Effect.tapError(() => noted)
      ));
    } else {
      const look = tab.probe({});
      const seen = yield* mode === "check"
        ? lookedAgain(look).pipe(Effect.tapError(() => noted))
        : look;
      here = seen.origin;
      if (site.origins.includes(here)) {
        const snapshot = yield* readInPlace(tab, saved, seen);
        // The check said yes to this page, which can have gone to its form since. A check with a
        // renewal window reads only an app that holds its keys.
        const away =
          mode === "check" &&
          (yield* asksToSignIn(tab, site).pipe(
            Effect.orElseSucceed(() => true)
          ));
        if (snapshot === undefined || away) {
          yield* mode === "check"
            ? noteUnread(site, saved, here)
            : noteCapture(site, {
                counts: [],
                next: saved,
                unread: new Set([here]),
              });
          return { saved };
        }
        ({ next } = snapshot);
      } else if (mode === "check") {
        // Not where it went: only the site's own origins are listed.
        yield* noteUnread(site, saved);
        return { saved };
      }
    }
    let held: boolean | undefined;
    if (mode !== "run") {
      const others = yield* visitOthers(tab, site, next, here, mode, take);
      ({ held, next } = others);
      yield* noteCapture(site, {
        ...others,
        before: mode === "check" ? saved : undefined,
      });
    }
    // A session already bound keeps its hosts, whatever the description says later.
    return {
      held,
      saved: {
        ...next,
        hosts: next.hosts ?? [...hostsOf(site)],
        saved_at: now,
      },
    };
  });

/** Save the current page. After sign-in and checks, also collect the other pages' cookies. */
export const capture = (...args: Parameters<typeof captureLogin>) =>
  captureLogin(...args).pipe(Effect.map(({ saved }) => saved));
