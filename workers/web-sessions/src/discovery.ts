// Finding out what a site's own pages call: the person uses the site in a private tab, signed
// in as the account, and what the pages requested is kept as method, host and path pattern,
// for whoever writes the site's description. No body, header or query is ever kept.
import { Clock, Deferred, Effect, Option, Schema } from "effect";
import { asUnit, call, EvlogLogger, implement } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

import {
  asUnavailable,
  callerOf,
  GUEST,
  routeOf,
  sessionOf,
  siteFor,
  turnOf,
} from "./account-of.ts";
import { saveChanges, savedOrLogged } from "./accounts.ts";
import type { Requested } from "./browser.ts";
import { discover, discoveries, Seen, SiteUnavailable } from "./contracts.ts";
import type { RouteUnavailable, Site } from "./contracts.ts";
import { openTab } from "./gate.ts";
import { Pace } from "./pace.ts";
import { listAccounts } from "./records.ts";
import { boundTo } from "./saved.ts";
import { capture, restore } from "./session.ts";
import { settings } from "./settings.ts";
import type { Saved } from "./store.ts";
import { maySave, noteNotSaved } from "./turned-away.ts";

const SCOPE = "web-sessions.discoveries";

const Kept = Schema.Struct({
  at: Schema.String,
  dropped: Schema.Int,
  seen: Schema.Array(Seen),
});

const STATIC =
  /\.(?:js|mjs|css|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|map|mp4|webm)$/u;

/**
 * Whether a path segment names a kind of thing (kept) rather than one thing (made `*`). Only
 * plain lowercase words, with hyphens, and version tags like `v2` are kept: ids, tokens, emails
 * and handles with capitals, digits, dots or underscores are not. A handle that is itself a plain
 * word (`janedoe`) looks like one and is kept; discoveries are seen only by whoever may approve
 * `discoveries::get`.
 */
const isWord = (segment: string): boolean =>
  segment === "" ||
  // Lowercase letters and hyphens, then at most two digits: `orders`, `oauth2`, `v2`, `s3`.
  /^[a-z](?:[a-z-]{0,30}[a-z])?\d{0,2}$/u.test(segment);

const isId = (segment: string): boolean => !isWord(segment);

/** The path with ids, numbers and tokens as `*`, ready for a site's `endpoints`. */
export const pattern = (path: string): string =>
  path
    .split("/")
    .map((segment) => (isId(segment) ? "*" : segment))
    .join("/");

/**
 * The calls a page makes for data: anything not a GET, and GETs answered with JSON. Pages,
 * scripts, styles and images are left out.
 */
export const summarise = (
  entries: readonly Requested[]
): (typeof Seen.Type)[] => {
  const seen = new Map<
    string,
    {
      count: number;
      statuses: Set<number>;
      method: string;
      origin: string;
      path: string;
    }
  >();
  for (const entry of entries) {
    let url: URL;
    try {
      url = new URL(entry.url);
    } catch {
      continue;
    }
    const json = (entry.mimeType ?? "").includes("json");
    if (
      !url.protocol.startsWith("http") ||
      STATIC.test(url.pathname) ||
      (entry.method === "GET" && !json)
    ) {
      continue;
    }
    const path = pattern(url.pathname);
    const key = `${entry.method} ${url.origin}${path}`;
    const row = seen.get(key) ?? {
      count: 0,
      method: entry.method,
      origin: url.origin,
      path,
      statuses: new Set<number>(),
    };
    row.count += 1;
    if (entry.status !== undefined) {
      row.statuses.add(entry.status);
    }
    seen.set(key, row);
  }
  return [...seen.values()]
    .map((row) => ({
      ...row,
      statuses: [...row.statuses].toSorted((a, b) => a - b),
    }))
    .toSorted((a, b) =>
      `${a.origin}${a.path}`.localeCompare(`${b.origin}${b.path}`)
    );
};

/** The person browses; when they press continue, what the pages called is kept. */
const browse = (
  site: Site,
  account: string,
  saved: Saved,
  opened: Deferred.Deferred<string, RouteUnavailable | "closed">
) =>
  Effect.scoped(
    Effect.gen(function* person() {
      const s = yield* settings.get;
      const turn = turnOf(site, s);
      const pace = yield* Pace;
      const minutes = s.sign_in_minutes * 60_000;
      const tab = yield* openTab(site, account, {
        ttlMs: minutes + 120_000,
        visible: true,
      });
      yield* Deferred.succeed(opened, tab.id);
      const take = pace.turn(site.id, account, turn.gapMs, turn.mostWaitMs);
      yield* boundTo(site, account, saved);
      yield* restore(tab, saved, take, site);
      yield* take;
      yield* tab.go(`${site.origins[0] ?? ""}/`);
      yield* tab.handoff(
        `Use ${site.name} the way the agent should be able to: open the pages and lists it needs. Do not buy or send anything. Press Continue when you are done.`,
        minutes
      );
      const { dropped, entries } = yield* tab.requests;
      // What the pages called is kept even when the session is not.
      const after = yield* capture(tab, saved, site).pipe(
        Effect.tapError(() =>
          account === GUEST
            ? Effect.void
            : noteNotSaved({ why: "not_looked_at" })
        )
      );
      if (account === GUEST || (yield* maySave(tab, site))) {
        yield* savedOrLogged(saveChanges(site, account, saved, after));
      }
      const at = new Date(yield* Clock.currentTimeMillis).toISOString();
      yield* call(stateSet, {
        key: `${site.id}/${account}`,
        scope: SCOPE,
        value: { at, dropped, seen: summarise(entries) },
      });
    })
  ).pipe(
    // Refused by the gate before the tab opened: the caller hears why.
    Effect.catchTag("RouteUnavailable", (refused) =>
      Deferred.fail(opened, refused)
    ),
    Effect.catch(() => Effect.void),
    Effect.ensuring(Deferred.fail(opened, "closed").pipe(Effect.ignore))
  );

export const discoverLive = implement(
  discover,
  ({ account, guest, site: id }) =>
    Effect.gen(function* handle() {
      const log = yield* EvlogLogger;
      log.set({ web: { site: id } });
      const site = yield* siteFor(id, "account");
      const rec = yield* callerOf(site, account, guest);
      const s = yield* settings.get;
      yield* routeOf(site, rec.account, s);
      // Read before anything is forked: an account with no session is NeedsPerson to the caller.
      const saved = yield* sessionOf(site, rec).pipe(
        Effect.catchTag("StoreFailed", (e) => Effect.fail(asUnavailable(id)(e)))
      );
      const opened = yield* Deferred.make<
        string,
        RouteUnavailable | "closed"
      >();
      // Its own wide event: this call's is emitted when it answers, while the person browses on.
      yield* Effect.forkDetach(
        browse(site, rec.account, saved, opened).pipe(
          asUnit(`${discover.id}#person`, { web: { site: id } })
        )
      );
      const tab = yield* Deferred.await(opened).pipe(
        Effect.mapError((why) =>
          why === "closed"
            ? new SiteUnavailable({ reason: "the tab did not open", site: id })
            : why
        )
      );
      return {
        how: `Open iii's Browser app: a private tab on ${site.name} waits for the person to use it and press Continue on its banner; then read web-sessions::discoveries::get.`,
        tab,
      };
    })
);

export const discoveriesLive = implement(
  discoveries,
  ({ account, guest, site }) =>
    Effect.gen(function* handle() {
      yield* siteFor(site, "account");
      let who = guest === true ? GUEST : account;
      if (who === undefined) {
        const accounts = yield* Effect.result(listAccounts(site));
        if (accounts._tag === "Failure") {
          return {
            dropped: 0,
            problems: ["accounts_unavailable"] as const,
            seen: [],
          };
        }
        const [only, ...others] = accounts.success;
        if (only === undefined || others.length > 0) {
          return {
            dropped: 0,
            problems: ["account_required"] as const,
            seen: [],
          };
        }
        who = only.account;
      }
      const value = yield* call(stateGet, {
        key: `${site}/${who}`,
        scope: SCOPE,
      }).pipe(Effect.orDie);
      if (value === null) {
        return { dropped: 0, problems: [], seen: [] };
      }
      const kept = Schema.decodeUnknownOption(Kept)(value);
      return Option.isNone(kept)
        ? { dropped: 0, problems: ["discovery_unreadable"] as const, seen: [] }
        : { ...kept.value, problems: [] };
    })
);
