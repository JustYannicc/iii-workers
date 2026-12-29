// The pages, served through iii's http worker: the start of a sign-in, the address the service
// sends the browser back to, and the link of a key.
import { Effect, Option, Result, Schema } from "effect";
import { call, EvlogLogger, implement, raise } from "iii-effect";

import {
  asCalled,
  accountFor,
  accountsOf,
  calledOf,
  confirmationOf,
  membersOf,
  movedAmong,
  renewalWidens,
  namedIn,
  namesTaken,
  onOf,
  publicAccount,
  publicUrl,
  signInUrl,
  storedAccount,
  suiteName,
  suiteOf,
  takesOf,
} from "./accounts.ts";
import { startAmazonSignIn } from "./amazon-route.ts";
import { appSuite, isForAgents } from "./apart.ts";
import { Attempts, followStart } from "./attempts.ts";
import { mcpLoginComplete, mcpLoginStart, vaultPickOffer } from "./callees.ts";
import {
  AccountLabel,
  callbackPage,
  linkPage,
  mcpCallbackPage,
  pickPage,
  SecretReference,
  signInEnded,
  startPage,
  isAmazon,
  isOAuth,
  isCenter,
  isPin,
} from "./contracts.ts";
import type { Service, SignInFailed } from "./contracts.ts";
import { DeclaredAttempts } from "./declared-attempts.ts";
import {
  BegunOnPage,
  copyNameOf,
  keptElsewhereFor,
  startsOnPageOnly,
} from "./declared-gate.ts";
import { deliverAll } from "./deliver.ts";
import { startDeviceSignIn } from "./device-route.ts";
import { fromSaid } from "./failures.ts";
import { link } from "./keys.ts";
import { formOf, postedHere } from "./own-form.ts";
import { freeName } from "./own-label.ts";
import { seeingOwn } from "./own-services.ts";
import { notThroughHttp } from "./page-caller.ts";
import * as pages from "./pages.ts";
import { startPinSignIn } from "./pin-route.ts";
import { ownPlace } from "./place.ts";
import { mayRedirect, originOf, servedBy } from "./redirects.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";
import { appFromOf } from "./services.ts";
import { fromItsTab, isHere, SignInTabs } from "./sign-in-here.ts";
import { lacksRightsAt, refusedRedirect, SignIns } from "./sign-in.ts";
import type { Finished } from "./sign-in.ts";
import { atSite, isSite } from "./sites.ts";
import { findForStart, mayStart } from "./start-service.ts";
import { findStepService } from "./steps-records.ts";
import {
  backOr,
  comeBack,
  comesBack,
  expiredPage,
  fromProvider,
  leaveCallback,
  ownPage,
  tellPage,
  toStep,
  waitingPage,
} from "./way-back.ts";
import { changingLinks } from "./web-links.ts";
import { startWebSignIn } from "./web-sign-in.ts";
import type { WebStarted } from "./web-sign-in.ts";

const isLabel = Schema.is(AccountLabel);

/** The site a form gave, as a field of a call, or no field when it was left empty. */
const siteField = (value: string | undefined): { readonly site?: string } => {
  const site = filled(value);
  return site === undefined ? {} : { site };
};

/** The user a form gave for a basic-auth key, as a field of a call, or no field. */
const userField = (value: string | undefined): { readonly user?: string } => {
  const user = filled(value);
  return user === undefined ? {} : { user };
};

/** A form field as given, or nothing when it was left empty. */
const filled = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? undefined : trimmed;
};
const isReference = Schema.is(SecretReference);

// The services a sign-in form ticked: the http worker gives one value per name, so each is a
// name of its own, on.<service>.
const ticked = (query: Readonly<Record<string, string>>): string[] =>
  Object.keys(query)
    .filter((name) => name.startsWith("on."))
    .map((name) => name.slice(3));

/**
 * Starts signing a web account in. A link only asks: the account is made, and the sign-in
 * started, from this page's own button, so a link never leaves an account behind; signing a
 * connected account in again replaces its session, so it asks first too. The account is made here,
 * where a person asks for it, waiting for its sign-in (nothing web-sessions says makes one), and
 * taken back when web-sessions cannot start the sign-in.
 */
const startWebAccount = Effect.fnUntraced(function* startWebAccount(
  base: string,
  service: Service,
  site: string,
  account: string,
  pressed: boolean,
  query: Readonly<Record<string, string>>
) {
  if (!pressed) {
    const existing = (yield* accountsOf(suiteOf(service))).find(
      (record) => record.account === account
    );
    if (existing === undefined && service.connecting?.part_of !== undefined) {
      const reason = say("web-sign-in.choose-app");
      const tracked = yield* (yield* Attempts).claim(
        query.track,
        service.id,
        account,
        false
      );
      if (tracked !== undefined) {
        yield* tracked.failed(reason);
      }
      return pages.failedPage(400, reason.text);
    }
    return existing?.status === "connected"
      ? pages.againPage(base, suiteName(service), calledOf(existing), query)
      : pages.connectWebPage(base, suiteName(service), account, query);
  }
  // Only a keeper is asked, and only connect's own words are shown on this page.
  const started = yield* followStart(
    startWebSignIn(
      service,
      site,
      account,
      namedIn(query, account),
      query.again === "1"
    ),
    query,
    service.id,
    account,
    (answer) => answer.attempt
  ).pipe(Effect.result);
  if (Result.isFailure(started)) {
    if (started.failure.kind === "site") {
      return pages.failedPage(400, fromSaid(started.failure).text);
    }
    return pages.failedPage(
      started.failure.kind === "store" ? 503 : 502,
      fromSaid(started.failure).text
    );
  }
  return webSignInPage(service, account, started.success);
});

/** What the person does once web-sessions has started a sign-in. */
const webSignInPage = (
  service: Service,
  account: string,
  started: WebStarted
) =>
  started.state === "connected"
    ? pages.donePage(
        `${suiteName(service)} is connected`,
        `It is signed in, saved as ${account}.`
      )
    : pages.donePage(
        `Finish signing in to ${suiteName(service)}`,
        "A private tab waits for you in iii's Browser app: sign in there. It closes by itself once you're in."
      );

/**
 * A key always needs the Connections form, even when AccountNotFound supplied a name.
 * A site address is asked for there only on an unnamed link. Named renewals go through
 * the usual account checks below.
 */
const beforeSignIn = Effect.fnUntraced(function* beforeSignIn(
  service: Service,
  query: Readonly<Record<string, string>>
) {
  const account =
    query.account === undefined ? undefined : pages.tidyName(query.account);
  if (account !== undefined && !isLabel(account)) {
    return pages.failedPage(
      400,
      "That name cannot be used. Pick a short one made of letters and digits, such as work."
    );
  }
  if (query.again === "1") {
    if (account !== undefined) {
      return;
    }
    return pages.failedPage(
      400,
      say("sign-in.renew-widens", { suite: suiteNameOf(service) }).text
    );
  }
  if (takesOf(service) === "key") {
    return yield* keyPage(service, account, query);
  }
  if (account !== undefined || service.site === undefined) {
    return;
  }
  return pages.donePage(
    `Connect ${suiteName(service)} in iii's console`,
    "Enter the site address on the Connections page in iii's console."
  );
});

/** A key link ends here. Only the account row in Connections can replace a stored key. */
const keyPage = Effect.fnUntraced(function* keyPage(
  service: Service,
  account: string | undefined,
  query: Readonly<Record<string, string>>
) {
  if (account !== undefined && query.track !== undefined) {
    const pending = yield* (yield* Attempts).claim(
      query.track,
      service.id,
      account,
      false
    );
    if (pending !== undefined) {
      yield* pending.failed(
        say("sign-in.takes-key", { service: nameOf(service) })
      );
    }
  }
  if (account !== undefined && query.again === "1") {
    const record = yield* storedAccount({ account, service: suiteOf(service) });
    const called = Option.isSome(record) ? calledOf(record.value) : account;
    return pages.donePage(
      `Sign in again to ${called} at ${suiteName(service)}`,
      "Find this account on the Connections page and choose Sign in again in its menu. If that is off, check the message beside the account."
    );
  }
  return pages.donePage(
    `Connect ${suiteName(service)} in iii's console`,
    "Link the key on the Connections page in iii's console."
  );
});

/**
 * Carry a free name through the confirmation form when a service link omitted it.
 */
const withName = Effect.fnUntraced(function* withName(
  service: Service,
  query: Readonly<Record<string, string>>
) {
  const taken =
    query.account === undefined ? yield* namesTaken(suiteOf(service)) : [];
  const named: Readonly<Record<string, string>> & { readonly account: string } =
    { ...query, account: query.account ?? freeName(taken) };
  return named;
});

/**
 * What a start asks with the account its name leads to, so every page after this one carries the
 * stored name, whatever title moves meanwhile. A name no label can be is left for beforeSignIn.
 */
const withStoredName = Effect.fnUntraced(function* withStoredName(
  service: Service,
  query: Readonly<Record<string, string>>
) {
  const name =
    query.account === undefined ? undefined : pages.tidyName(query.account);
  return name === undefined || !isLabel(name)
    ? query
    : { ...query, account: yield* accountFor(suiteOf(service), name) };
});

/** What a start asks, with its account named, or the page that ends it before any sign-in. */
const askedOf = Effect.fnUntraced(function* askedOf(
  service: Service,
  form: Readonly<Record<string, string>>
) {
  const known = yield* withStoredName(service, form).pipe(Effect.result);
  if (Result.isFailure(known)) {
    const pending = yield* (yield* Attempts).claim(
      form.track,
      service.id,
      form.account ?? "",
      false
    );
    if (pending !== undefined) {
      yield* pending.failed(fromSaid(known.failure));
    }
    return { page: pages.failedPage(400, known.failure.reason) };
  }
  const page = yield* beforeSignIn(service, known.success);
  // A link without a name goes on under a free one; the forms after this carry it.
  return page === undefined
    ? { query: yield* withName(service, known.success) }
    : { page };
});

/**
 * Refuse a renewal that names a waiting service, adds a service or has no account to renew.
 * The page and the tracked attempt must explain the same refusal.
 */
const renewalRefused = Effect.fnUntraced(function* renewalRefused(
  renew: boolean,
  service: Service,
  account: string,
  query: Readonly<Record<string, string>>,
  fromThisPage: boolean
) {
  if (!renew) {
    return;
  }
  const had = (yield* accountsOf(suiteOf(service))).find(
    (record) => record.account === account
  );
  const turnOn = fromThisPage ? ticked(query) : [];
  if (turnOn.length > 0 && isOAuth(service)) {
    const requested = (yield* membersOf(suiteOf(service))).filter((member) =>
      turnOn.includes(member.id)
    );
    const allowed = yield* Effect.forEach(requested, mayStart, {
      discard: true,
    }).pipe(Effect.result);
    if (Result.isFailure(allowed)) {
      return {
        status: 409,
        refused: "not_yet",
        reason: fromSaid(allowed.failure),
      };
    }
  }
  if (!renewalWidens(had, [service.id, ...turnOn])) {
    return;
  }
  return {
    status: 400,
    refused: "renew_widens",
    reason: say("sign-in.renew-widens", { suite: suiteNameOf(service) }),
  };
});

/**
 * Starts mcp-client's sign-in to an MCP server and sends the browser there: only when mcp-client
 * itself answers, and only to the server's own origin or one its description declares.
 */
const startMcpSignIn = (
  base: string,
  service: Service,
  auth: Extract<Service["auth"], { type: "mcp" }>
) =>
  Effect.gen(function* startMcp() {
    const failed = (why: string) =>
      pages.failedPage(
        502,
        `${service.name}'s sign-in could not be started: ${why}`
      );
    const server = yield* servedBy(mcpLoginStart.id);
    if (Option.getOrUndefined(server) !== "mcp-client") {
      return failed("mcp-client is not the worker answering for it.");
    }
    const allowed = [
      originOf(service.api.base_url),
      ...(auth.sign_in_origins ?? []),
    ].filter((origin) => origin !== undefined);
    return yield* call(mcpLoginStart, { server: auth.server }).pipe(
      Effect.map(({ authorize_url: url }) =>
        mayRedirect(url, allowed, base)
          ? pages.redirect(url)
          : failed(
              `it would send you to ${originOf(url) ?? "an address"}, which ${service.name}'s description does not name.`
            )
      ),
      Effect.catch(() =>
        Effect.succeed(
          failed("mcp-client did not answer, or does not know the server.")
        )
      )
    );
  });

/** A sign-in the person finishes with a code this page shows, or undefined for any other kind. */
const startCodeSignIn = (
  base: string,
  service: Service,
  account: string,
  query: Readonly<Record<string, string>>,
  sameOrigin: boolean
) => {
  // A sign-in by code: the service's code and link, on this page.
  if (isPin(service)) {
    return startPinSignIn(base, service, account, query, sameOrigin);
  }
  // An Amazon device sign-in: Amazon's code and page, on this page, and nothing typed.
  if (isAmazon(service)) {
    return startAmazonSignIn(base, service, account, query, sameOrigin);
  }
  // An Identity Center sign-in is a device sign-in: AWS's code and link, on this page.
  return isCenter(service)
    ? startDeviceSignIn(base, service, account, query, sameOrigin)
    : undefined;
};

/** An MCP server's sign-in from this page's own form; from a link, where it goes is shown first. */
const mcpStart = Effect.fnUntraced(function* mcpStart(
  base: string,
  service: Service,
  auth: Extract<Service["auth"], { type: "mcp" }>,
  fromThisPage: boolean,
  query: Readonly<Record<string, string>>
) {
  if (!fromThisPage) {
    return pages.confirmPage(
      base,
      service.name,
      originOf(service.api.base_url) ?? service.api.base_url,
      query
    );
  }
  const tracked = yield* (yield* Attempts).claim(
    query.track,
    service.id,
    query.account ?? "",
    false
  );
  const page = yield* startMcpSignIn(base, service, auth);
  if (tracked !== undefined) {
    // Only mcp-client sees its callback. A redirect cannot say the account connected.
    yield* page.status_code === 302
      ? tracked.forget()
      : tracked.failed(
          say("sign-in.not-reached", { suite: suiteNameOf(service) })
        );
  }
  return page;
});

/** What a start a link or a form alone asks for, for a service whose sign-in writes a declared copy. */
const START_IN_CONSOLE =
  "This sign-in starts from the Connections page in iii's console. Open it there and press Add account, or Sign in again in an account's menu.";

/** What a link of a declared service's key on this page says. */
const KEY_IN_CONSOLE =
  "This key is given on the Connections page in iii's console. Open it there and paste the key.";

/** What an attempt's id that is not live says. */
const ATTEMPT_GONE =
  "This sign-in link has been used or has run out. Start again from the Connections page in iii's console.";

/** Resolve the service before showing a form, using a pending start or asking for a key. */
const forStart = Effect.fnUntraced(function* forStart(
  id: string,
  attempt?: "pending"
) {
  const found = yield* findForStart(id).pipe(Effect.result);
  if (Result.isSuccess(found)) {
    return { service: found.success };
  }
  if (found.failure._tag === "SignInFailed") {
    return {
      reason: fromSaid(found.failure),
      page: pages.failedPage(409, found.failure.reason),
    };
  }
  return {
    reason: say("sign-in.unavailable"),
    page:
      attempt === "pending"
        ? pages.failedPage(410, ATTEMPT_GONE)
        : pages.failedPage(
            404,
            "That service is not available here right now."
          ),
  };
});

/**
 * A sign-in connect's page began (declared-attempts.ts): its page first, which asks replace when a
 * key connect did not write is kept where the account's copy goes; then, from that page's button,
 * the sign-in itself, once. The id is the only proof; no header counts.
 */
const attemptStart = Effect.fnUntraced(function* attemptStart(
  base: string,
  query: Readonly<Record<string, string>>,
  fromThisPage: boolean
) {
  const log = yield* EvlogLogger;
  const attempts = yield* DeclaredAttempts;
  const id = query.attempt ?? "";
  const pending = yield* attempts.peek(id);
  if (Option.isNone(pending)) {
    log.set({ connect: { refused: "attempt_gone" } });
    return pages.failedPage(410, ATTEMPT_GONE);
  }
  const found = yield* forStart(pending.value.service, "pending");
  const { account, named, renew } = pending.value;
  if (found.reason !== undefined) {
    // An unavailable service ends the console's wait. Only removal uses up the pending start.
    if (
      found.page.status_code === 409 ||
      Option.isSome(yield* attempts.take(id))
    ) {
      const tracked = yield* (yield* Attempts).claim(
        id,
        pending.value.service,
        account,
        true
      );
      if (tracked !== undefined) {
        yield* tracked.failed(found.reason);
      }
    }
    return found.page;
  }
  const { service } = found;
  log.set({ connect: { account, service: service.id } });
  if (query.go !== "1") {
    const isAsked = yield* keptElsewhereFor(service, account);
    yield* attempts.asks(
      id,
      isAsked
        ? Option.getOrUndefined(yield* copyNameOf(service, account))
        : undefined
    );
    return pages.attemptPage(
      base,
      suiteName(service),
      new URL(
        service.auth.type === "oauth2"
          ? service.auth.issuer
          : service.api.base_url
      ).origin,
      id,
      isAsked
    );
  }
  // Used now, whatever follows: the same id never starts a second sign-in.
  if (Option.isNone(yield* attempts.take(id))) {
    return pages.failedPage(410, ATTEMPT_GONE);
  }
  // Only this page's box says replace, for this attempt's account alone.
  return yield* followStart(
    (yield* SignIns).start(
      service,
      account,
      [],
      undefined,
      named,
      undefined,
      renew,
      // Replace only from the box on this page's own form, posted from it, and only what it asked
      // about: never from a link.
      fromThisPage && query.replace === "1" ? pending.value.asksFor : undefined,
      pending.value.clientRef
    ),
    query,
    service.id,
    account,
    (started) => started.attempt
  ).pipe(
    // Begun on the page: the attempt's id is its proof.
    Effect.provideService(BegunOnPage, true),
    Effect.map(({ url }) => pages.redirect(url)),
    Effect.catch((error) =>
      Effect.sync(() => {
        log.set({ connect: { refused: error.kind } });
        return pages.failedPage(
          error.said?.id === "connecting.not-yet" ? 409 : 502,
          error.reason
        );
      })
    )
  );
});

// A suite link offers no renewal, even if a service has the same id.
const isSuiteLink = (query: Readonly<Record<string, string>>) =>
  query.service === undefined && (query.suite ?? "") !== "";

const chooseConnection = () => ({
  page: pages.donePage(
    "Choose a connection",
    "Open the Connections page in iii's console to choose the service and account."
  ),
});

/**
 * What a start is for: a sign-in connect's own page began, by its id alone; else the service it
 * names, unless there is none, or its sign-in ends in writing a declared copy, which begins only
 * from connect's page in iii's console: whatever the request says, and whoever sends it, it
 * starts nothing here.
 */
const startOf = Effect.fnUntraced(function* startOf(
  base: string,
  query: Readonly<Record<string, string>>,
  fromThisPage: boolean
) {
  if (query.attempt !== undefined) {
    return { page: yield* attemptStart(base, query, fromThisPage) };
  }
  if (isSuiteLink(query)) {
    return chooseConnection();
  }
  const id = query.service ?? "";
  const found = yield* forStart(id);
  const declared =
    found.reason === undefined && (yield* startsOnPageOnly(found.service));
  if (
    found.reason === undefined &&
    !declared &&
    found.service.auth.type !== "mcp_client"
  ) {
    return found;
  }
  const tracked = yield* (yield* Attempts).claim(
    query.track,
    id,
    query.account ?? "",
    false
  );
  if (tracked !== undefined) {
    yield* tracked.failed(found.reason ?? say("sign-in.unavailable"));
  }
  if ("page" in found) {
    // A suite with no service turned on and a worker's own steps both need the console.
    if (
      found.page.status_code === 404 &&
      id !== "" &&
      query.account === undefined &&
      query.again !== "1" &&
      (Option.isSome(yield* findStepService(id)) ||
        (yield* membersOf(id)).length > 0)
    ) {
      return chooseConnection();
    }
    return { page: found.page };
  }
  if (declared) {
    (yield* EvlogLogger).set({ connect: { refused: "declared_start" } });
    return { page: pages.failedPage(403, START_IN_CONSOLE) };
  }
  // A stored managed service still starts only on Connections after its declaration goes away.
  return {
    page: pages.failedPage(
      400,
      `${found.service.name}'s accounts are added on the Connections page in iii's console.`
    ),
  };
});

/** What a start answers: the service's page to go to, or one of connect's own. */
const startPageShown = (
  request: typeof startPage.input.Type,
  form: Readonly<Record<string, string>>
) =>
  Effect.gen(function* showStart() {
    const log = yield* EvlogLogger;
    const base = yield* publicUrl;
    // Only a POST of this page's own form, from its own address, starts what a link may not.
    const fromThisPage = postedHere(request, base);
    const start = yield* startOf(base, form, fromThisPage);
    if ("page" in start) {
      return start.page;
    }
    const { service } = start;
    // An MCP server is signed in to by mcp-client: its sign-in starts here all the same, and only
    // from this page's own form; a link is shown first.
    if (service.auth.type === "mcp") {
      return yield* mcpStart(base, service, service.auth, fromThisPage, form);
    }
    const asked = yield* askedOf(service, form);
    if ("page" in asked) {
      return asked.page;
    }
    const { query } = asked;
    const account = pages.tidyName(query.account);
    log.set({ connect: { account, service: service.id } });
    // A link that signs an account in again renews only what it has on, whatever kind of sign-in
    // it is. An explicit request for a blocked service also stops here, with no retry.
    const renew = query.again === "1";
    const refusal = yield* renewalRefused(
      renew,
      service,
      account,
      query,
      fromThisPage
    );
    if (refusal !== undefined) {
      log.set({ connect: { refused: refusal.refused } });
      const pending = yield* (yield* Attempts).claim(
        query.track,
        service.id,
        account,
        false
      );
      if (pending !== undefined) {
        yield* pending.failed(refusal.reason);
      }
      return pages.failedPage(refusal.status, refusal.reason.text);
    }
    // A site used through its own pages is signed in by web-sessions, in iii's Browser app.
    if (service.auth.type === "web_session") {
      return yield* startWebAccount(
        base,
        service,
        service.auth.site,
        account,
        fromThisPage,
        query
      );
    }
    // A sign-in shown as a code on this page: a service's, Amazon's or AWS's.
    const byCode = startCodeSignIn(base, service, account, query, fromThisPage);
    if (byCode !== undefined) {
      return yield* byCode;
    }
    // Services to turn on come from this page's own form only, never from a link.
    const turnOn = fromThisPage ? ticked(query) : [];
    // A service that moved since this account was connected is shown before the sign-in goes
    // there, for every service the sign-in asks for again: the person confirms every new address
    // at once on this page, whose form carries them back as confirm.
    const existing = (yield* accountsOf(suiteOf(service))).find(
      (record) => record.account === account
    );
    const moves =
      existing === undefined
        ? []
        : yield* movedAmong(
            [service.id, ...Object.keys(onOf(existing)), ...turnOn],
            existing
          );
    const confirmation = confirmationOf(moves);
    if (moves.length > 0 && !(fromThisPage && query.confirm === confirmation)) {
      log.set({ connect: { moved: moves } });
      return pages.movedPage(base, moves, confirmation, query, turnOn);
    }
    // Only key renewals reach here, after the account and address checks.
    if (takesOf(service) === "key") {
      return yield* keyPage(service, account, query);
    }
    // A sign-in starts only from this page's own form: a link is shown where it would go first,
    // and the page's button posts it.
    const site = filled(query.site)?.toLowerCase();
    if (!fromThisPage) {
      const at =
        site !== undefined && isSite(service, site, yield* ownPlace)
          ? atSite(service, site)
          : service;
      const address = new URL(
        at.auth.type === "oauth2" ? at.auth.issuer : at.api.base_url
      ).origin;
      return pages.confirmPage(base, suiteName(service), address, query);
    }
    const named = namedIn(query, account);
    // The client asked for by ref, which the sign-in keeps; none, and SignIns.start picks it.
    const client = query.client_ref;
    // A renewal renews only what it has on (checked above, and again in SignIns.start).
    return yield* followStart(
      (yield* SignIns).start(
        service,
        account,
        turnOn,
        site,
        named,
        undefined,
        renew,
        undefined,
        client
      ),
      query,
      service.id,
      account,
      (started) => started.attempt
    ).pipe(
      Effect.map(({ url }) => pages.redirect(url)),
      Effect.catch((error) =>
        Effect.sync(() => {
          log.set({ connect: { refused: error.kind } });
          if (error.said?.id === "connecting.not-yet") {
            return pages.failedPage(409, error.reason);
          }
          // The retry is the same sign-in: a name the person gave stays theirs, and a renewal
          // stays one, so trying again never asks for more than the account has.
          return pages.failedPage(502, error.reason, {
            href: signInUrl(
              base,
              service.id,
              account,
              site,
              named,
              renew,
              undefined,
              client
            ),
            label: "Try again",
          });
        })
      )
    );
  });

export const startPageLive = implement(startPage, (request) =>
  Effect.gen(function* startPageHandler() {
    // Only through the http worker: called as a plain function, the headers mean nothing.
    const refused = yield* notThroughHttp;
    if (Option.isSome(refused)) {
      return refused.value;
    }
    // A posted body can be read once.
    const form = yield* formOf(request);
    const shown = yield* startPageShown(request, form);
    // A start that was refused ended its attempt: the row on Connections says why.
    return shown.status_code < 400
      ? yield* ownPage(shown)
      : yield* backOr(form.attempt ?? form.track, shown);
  }).pipe(seeingOwn)
);

/** The way to the next page of the same press, in the same tab; nothing once the press is over. */
const goesOn = Effect.fnUntraced(function* goesOn(
  attempt: string,
  state: string | undefined,
  { again, next, record, service }: Finished
) {
  if (next === undefined) {
    yield* (yield* Attempts).setStep(attempt, undefined);
    return;
  }
  (yield* EvlogLogger).set({
    connect: { account: record.account, next: next.suite },
  });
  if (again !== true) {
    yield* (yield* SignInTabs).move(state, next.state, next.expiresAt);
  }
  return yield* toStep(attempt, pages.stepPage(suiteName(service), next));
});

/**
 * The other sign-ins in iii's browser that were to make the account this one just made: each ends
 * with it (SignIns.overtaken), and its tab closes. A reload of the same answer ends nothing more.
 */
const endOvertaken = Effect.fnUntraced(function* endOvertaken({
  again,
  record,
}: Finished) {
  if (again === true) {
    return;
  }
  const signIns = yield* SignIns;
  yield* (yield* SignInTabs).endOvertaken(
    { account: record.account, suite: record.service },
    (other) => signIns.overtaken(other, record)
  );
});

/**
 * Why a callback has to ask again, if it has to: the browser has not said which tab it opened, or
 * the same answer came before, as a reload sends it, and is being finished.
 */
const waitsFor = Effect.fnUntraced(function* waitsFor(
  fromTab: "yes" | "no" | "not_yet",
  state: string | undefined
) {
  if (fromTab === "not_yet") {
    return "tab" as const;
  }
  return fromTab === "yes" && (yield* SignIns).finishing(state)
    ? ("finishing" as const)
    : undefined;
});

/** Brings back a sign-in that began before connect restarted, with its tab: `later` to ask again. */
const broughtBack = Effect.fnUntraced(function* broughtBack(
  state: string | undefined
) {
  const tabs = yield* SignInTabs;
  const kept = yield* (yield* SignIns).revive(state, ({ tab, ...of }, until) =>
    tabs.restore(state ?? "", of, tab, until)
  );
  if (kept.is === "back") {
    (yield* EvlogLogger).set({
      connect: { kept: true, service: kept.service },
    });
  }
  return kept.is;
});

/**
 * What follows a saved account, and its page. The account is connected whatever becomes of either,
 * so a state worker that went away meanwhile leaves a page that says just that.
 */
const savedPage = Effect.fnUntraced(function* savedPage({
  record,
  service,
  withheld,
}: Finished) {
  yield* deliverAll().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("a finished sign-in's keys were not delivered", cause)
    )
  );
  return yield* publicAccount(record).pipe(
    Effect.flatMap(asCalled),
    Effect.map((account) =>
      pages.connectedPage(
        suiteName(service),
        // Kept for a while under the attempt's id, which a link carries: not who signed in.
        { ...account, identity_unknown: true },
        withheld
      )
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("a connected account could not be shown", cause).pipe(
        Effect.as(
          pages.donePage(
            `${suiteName(service)} is connected`,
            "Connections shows the account."
          )
        )
      )
    )
  );
});

/** What the event of an ended sign-in says besides its outcome, for the page to go on from. */
const howItEnded = (failure: SignInFailed) => {
  if (refusedRedirect(failure) !== undefined) {
    return { redirect_mismatch: true } as const;
  }
  if (lacksRightsAt(failure) !== undefined) {
    return { app_lacks_rights: true } as const;
  }
  return failure.said?.id === "sign-in.not-completed"
    ? ({ not_completed: true } as const)
    : {};
};

/** Why a sign-in was refused, with the callback it sent or the app's page where that helps. */
const refusalPage = Effect.fnUntraced(function* refusalPage(
  failure: SignInFailed
) {
  const { reason } = failure;
  const sent = refusedRedirect(failure);
  const at = lacksRightsAt(failure);
  const from = at === undefined ? undefined : yield* appFromOf(at);
  return pages.failedPage(
    400,
    sent === undefined ? reason : `${reason} This sign-in sent ${sent}`,
    at === undefined || from?.url === undefined
      ? undefined
      : {
          href: from.url,
          // As the page's own link says it (ui/src/one-flow/app-form.tsx).
          label:
            from.new_app === undefined
              ? "Where to get the app"
              : `Find your app at ${suiteName(at)}`,
        }
  );
});

export const callbackPageLive = implement(
  callbackPage,
  ({ headers, query_params }) =>
    Effect.gen(function* callbackPageHandler() {
      // Only through the http worker: called as a plain function, the headers mean nothing.
      const refused = yield* notThroughHttp;
      if (Option.isSome(refused)) {
        return refused.value;
      }
      if (comesBack(query_params)) {
        return yield* comeBack(query_params);
      }
      const log = yield* EvlogLogger;
      // A sign-in started in iii's browser finishes only from the tab connect opened for it; a
      // callback from anywhere else leaves the sign-in waiting for its own.
      const { state } = query_params;
      const back = yield* broughtBack(state);
      const fromTab = yield* fromItsTab(state, headers);
      const waits =
        back === "later" ? "store" : yield* waitsFor(fromTab, state);
      if (waits !== undefined) {
        // This page asks again by itself, and the sign-in waits, not used up.
        log.set({ connect: { waiting: waits } });
        return yield* waitingPage(state);
      }
      if (fromTab === "no") {
        // Said exactly as a sign-in connect does not know: nothing tells the two apart.
        log.set({ connect: { refused: "not_its_tab" } });
        return yield* leaveCallback(undefined, yield* expiredPage);
      }
      const signIns = yield* SignIns;
      const attempt = signIns.attemptOf(query_params.state);
      const finished = yield* signIns.finish(query_params).pipe(Effect.result);
      if (finished._tag === "Success" && attempt !== undefined) {
        const step = yield* goesOn(
          attempt,
          query_params.state,
          finished.success
        );
        if (step !== undefined) {
          return step;
        }
        yield* endOvertaken(finished.success);
      }
      // A sign-in started in iii's browser ends here either way: its tab closes, and its panel.
      // First the page hears of it: once it has asked how, it has opened the panel there is to close.
      if (attempt !== undefined && (yield* isHere(query_params.state))) {
        yield* tellPage(attempt);
      }
      const ended = yield* (yield* SignInTabs).release(query_params.state);
      // That tab may reach no console: it closes, and the row on Connections says how it ended.
      const shown = (page: pages.PageResponse) => {
        if (Option.isSome(ended)) {
          return Effect.succeed(pages.finishedHerePage());
        }
        // The bare address has nothing to leave, and is always answered in place.
        return fromProvider(query_params)
          ? leaveCallback(attempt, page)
          : ownPage(page);
      };
      if (finished._tag === "Failure") {
        // The reason is written for the person and may name them; the log gets the kind only.
        log.set({ connect: { refused: finished.failure.kind } });
        // The page waiting for a sign-in in iii's browser hears that it ended, and how, in a word.
        // Said with the tab it was in, so the page ends that attempt's wait and no other.
        if (Option.isSome(ended) && ended.value.tab !== undefined) {
          yield* raise(signInEnded, {
            ...howItEnded(finished.failure),
            account: ended.value.account,
            tab: ended.value.tab,
            outcome:
              finished.failure.kind === "declined" ? "declined" : "failed",
            // The account's own suite, whose row on the page waits: nobody is told of the other.
            service: isForAgents(ended.value.suite)
              ? appSuite(ended.value.suite)
              : ended.value.suite,
          }).pipe(
            Effect.tapError(() =>
              Effect.logWarning("the page was not told the sign-in ended")
            ),
            // Swallowed on purpose: the page's wait still ends at the sign-in's expiry.
            Effect.ignore
          );
        }
        return yield* shown(yield* refusalPage(finished.failure));
      }
      // The same address again (a reload): it already finished, and nothing is done twice.
      if (finished.success.again === true) {
        log.set({ connect: { again: true } });
        return yield* shown(
          pages.donePage(
            "Already connected",
            say("sign-in-here.already-finished").text
          )
        );
      }
      const { record, service } = finished.success;
      log.set({ connect: { account: record.account, service: service.id } });
      return yield* shown(yield* savedPage(finished.success));
    }).pipe(seeingOwn)
);

// Linking writes an account, so only this page's own form may ask for it, posted from its own
// address: a pasted or forged link is a GET, and another site's form carries another Origin.
export const linkPageLive = implement(linkPage, (request) =>
  Effect.gen(function* linkPageHandler() {
    // Only through the http worker: called as a plain function, the headers mean nothing.
    const refused = yield* notThroughHttp;
    if (Option.isSome(refused)) {
      return refused.value;
    }
    const log = yield* EvlogLogger;
    const base = yield* publicUrl;
    if (!postedHere(request, base)) {
      return pages.failedPage(
        403,
        "Link a key from the Connections page in iii's console."
      );
    }
    const query = yield* formOf(request);
    const found = yield* forStart(query.service ?? "");
    if ("page" in found) {
      return found.page;
    }
    const account = pages.tidyName(query.account ?? "");
    const secret = (query.secret ?? "").trim();
    if (!isLabel(account) || !isReference(secret)) {
      return pages.failedPage(
        400,
        "Give the account a short name made of letters and digits, and say where the key is kept, such as secret://TODOIST_KEY."
      );
    }
    const { service } = found;
    log.set({ connect: { account, service: service.id } });
    // A declared service's key ends in a copy: it is given only on connect's page in the console.
    if (yield* startsOnPageOnly(service)) {
      return pages.failedPage(403, KEY_IN_CONSOLE);
    }
    // Nothing is given for the account while its key changes.
    return yield* changingLinks(
      link(
        {
          account,
          secret,
          service: service.id,
          ...siteField(query.site),
          ...userField(query.user),
        },
        { named: namedIn(query, account) }
      ),
      service
    ).pipe(
      Effect.flatMap(asCalled),
      Effect.map((linked) =>
        pages.connectedPage(suiteName(service), linked, [], true, true)
      ),
      Effect.catchTags({
        SignInFailed: (failure) =>
          Effect.sync(() => {
            log.set({ connect: { refused: failure.kind } });
            return pages.failedPage(400, failure.reason);
          }),
        UnknownService: () =>
          Effect.succeed(
            pages.failedPage(
              404,
              "That service is not available here right now."
            )
          ),
      })
    );
  })
);

// mcp-client sends the browser back here when its redirect is this engine's address. Not yet:
// stock mcp-client always redirects to http://127.0.0.1:<port>/mcp-client/oauth/callback and
// finishes there itself. This page waits for an mcp-client that takes its redirect as a setting;
// until then the sign-in works only in a browser on the engine's own machine.
export const mcpCallbackPageLive = implement(
  mcpCallbackPage,
  ({ query_params: query }) =>
    Effect.gen(function* mcpCallbackHandler() {
      // Only through the http worker: called as a plain function, the headers mean nothing.
      const refused = yield* notThroughHttp;
      if (Option.isSome(refused)) {
        return refused.value;
      }
      const base = yield* publicUrl;
      const arrived = new URL(`${base}/connect/mcp/callback`);
      for (const [name, value] of Object.entries(query)) {
        arrived.searchParams.set(name, value);
      }
      return yield* call(mcpLoginComplete, { callback_url: arrived.href }).pipe(
        Effect.map(() =>
          pages.donePage("Connected", "The MCP server is signed in.")
        ),
        Effect.catch(() =>
          Effect.succeed(
            pages.failedPage(400, "mcp-client could not finish the sign-in.")
          )
        )
      );
    })
);

// A key straight from the person's vault: the secrets layer shows its pick page, and once the
// person allows an item for this service it links it here with connect::accounts::link.
// The secrets layer has no vault::pick::offer yet. Until it does, this page says so and the key
// form stays.
export const pickPageLive = implement(pickPage, ({ query_params: query }) =>
  Effect.gen(function* pickPageHandler() {
    // Only through the http worker: called as a plain function, the headers mean nothing.
    const refused = yield* notThroughHttp;
    if (Option.isSome(refused)) {
      return refused.value;
    }
    const base = yield* publicUrl;
    const found = yield* forStart(query.service ?? "");
    if ("page" in found) {
      return found.page;
    }
    const failed = pages.failedPage(
      503,
      "Picking from your vault is not set up on this engine yet. Say where the key is kept instead."
    );
    // Only a vault that answers this function, and only to a page on this engine's own address.
    if (Option.isNone(yield* servedBy(vaultPickOffer.id))) {
      return failed;
    }
    const { id } = found.service;
    return yield* call(
      vaultPickOffer,
      query.account === undefined
        ? { for: id }
        : { account: query.account, for: id }
    ).pipe(
      Effect.map(({ url }) =>
        mayRedirect(url, [], base)
          ? pages.redirect(url)
          : pages.failedPage(
              502,
              "The vault's pick page is not on this engine's own address, so you are not sent there."
            )
      ),
      Effect.catch(() => Effect.succeed(failed))
    );
  })
);
