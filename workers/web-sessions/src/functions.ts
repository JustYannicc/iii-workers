// The functions service workers call to run steps on a site's pages and to register a site.
// Calls to a site's own endpoints are in calls.ts.
import { Effect, Option, Schema } from "effect";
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
import { asAccount } from "./accounts.ts";
import { LoopbackAllowed, routeFor } from "./addresses.ts";
import { checkApproval } from "./approval-check.ts";
import {
  acts,
  CONTRACT,
  CONTRACTS,
  MaybeDone,
  NotAllowed,
  register,
  RequestHeader,
  run,
  SiteUnavailable,
} from "./contracts.ts";
import { atOrigin, firstOrigin, namedOrigin, signedInThere } from "./origin.ts";
import { registerAs } from "./owners.ts";
import { withRenewal } from "./renewal.ts";
import {
  hostsKey,
  hostsOf,
  pathMatches,
  PLAIN,
  plainPath,
  checkFragmentPatterns,
  checkFragments,
} from "./rules.ts";
import { stepsRefusal } from "./run-rules.ts";
import { needsPerson } from "./session.ts";
import { settings } from "./settings.ts";
import { isOrigin, leastContract } from "./site-shape.ts";
import type { Auth } from "./site-shape.ts";
import { spendingOf } from "./spent.ts";
import { commitsAt } from "./step-shape.ts";
import { runSteps } from "./steps.ts";
import { Sessions } from "./store.ts";
import type { Saved } from "./store.ts";
import type { Undo } from "./tokens.ts";
import { withhold } from "./withhold.ts";

export const runLive = implement(run, (input) =>
  Effect.gen(function* handle() {
    const log = yield* EvlogLogger;
    log.set({
      web: {
        intent: input.intent === "read" ? "read" : "write",
        site: input.site,
        steps: input.steps.length,
      },
    });
    // What a run does is read from its steps, and their shape is checked before anything is sent.
    const refused = stepsRefusal(input.steps, input.intent);
    if (refused !== undefined) {
      return yield* new NotAllowed({ reason: refused, site: input.site });
    }
    const first = input.steps.findIndex(acts);
    const s = yield* settings.get;
    if (input.steps.length > s.max_steps) {
      return yield* new NotAllowed({
        reason: `${input.steps.length} steps is more than max_steps (${s.max_steps})`,
        site: input.site,
      });
    }
    const registered = yield* siteFor(input.site, "site");
    // The site as this run sees it: the origin it names first, so its pages go there.
    const site = yield* atOrigin(registered, input.origin);
    yield* checkFragments(site, input.steps);
    yield* checkApproval(site.id, input.intent, input.steps, input.account);
    const rec = yield* callerOf(site, input.account, input.guest);
    log.set({ web: { account: rec.account } });
    if (input.intent !== "read" && input.intent.approval !== undefined) {
      if (input.intent.approval.account !== rec.account) {
        return yield* new NotAllowed({
          reason:
            "the approval is for another account than this run's; nothing was sent",
          site: site.id,
        });
      }
      // A write approved for one origin never goes to another.
      const approvedAt =
        (yield* namedOrigin(input.intent.approval.origin)) ?? firstOrigin(site);
      if (approvedAt !== site.origins[0]) {
        return yield* new NotAllowed({
          reason: `the approval is for ${input.intent.approval.origin ?? "the site's first origin"}, not this run's origin; nothing was sent`,
          site: site.id,
        });
      }
    }
    yield* routeOf(site, rec.account, s);
    const turn = turnOf(site, s);
    const saved = yield* sessionOf(site, rec);
    if (rec.account !== GUEST) {
      yield* signedInThere(site, rec.account, saved, input.origin);
    }
    // The tokens the run's json steps sent: withheld from what it returns, as they are.
    const used: string[] = [];
    // The sessions the run began and ended with, saved or not: withheld as well.
    const held: Saved[] = [];
    // A read's answer stands when its session cannot be saved; after a write that is MaybeDone.
    const answers = input.intent === "read";
    // Whether every step of a write ran: what fails after that (saving the session the tab ended
    // with, marking the account) is MaybeDone, never a failure that reads as nothing done.
    const ran = { all: false };
    const [commit = first] = commitsAt(input.steps);
    const spendOnce = Option.getOrUndefined(
      yield* spendingOf(site.id, rec.account, input.intent)
    );
    return yield* Effect.gen(function* afterSteps() {
      const { results, stopped } = yield* withRenewal(
        site,
        rec,
        saved,
        turn,
        (current) => {
          const undo: Undo = { failed: false };
          return asAccount(site, rec, current, { answers, held, undo }, (tab) =>
            runSteps(
              tab,
              site,
              rec.account,
              input.steps,
              turn,
              current,
              used,
              input.intent,
              spendOnce,
              undo
            ).pipe(
              Effect.tap((done) =>
                Effect.sync(() => {
                  ran.all = first !== -1 && !done.stopped;
                })
              )
            )
          );
        }
      ).pipe(
        Effect.catchTag("NeedsPerson", markNeeds(site, rec)),
        Effect.tapErrorTag("MaybeDone", (maybe) =>
          maybe.needs === undefined
            ? Effect.void
            : markNeeds(
                site,
                rec
              )(needsPerson(site, rec.account, maybe.needs)).pipe(Effect.ignore)
        )
      );
      if (rec.state !== "connected") {
        yield* markConnected(rec);
      }
      const sessions = yield* Sessions;
      const stored = sessions.read(site.id, rec.account);
      const after = Option.toArray(
        yield* answers
          ? stored.pipe(Effect.orElseSucceed(() => Option.none<Saved>()))
          : stored
      );
      yield* endPassed(site, rec, Option.fromUndefinedOr(after[0]));
      log.set({ web: { results: Object.keys(results).length, stopped } });
      const answer = {
        account: rec.account,
        ...(stopped ? { stopped: "preview" as const } : {}),
        results: Object.fromEntries(
          Object.entries(results).map(([as, value]) => [
            as,
            withhold([saved, ...after, ...held], value, used),
          ])
        ),
      };
      return answer;
    }).pipe(
      Effect.catchIf(
        (failure) => ran.all && failure._tag !== "MaybeDone",
        (failure) => {
          if (failure._tag === "MaybeDone") {
            return Effect.fail(failure);
          }
          return Effect.fail(
            new MaybeDone({
              cause: failure._tag,
              committed: commit + 1,
              site: site.id,
              step: input.steps.length,
            })
          );
        }
      )
    );
  }).pipe(
    Effect.catchTags({
      // A browser error can quote the address the site's own redirect chose.
      BrowserFailed: (e) =>
        Effect.fail(
          input.steps.some((step) => step.do === "fragment")
            ? new SiteUnavailable({
                site: input.site,
                reason: "the browser could not finish the run with a fragment",
              })
            : asUnavailable(input.site)(e)
        ),
      StoreFailed: (e) => Effect.fail(asUnavailable(input.site)(e)),
    })
  )
);

/** Whether this web-sessions takes a description written for its contract. */
const speaks = (site: typeof register.input.Type) => {
  const version = site.contract ?? 1;
  return CONTRACTS.includes(version) && version >= leastContract(site);
};

/** What is wrong with a description's `sign_in_at`, empty when nothing: both sides are origins of the site. */
const signInAtRefusal = (site: typeof register.input.Type) => {
  for (const [home, provider] of Object.entries(site.sign_in_at ?? {})) {
    const other = [home, provider].find((origin) => !isOrigin(origin));
    if (other !== undefined) {
      return `sign_in_at ${other}: not written as an origin, such as https://shop.example.com: https and the host in lowercase, no path and no slash at the end`;
    }
    if (!site.origins.includes(home) || !site.origins.includes(provider)) {
      return `sign_in_at ${home}: ${provider}: both must be among the site's origins`;
    }
    if (home === provider) {
      return `sign_in_at ${home}: an origin is not its own sign-in provider; leave it out`;
    }
  }
  return "";
};

const checkCookiePaths = (site: typeof register.input.Type) =>
  Effect.gen(function* validate() {
    for (const api of site.apis ?? []) {
      const { cookie_path: path, origin } = api;
      if (path === undefined) {
        if (api.login_field !== undefined) {
          return yield* new NotAllowed({
            reason: "login_field names a field of what cookie_path answers",
            site: site.id,
          });
        }
        continue;
      }
      const url = URL.parse(path, origin);
      if (
        !plainPath(path) ||
        /[?#*\s]/u.test(path) ||
        url?.origin !== origin ||
        url.pathname !== path
      ) {
        return yield* new NotAllowed({
          reason:
            "cookie_path must be a plain absolute path on the API origin without a query, fragment or wildcard",
          site: site.id,
        });
      }
    }
  });

/** A code comes from a hidden frame, which only a page has, and back to that page's own origin. */
const checkCodes = (site: typeof register.input.Type) => {
  const wrong = (site.apis ?? []).some((api) =>
    (api.auth ?? []).some((auth) => {
      if (!("token" in auth) || auth.token.code_from === undefined) {
        return false;
      }
      const { body, code_from: code, method, origin = api.origin } = auth.token;
      return (
        site.transport !== "page" ||
        method !== "GET" ||
        body !== undefined ||
        origin !== api.origin ||
        !site.origins.includes(origin) ||
        code.back.includes("*") ||
        URL.parse(code.back, origin)?.pathname !== code.back
      );
    })
  );
  return wrong
    ? Effect.fail(
        new NotAllowed({
          reason:
            "code_from needs transport page, a token fetched with GET and no body from its API's own origin, one of the site's, and one exact page to come back to, written as the browser writes it",
          site: site.id,
        })
      )
    : Effect.void;
};

/** Whether no two tokens one call carries go into the same field of its body, or one inside another. */
const areApart = (auths: readonly Auth[]) => {
  const placed = auths.flatMap((auth) =>
    "token" in auth && auth.in_body !== undefined
      ? [{ field: `${auth.in_body}.`, only: auth.only }]
      : []
  );
  return placed.every((one, i) =>
    placed.slice(i + 1).every(
      (other) =>
        // An account's call never carries a visitor's token.
        (one.only !== undefined &&
          other.only !== undefined &&
          one.only !== other.only) ||
        !(
          one.field.startsWith(other.field) || other.field.startsWith(one.field)
        )
    )
  );
};

/** Where a token goes and what says there is none: one place each, and one party that says so. */
const checkTokens = (site: typeof register.input.Type) => {
  const tokens = (site.apis ?? [])
    .flatMap((api) => api.auth ?? [])
    .filter((auth) => "token" in auth);
  const placed = tokens.every(
    (auth) => (auth.header === undefined) !== (auth.in_body === undefined)
  );
  const heard = tokens.every(
    ({ token }) =>
      token.signed_out_status === undefined || token.code_from === undefined
  );
  const apart = (site.apis ?? []).every((api) => areApart(api.auth ?? []));
  const wrong = [
    placed ? [] : ["a token goes into exactly one of header and in_body"],
    heard
      ? []
      : [
          "signed_out_status is for a token without code_from, whose sign-in host says who is signed in",
        ],
    apart ? [] : ["two tokens of one call go into the same field of its body"],
  ].flat();
  return wrong.length === 0
    ? Effect.void
    : Effect.fail(new NotAllowed({ reason: wrong.join("; "), site: site.id }));
};

export const registerLive = implement(register, (site) =>
  Effect.gen(function* handle() {
    const log = yield* EvlogLogger;
    log.set({ web: { site: site.id } });
    if (!speaks(site)) {
      return yield* new NotAllowed({
        reason: `the description is written for web-sessions contract ${site.contract}; this one speaks ${CONTRACTS.join(" and ")}`,
        site: site.id,
      });
    }
    const signInAt = signInAtRefusal(site);
    if (signInAt !== "") {
      return yield* new NotAllowed({ reason: signInAt, site: site.id });
    }
    yield* checkCookiePaths(site);
    yield* checkCodes(site);
    yield* checkTokens(site);
    yield* checkFragmentPatterns(site);
    // Every path the description names, its own sign-in and probe pages included, is a plain
    // path on the site: nothing it names may resolve to another host.
    const named = [
      ...site.pages,
      ...site.endpoints.map((e) => e.path),
      ...(site.sign_in === undefined ? [] : [site.sign_in.path]),
      ...(site.sign_in_start === undefined ? [] : [site.sign_in_start.path]),
      "css" in site.signed_in ? site.signed_in.path : site.signed_in.endpoint,
      ...(site.apis ?? []).flatMap((api) =>
        (api.auth ?? []).flatMap((auth) =>
          "token" in auth
            ? [
                auth.token.path,
                ...(auth.token.code_from === undefined
                  ? []
                  : [auth.token.code_from.path, auth.token.code_from.back]),
              ]
            : []
        )
      ),
    ];
    for (const path of named) {
      if (path.includes("**") && !path.endsWith("/**")) {
        return yield* new NotAllowed({
          reason: `${path}: ** only at the end`,
          site: site.id,
        });
      }
      if (!plainPath(path)) {
        return yield* new NotAllowed({
          reason: `${path}: not a plain path (${PLAIN})`,
          site: site.id,
        });
      }
    }
    // Headers by name, refused here rather than dropped while decoding: a caller's (declared on
    // an endpoint) and the fixed ones the pages send. Plain lower-case names, never a credential
    // or a method override, and never one the description also derives.
    const derived = new Set(
      (site.apis ?? []).flatMap((api) =>
        (api.auth ?? []).flatMap((a) =>
          "header" in a && a.header !== undefined ? [a.header] : []
        )
      )
    );
    const headerNames = [
      ...site.endpoints.flatMap((e) =>
        (e.headers ?? []).map((h) => ({ h, of: `${e.method} ${e.path}` }))
      ),
      ...(site.apis ?? []).flatMap((api) =>
        Object.keys(api.headers ?? {}).map((h) => ({ h, of: api.origin }))
      ),
    ];
    for (const { h, of } of headerNames) {
      if (!Schema.is(RequestHeader)(h) || derived.has(h)) {
        return yield* new NotAllowed({
          reason: `${h} on ${of}: not a header the description may name (lower case; never cookie, authorization, a method override, or a header it derives)`,
          site: site.id,
        });
      }
    }
    const hosts = hostsOf(site);
    // No host on a private or local address, and this machine only for an allowed stand-in.
    const loopback = yield* LoopbackAllowed;
    for (const host of hosts) {
      const route = routeFor(new URL(host), loopback);
      if ("refused" in route) {
        return yield* new NotAllowed({
          reason: `${host} is ${route.refused}`,
          site: site.id,
        });
      }
    }
    const strays = [
      ...site.endpoints.flatMap((e) =>
        e.origin === undefined || hosts.includes(e.origin)
          ? []
          : [`endpoint host ${e.origin}`]
      ),
      ...(site.apis ?? []).flatMap((api) =>
        (api.auth ?? []).flatMap((auth) => {
          if ("storage" in auth && !site.origins.includes(auth.origin)) {
            return [`storage of ${auth.origin}`];
          }
          if (!("token" in auth)) {
            return [];
          }
          // A token endpoint is one the pages call: it must be declared like any other.
          const from = auth.token;
          const host = from.origin ?? api.origin;
          const code = from.code_from;
          const undeclared = [
            { method: from.method, path: from.path },
            ...(code === undefined
              ? []
              : [{ method: "GET" as const, path: code.path }]),
          ].filter(
            ({ method, path }) =>
              !site.endpoints.some(
                (e) =>
                  e.method === method &&
                  (e.origin ?? site.origins[0]) === host &&
                  pathMatches(e.path, path)
              )
          );
          return [
            ...undeclared.map(
              ({ method, path }) =>
                `token endpoint ${method} ${host}${path}, not declared in endpoints,`
            ),
            ...(code === undefined || hosts.includes(code.provider)
              ? []
              : [`sign-in host ${code.provider}`]),
          ];
        })
      ),
    ];
    if (strays.length > 0) {
      return yield* new NotAllowed({
        reason: `${strays.join(", ")}: not one of the site's origins`,
        site: site.id,
      });
    }
    // The site is the calling worker's own: its name, or the operator's pin. Where a session is
    // sent and where a login is typed stay as they were while accounts depend on them, so a
    // description that moves the site to other hosts is refused. A store that cannot be read is
    // no proof that nothing depends on the site: refuse. One that will not take the entry is
    // SiteUnavailable, which the kit's `registered` retries.
    yield* registerAs(site, (before) => {
      const moved = Option.exists(
        before,
        (old) => hostsKey(hostsOf(old.site)) !== hostsKey(hosts)
      );
      // The accounts are read from the same entry as the description, never from `state`.
      const accounts = Option.getOrUndefined(before)?.accounts ?? [];
      return moved && accounts.length > 0
        ? Effect.fail(
            new NotAllowed({
              code: "hosts_move_while_signed_in",
              reason: `the description moves ${site.id} to other hosts while ${accounts.length} account(s) are signed in there; the person removes them on Connections first, then the site's worker is restarted, and only then they sign in again`,
              site: site.id,
            })
          )
        : Effect.void;
    });
    return { contract: CONTRACT, site: site.id };
  })
);
