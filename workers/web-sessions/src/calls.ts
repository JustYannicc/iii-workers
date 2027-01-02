// A call to one of the site's own endpoints as an account (or as a visitor): over HTTP with the
// session's cookies and the credentials its pages derive, or from inside a signed-in tab. JSON
// comes back parsed; a download comes back as base64.
import { Clock, Effect, Option } from "effect";
import type { Schema } from "effect";
import { constUndefined } from "effect/Function";
import type { IIIWorker } from "iii-effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  asUnavailable,
  callerOf,
  GUEST,
  endPassed,
  markConnected,
  markNeeds,
  routeOf,
  sessionOf,
  siteFor,
  turnOf,
} from "./account-of.ts";
import {
  asAccount,
  keepOnTheWay,
  saveChanges,
  savedOrLogged,
} from "./accounts.ts";
import { headersFor } from "./auth.ts";
import { takesTokens, withTokens } from "./body-tokens.ts";
import { BrowserFailed } from "./browser.ts";
import type { Answer, Browser } from "./browser.ts";
import { download, json, NeedsPerson, NotAllowed } from "./contracts.ts";
import type {
  RouteUnavailable,
  Site,
  SiteUnavailable,
  TooFast,
} from "./contracts.ts";
import { followOffSite, sendAs } from "./gate.ts";
import type { callAsSession, Kind } from "./http.ts";
import { forCall, namedOrigin, signedInThere } from "./origin.ts";
import { Pace } from "./pace.ts";
import { requestDigestOf } from "./preview.ts";
import { withRenewal } from "./renewal.ts";
import {
  endpointOf,
  endpointUrl,
  hostsOf,
  limited,
  onlyJson,
  pathMatches,
  signedOut,
} from "./rules.ts";
import { boundTo } from "./saved.ts";
import { capture, inspect, needsPerson } from "./session.ts";
import { settings } from "./settings.ts";
import { spend } from "./spent.ts";
import { Sessions } from "./store.ts";
import type { Saved, StoreFailed } from "./store.ts";
import {
  forgetTokens,
  refusedCall,
  sentOf,
  tokensFor,
  tokensFromPage,
} from "./tokens.ts";
import type { Undo } from "./tokens.ts";
import { turnsAway } from "./turned-away.ts";
import { withhold } from "./withhold.ts";

interface Request {
  readonly site: string;
  readonly account?: string;
  readonly guest?: boolean;
  readonly method: string;
  readonly path: string;
  readonly origin?: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: Schema.Json;
  readonly headers?: Readonly<Record<string, string>>;
  readonly approved?: string;
  readonly nonce?: string;
}

/** A write the person approved goes only as the request its approval was built for. */
const asApproved = (site: string, input: Request) => {
  if (input.approved === undefined) {
    return Effect.void;
  }
  const sent = requestDigestOf({
    account: input.account ?? "",
    body: input.body,
    method: input.method,
    nonce: input.nonce,
    origin: input.origin,
    path: input.path,
    query: input.query,
    site,
  });
  return input.method === "GET" ||
    input.nonce === undefined ||
    input.account === undefined ||
    input.guest === true ||
    sent !== input.approved
    ? Effect.fail(
        new NotAllowed({
          reason:
            "this is not the request its approval was built for (approvedJson): a write the person approved goes as exactly that request, for that account",
          site,
        })
      )
    : Effect.void;
};

/** Spends an approved write's nonce: NotAllowed when it was sent once already. */
const sentOnce = (site: string, account: string, input: Request) =>
  Effect.gen(function* once() {
    if (input.approved === undefined || input.nonce === undefined) {
      return;
    }
    const fresh = yield* yield* spend(site, account, input.nonce);
    if (!fresh) {
      return yield* new NotAllowed({
        reason:
          "this approved write was already sent once; nothing was sent again. Ask the person again for another",
        site,
      });
    }
  });

/**
 * The page a call is made from: the home page of its own origin. An API host has no page, so it is
 * called from the site's, as its pages do: the one that shows who is signed in where the
 * description names an exact one, since a bare home page can move on while the call is made.
 */
const callingPage = (site: Site, origin: string) => {
  if (site.origins.includes(origin)) {
    return `${origin}/`;
  }
  const shows = "css" in site.signed_in ? site.signed_in.path : "/";
  return `${site.origins[0]}${shows.includes("*") ? "/" : shows}`;
};

const callSite = (input: Request, kind: Kind) =>
  Effect.gen(function* handle() {
    const log = yield* EvlogLogger;
    const s = yield* settings.get;
    const registered = yield* siteFor(input.site, "site");
    // The origin it names: an API host picks its endpoint; one of the site's is the call's home.
    const origin = yield* namedOrigin(input.origin);
    const site = yield* forCall(registered, input, origin, pathMatches);
    // A caller sets only the headers the description lets it set on this endpoint (none by
    // default), compared in lower case; registration refuses a reserved one there.
    const declared = new Set(
      endpointOf(site, input.method, input.path, origin)?.headers
    );
    const refused = Object.keys(input.headers ?? {}).filter(
      (name) => !declared.has(name.toLowerCase())
    );
    if (refused.length > 0) {
      return yield* new NotAllowed({
        reason: `${refused.join(", ")}: not a header the site's description lets a caller set on ${input.method} ${input.path.split("?")[0]}`,
        site: site.id,
      });
    }
    const callerHeaders = Object.fromEntries(
      Object.entries(input.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
    );
    // A GET reads: one with a body is a write in disguise on some servers.
    if (input.method === "GET" && "body" in input && input.body !== undefined) {
      return yield* new NotAllowed({
        reason:
          "a GET carries no body; a call that changes something uses its own method",
        site: site.id,
      });
    }
    yield* asApproved(site.id, input);
    const rec = yield* callerOf(site, input.account, input.guest);
    const guest = rec.account === GUEST;
    log.set({
      web: {
        account: rec.account,
        kind,
        method: input.method,
        site: site.id,
        transport: site.transport ?? "http",
      },
    });
    yield* routeOf(site, rec.account, s);
    const query = new URLSearchParams(input.query ?? {}).toString();
    const path = query === "" ? input.path : `${input.path}?${query}`;
    const url = new URL(yield* endpointUrl(site, input.method, path, origin));
    yield* takesTokens(site, url, input.body);
    const turn = turnOf(site, s);
    const pace = yield* Pace;
    const sessions = yield* Sessions;
    const saved = yield* sessionOf(site, rec);
    // An account never signed in on this origin (a site whose origins sign in on their own).
    // An origin that only picked an API host's endpoint leaves the call on the first origin.
    const home = site === registered ? undefined : input.origin;
    yield* guest ? Effect.void : signedInThere(site, rec.account, saved, home);
    const turnTaken = pace.turn(
      site.id,
      rec.account,
      turn.gapMs,
      turn.mostWaitMs
    );
    const limit = s.most_download_megabytes * 1024 * 1024;

    // A bot wall is a captcha for the person; signed out means nothing for a visitor.
    const judge = (
      answer: Answer
    ): Effect.Effect<
      void,
      NeedsPerson | TooFast | NotAllowed | SiteUnavailable
    > => {
      // A page follows no redirect, and a file's redirect (a signed storage link) is no sign-out.
      if (kind === "bytes" && answer.opaque === true) {
        return Effect.fail(
          new NotAllowed({
            reason:
              "the download redirects, which a page call does not follow: use transport http for this site's files",
            site: site.id,
          })
        );
      }
      if (answer.challenged === true) {
        return Effect.fail(needsPerson(site, rec.account, "captcha"));
      }
      return !guest && signedOut(site, answer)
        ? Effect.fail(
            refusedCall(
              site,
              rec.account,
              { method: input.method, status: answer.status },
              url.origin
            )
          )
        : limited(site, answer, turn.gapMs).pipe(
            Effect.andThen(onlyJson(site, answer))
          );
    };

    // The tokens this call sent: credentials by definition, withheld without guessing.
    const used: string[] = [];
    // The sessions the call sent and was left with, saved or not: withheld as well.
    const held: Saved[] = [];
    // Once the site has answered, that is the answer, whether its session could be saved or not.
    // A page's download that redirects says nothing of the account: see `judge`.
    const turnedAway = (answer: Answer) =>
      !guest &&
      !(kind === "bytes" && answer.opaque === true) &&
      turnsAway(site, answer);
    const once = (
      current: Saved
    ): Effect.Effect<
      Answer,
      | NeedsPerson
      | NotAllowed
      | TooFast
      | SiteUnavailable
      | RouteUnavailable
      | BrowserFailed
      | StoreFailed,
      | Browser
      | Sessions
      | Pace
      | IIIWorker
      | Effect.Services<typeof settings.get>
    > =>
      Effect.gen(function* attempt() {
        yield* boundTo(site, rec.account, current);
        const nowMs = yield* Clock.currentTimeMillis;
        const clashes = (derived: Readonly<Record<string, string>>) => {
          const ours = new Set(
            Object.keys(derived).map((k) => k.toLowerCase())
          );
          return Object.keys(callerHeaders).filter((name) => ours.has(name));
        };
        const refuseClash = (names: readonly string[]) =>
          new NotAllowed({
            reason: `${names.join(", ")}: set by the site's description, not by the caller`,
            site: site.id,
          });
        const hosts = hostsOf(site);
        if (site.transport === "page") {
          // What the page and its tokens turned over before the call, for when the site refuses it.
          let sent: Saved | undefined;
          const undo: Undo = { failed: false };
          const early: Saved[] = [];
          const kept = {
            answers: true,
            early,
            before: () => sent,
            held,
            turnedAway,
            undo,
          };
          return yield* asAccount(site, rec, current, kept, (tab) =>
            Effect.gen(function* page() {
              yield* turnTaken;
              yield* tab.go(callingPage(site, url.origin));
              // Where the page landed: a signed-out tab ends on the sign-in page or provider.
              yield* inspect(tab, site, rec.account, guest);
              const now = capture(tab, current, site).pipe(
                Effect.orElseSucceed(constUndefined)
              );
              const keep = (left: Saved | undefined) => {
                if (left !== undefined) {
                  held.push(left);
                }
                return guest
                  ? Effect.void
                  : keepOnTheWay(tab, site, rec.account, current, left, early);
              };
              // What the page's own load turned over.
              yield* keep(guest ? undefined : yield* now);
              // The tokens the page would fetch, fetched from the page, with its cookies.
              const tokens = yield* tokensFromPage({
                account: rec.account,
                nowMs,
                saved: current,
                site,
                snapshot: now,
                tab,
                take: turnTaken,
                undo,
                url,
                visitor: guest,
              });
              used.push(...sentOf(tokens));
              const derived = {
                ...headersFor(site, current, url, nowMs),
                ...tokens.headers,
              };
              const clash = clashes(derived);
              if (clash.length > 0) {
                return yield* refuseClash(clash);
              }
              // What the tokens turned over, kept before the wait for the turn.
              yield* keep(guest ? undefined : yield* now);
              yield* turnTaken;
              // And what the page renewed during that wait.
              sent = guest ? undefined : yield* now;
              yield* keep(sent);
              // Another host's answer the page may not read (a refusal without CORS) looks like none,
              // and can have set a visitor's cookies: until one is read, what was before it stays, and a
              // cookie the page itself renews meanwhile is lost with it. On the site's own hosts what the
              // tab holds is kept whatever became of the answer, since it can be the person's renewed.
              const away = !guest && !site.origins.includes(url.origin);
              if (away) {
                undo.before = sent;
                undo.failed = true;
              }
              const answer = yield* tab.fetch(
                input.method,
                url.href,
                withTokens(input.body, tokens.fields),
                {
                  allowed: hosts,
                  headers: { ...callerHeaders, ...derived },
                  kind,
                  limit,
                }
              );
              if (answer.status === 0) {
                // It may have been a refusal of the token: the next call asks for a new one.
                if (away) {
                  forgetTokens(site.id, rec.account);
                }
                return yield* new BrowserFailed({
                  reason:
                    "the page could not make the call (another origin, or the network)",
                });
              }
              // Where a file's redirect goes is hidden, to a sign-in as well.
              undo.failed = away && kind === "bytes" && answer.opaque === true;
              return answer;
            })
          );
        }
        // Over HTTP: the token endpoints first, then the call, each a turn; cookies the site
        // sets on the way are kept.
        let latest = current;
        // The session as it was before the last answer: what is left when that one turns it away.
        let before = current;
        const undo = Effect.sync(() => {
          latest = before;
        });
        // What the store last took, and what it was given since that failed: the next save goes on
        // from whichever it holds.
        let kept = current;
        let tried: readonly Saved[] = [];
        held.push(current);
        const overHttp = (
          method: string,
          at: URL,
          body: unknown,
          options: Parameters<typeof callAsSession>[5]
        ) =>
          Effect.suspend(() => {
            before = latest;
            return turnTaken.pipe(
              Effect.andThen(
                sendAs(site, rec.account, latest, method, at, body, options)
              ),
              Effect.map((answer) => {
                latest = answer.saved;
                held.push(latest);
                return answer;
              })
            );
          });
        // What the token endpoints rotated (a refresh cookie) is saved at once, whatever happens to
        // the call after: the old one is already spent.
        const save = Effect.suspend(() => {
          const next = latest;
          return tried.length === 0 &&
            JSON.stringify(next.cookies) === JSON.stringify(kept.cookies)
            ? Effect.void
            : savedOrLogged(
                saveChanges(site, rec.account, kept, next, tried)
              ).pipe(
                Effect.tap((done) =>
                  Effect.sync(() => {
                    kept = done ? next : kept;
                    tried = done ? [] : [...tried, next];
                  })
                )
              );
        });
        const tokens = yield* tokensFor(
          site,
          rec.account,
          url,
          (method, at, body, want) =>
            overHttp(method, at, body, {
              headers: headersFor(site, latest, at, nowMs),
              want,
            }),
          nowMs,
          guest
        ).pipe(
          // Whatever the reason, the last answer gave no token: it may have been a visitor's.
          Effect.tapError(() => (guest ? Effect.void : undo)),
          Effect.ensuring(save)
        );
        used.push(...sentOf(tokens));
        const derived = {
          ...headersFor(site, latest, url, nowMs),
          ...tokens.headers,
        };
        const clash = clashes(derived);
        if (clash.length > 0) {
          return yield* refuseClash(clash);
        }
        const body = withTokens(input.body, tokens.fields);
        const answer = yield* overHttp(input.method, url, body, {
          headers: { ...callerHeaders, ...derived },
          kind,
          limit,
        });
        if (turnedAway(answer)) {
          yield* undo;
        }
        yield* save;
        return answer;
      }).pipe(
        Effect.tap((answer) =>
          judge(answer).pipe(
            // A call that is not a GET has been sent by now: signed out or not, it may have done
            // what it asked, so it is never renewed and sent again (acted: the call itself).
            Effect.mapError((failure) =>
              failure._tag === "NeedsPerson" && input.method !== "GET"
                ? new NeedsPerson({
                    account: failure.account,
                    acted: [1],
                    fix: failure.fix,
                    site: failure.site,
                    why: failure.why,
                  })
                : failure
            )
          )
        )
      );

    // An approved write is sent once: its nonce is spent now, after every check above.
    yield* sentOnce(site.id, rec.account, input);
    const answer = yield* withRenewal(
      site,
      rec,
      saved,
      turn,
      once,
      !guest
    ).pipe(Effect.catchTag("NeedsPerson", markNeeds(site, rec)));
    if (rec.state !== "connected") {
      yield* markConnected(rec);
    }
    log.set({ web: { status: answer.status } });
    // The session as it is stored now too, while the store answers: the call has its answer.
    const after = yield* sessions
      .read(site.id, rec.account)
      .pipe(Effect.orElseSucceed(() => Option.none<Saved>()));
    yield* endPassed(site, rec, after);
    return {
      account: rec.account,
      answer,
      seen: [saved, ...Option.toArray(after), ...held],
      used,
    };
  }).pipe(
    Effect.catchTags({
      BrowserFailed: (e) => Effect.fail(asUnavailable(input.site)(e)),
      StoreFailed: (e) => Effect.fail(asUnavailable(input.site)(e)),
    })
  );

const contentType = (answer: Answer) =>
  answer.contentType === undefined ? {} : { content_type: answer.contentType };

/** What goes on of a JSON answer's body: a redirect's does not. */
const handedOn = ({ body, status }: Answer) =>
  status >= 300 && status < 400 ? null : body;

export const jsonLive = implement(json, (input) =>
  callSite(input, "json").pipe(
    Effect.map(({ account, answer, seen, used }) => ({
      account,
      body: withhold(seen, handedOn(answer), used),
      status: answer.status,
      ...contentType(answer),
    }))
  )
);

const tooLarge = (site: string) =>
  new NotAllowed({
    reason: "the file is larger than most_download_megabytes",
    site,
  });

const TEXT_TYPES =
  /^(?:text\/|multipart\/form-data\b|application\/(?:[\w.+-]*[+-])?(?:json|xml|javascript|ecmascript|x-www-form-urlencoded)\b)/iu;

/** Types that say nothing about what the bytes are: the bytes themselves are looked at. */
const UNSAID = /^(?:application|binary)\/octet-stream\b/iu;

/**
 * What a download's answer is when it is text rather than a file (JSON, HTML, XML, script):
 * by its type, or by its first bytes when its type says nothing (none, or octet-stream).
 */
const textual = (
  type: string | undefined,
  base64: Schema.Json
): string | undefined => {
  if (type !== undefined && type !== "" && !UNSAID.test(type)) {
    return TEXT_TYPES.test(type) ? type.split(";")[0] : undefined;
  }
  const head =
    typeof base64 === "string"
      ? Buffer.from(base64.slice(0, 88), "base64").toString("utf-8").trimStart()
      : "";
  return /^[<{[]/u.test(head)
    ? `text served as ${type === undefined || type === "" ? "nothing" : (type.split(";")[0] ?? type)}`
    : undefined;
};

export const downloadLive = implement(download, (input) =>
  Effect.gen(function* handle() {
    const { account, answer } = yield* callSite(
      { ...input, method: "GET" },
      "bytes"
    );
    if (answer.tooLarge === true) {
      return yield* tooLarge(input.site);
    }
    const site = yield* siteFor(input.site, "site");
    // A file, never a page or an answer: those carry what withholding would blank.
    const text = textual(answer.contentType, answer.body);
    if (text !== undefined) {
      return yield* new NotAllowed({
        reason: `the answer is ${text}, not a file; call it with web-sessions::json`,
        site: input.site,
      });
    }
    const to =
      answer.location === undefined ? undefined : new URL(answer.location);
    // A file served from another host by redirect: followed once, carrying nothing of the site.
    if (
      answer.status >= 300 &&
      answer.status < 400 &&
      to !== undefined &&
      !hostsOf(site).includes(to.origin)
    ) {
      const s = yield* settings.get;
      const file = yield* followOffSite(
        site,
        account,
        to,
        s.most_download_megabytes * 1024 * 1024
      );
      if (file.bytes === undefined) {
        return yield* tooLarge(input.site);
      }
      const followed = textual(
        file.contentType,
        file.bytes.subarray(0, 64).toString("base64")
      );
      if (followed !== undefined) {
        return yield* new NotAllowed({
          reason: `the file it leads to is ${followed}, not a file`,
          site: input.site,
        });
      }
      return {
        account,
        base64: file.bytes.toString("base64"),
        status: file.status,
        ...(file.contentType === undefined
          ? {}
          : { content_type: file.contentType }),
      };
    }
    return {
      account,
      base64: typeof answer.body === "string" ? answer.body : "",
      status: answer.status,
      ...contentType(answer),
    };
  })
);
