// The pages, served through iii's http worker: the list, the start of a sign-in, the address the
// service sends the browser back to, and the link of a key.
import { Effect, Option, Result, Schema } from "effect";
import { call, EvlogLogger, implement, raise } from "iii-effect";

import {
  accountsOf,
  confirmationOf,
  membersOf,
  movedAmong,
  renewalWidens,
  namedIn,
  onOf,
  publicAccount,
  publicAccounts,
  publicUrl,
  services,
  signInUrl,
  suiteName,
  suiteOf,
  suitesOf,
  takesOf,
} from "./accounts.ts";
import { startAmazonSignIn } from "./amazon-route.ts";
import { Attempts, followStart } from "./attempts.ts";
import { callbackUri } from "./callback.ts";
import {
  mcpLoginComplete,
  mcpLoginStart,
  mcpServersList,
  vaultPickOffer,
} from "./callees.ts";
import { notYetOf } from "./connection-status.ts";
import {
  AccountLabel,
  callbackPage,
  homePage,
  isOAuth,
  linkPage,
  mcpCallbackPage,
  pickPage,
  SecretReference,
  signInEnded,
  startPage,
  isAmazon,
  isCenter,
  isPin,
} from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { DeclaredAttempts } from "./declared-attempts.ts";
import {
  BegunOnPage,
  keptElsewhereFor,
  startsOnPageOnly,
} from "./declared-gate.ts";
import { deliverAll, deliveryStates } from "./deliver.ts";
import { readSettings } from "./delivery-rules.ts";
import type { SettingsRead } from "./delivery-rules.ts";
import { startDeviceSignIn } from "./device-route.ts";
import { fromSaid } from "./failures.ts";
import { link } from "./keys.ts";
import { operatorSet } from "./oauth.ts";
import { formOf, postedHere } from "./own-form.ts";
import { notThroughHttp } from "./page-caller.ts";
import * as pages from "./pages.ts";
import { startPinSignIn } from "./pin-route.ts";
import { allowPlace, ownPlace } from "./place.ts";
import { mayRedirect, originOf, servedBy } from "./redirects.ts";
import { say, suiteNameOf } from "./said.ts";
import { liveServices } from "./service-owners.ts";
import { settings } from "./settings.ts";
import { fromItsTab, SignInTabs } from "./sign-in-here.ts";
import { SignIns } from "./sign-in.ts";
import { atSite, isSite } from "./sites.ts";
import { findForStart, mayStart } from "./start-service.ts";
import { startWebSignIn } from "./web-sign-in.ts";
import type { WebStarted } from "./web-sign-in.ts";

// A script on another site asking for this page would be handed every account's name. A person
// following a link is a navigation; anything else from another site is refused.
const fromAnotherSite = (headers: Readonly<Record<string, string>>) =>
  headers["sec-fetch-site"] === "cross-site" &&
  headers["sec-fetch-mode"] !== "navigate";

export const homePageLive = implement(homePage, ({ headers }) =>
  Effect.gen(function* homePageHandler() {
    // Only through the http worker: called as a plain function, the headers mean nothing.
    const refused = yield* notThroughHttp;
    if (Option.isSome(refused)) {
      return refused.value;
    }
    const base = yield* publicUrl;
    if (fromAnotherSite(headers)) {
      return pages.failedPage(base, 403, "Open this page directly.");
    }
    const { public_url: configured } = yield* settings.get;
    // Only services whose worker runs: a description no worker serves is not offered.
    const known = yield* liveServices(yield* services.list);
    // The engine's settings, read once for the page, only when something proposes a delivery.
    // Settings that cannot be read count as all unknown, and are not read again per delivery.
    const read = known.some((service) => service.deliver !== undefined)
      ? yield* readSettings().pipe(
          Effect.orElseSucceed(() => ({
            entries: [],
            unreadable: ["(the engine's settings)"],
          }))
        )
      : undefined;
    const records = yield* publicAccounts();
    // Where each MCP server stands, from mcp-client itself; nothing when it is not running.
    const mcp = known.some((service) => service.auth.type === "mcp")
      ? yield* call(mcpServersList, {}).pipe(
          Effect.map(({ servers: listed }) => listed),
          Effect.orElseSucceed(() => [])
        )
      : [];
    // A vault's pick page is offered only while something on the engine answers for it.
    const vault =
      known.some((service) => takesOf(service) === "key") &&
      Option.isSome(yield* servedBy(vaultPickOffer.id));
    const suites = yield* Effect.forEach(
      suitesOf(known),
      Effect.fnUntraced(function* suiteView({ members, name, suite }) {
        const [first] = members;
        const needsSetUp =
          first !== undefined &&
          isOAuth(first) &&
          first.auth.client.type === "operator" &&
          !(yield* operatorSet(first));
        const view: pages.SuiteView = {
          accounts: records.filter((record) => record.service === suite),
          id: suite,
          name,
          needsSetUp,
          notYet: notYetOf(members),
          services: members.map((member) => ({
            connecting: member.connecting ?? {},
            id: member.id,
            name: member.name,
            ...(member.opt_in === true ? { optIn: true } : {}),
          })),
          ...(yield* deliveriesOf(members, read)),
          ...keyUserOf(first),
          ...(first?.site === undefined ? {} : { site: siteView(first.site) }),
          ...signInWithOf(first),
          takes: first === undefined ? ("sign_in" as const) : takesOf(first),
        };
        const mcpState = mcpStateOf(first, mcp);
        const withMcp = mcpState === undefined ? view : { ...view, mcpState };
        return vault ? { ...withMcp, vault: true } : withMcp;
      }),
      { concurrency: "unbounded" }
    );
    return pages.homePage(
      base,
      suites.toSorted((a, b) => a.name.localeCompare(b.name)),
      configured.trim() === "",
      (yield* allowPlace).base
    );
  })
);

/** The stock workers that read a sign-in of the suite, and whether a person allowed each. */
const deliveriesOf = Effect.fnUntraced(function* deliveriesOf(
  members: readonly Service[],
  read: SettingsRead | undefined
) {
  const states = yield* Effect.all(
    members.map((member) =>
      deliveryStates(member, read).pipe(
        Effect.map((each) =>
          each.map((state) => ({
            ...state,
            name: member.name,
            service: member.id,
          }))
        ),
        Effect.orElseSucceed(() => [])
      )
    )
  );
  const deliveries = states.flat();
  return deliveries.length === 0 ? {} : { deliveries };
});

const isLabel = Schema.is(AccountLabel);

/** For an Amazon device sign-in: whose account the button signs in with. */
const signInWithOf = (
  service: Service | undefined
): { readonly signInWith?: string } =>
  service !== undefined && isAmazon(service) ? { signInWith: "Amazon" } : {};

/** What the page calls the user a key goes with: an email for basic auth, a client id for a client. */
const keyUserOf = (
  service: Service | undefined
): { readonly keyUser?: string } => {
  if (service?.auth.type === "client_credentials") {
    return { keyUser: "The client's id" };
  }
  return service?.auth.type === "api_key" && service.auth.in === "basic"
    ? { keyUser: "The user it goes with, such as your email" }
    : {};
};

/** An MCP server's state in mcp-client, for the page. */
const mcpStateOf = (
  service: Service | undefined,
  listed: readonly { readonly name: string; readonly state: string }[]
): string | undefined => {
  if (service?.auth.type !== "mcp") {
    return undefined;
  }
  const { server } = service.auth;
  return listed.find((each) => each.name === server)?.state;
};

/** What the page asks for a service's site: its name, an example, and a region when it has one. */
const siteView = ({ example, name, region }: NonNullable<Service["site"]>) =>
  region === undefined ? { example, name } : { example, name, region };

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
      return pages.failedPage(base, 400, reason.text);
    }
    return existing?.status === "connected"
      ? pages.againPage(base, suiteName(service), account, query)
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
      return pages.failedPage(base, 400, fromSaid(started.failure).text);
    }
    return pages.failedPage(
      base,
      started.failure.kind === "store" ? 503 : 502,
      fromSaid(started.failure).text
    );
  }
  return webSignInPage(base, service, account, started.success);
});

/** What the person does once web-sessions has started a sign-in. */
const webSignInPage = (
  base: string,
  service: Service,
  account: string,
  started: WebStarted
) =>
  started.state === "connected"
    ? pages.donePage(
        base,
        `${suiteName(service)} is connected`,
        `It is signed in, saved as ${account}.`
      )
    : pages.donePage(
        base,
        `Finish signing in to ${suiteName(service)}`,
        "A private tab waits for you in iii's Browser app: sign in there and press Continue."
      );

/**
 * The start page without a name: the page asks for one, except for a renewal, which names the
 * account it renews and is refused rather than starting a new one.
 */
const withoutAccount = (
  base: string,
  service: Service,
  query: Readonly<Record<string, string>>
) =>
  query.again === "1"
    ? pages.failedPage(
        base,
        400,
        say("sign-in.renew-widens", { suite: suiteNameOf(service) }).text
      )
    : pages.redirect(signInUrl(base, service.id));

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
        base,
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
  "This sign-in starts from the Connections page in iii's console. Open it there and press Connect or Reconnect.";

/** What a link of a declared service's key on this page says. */
const KEY_IN_CONSOLE =
  "This key is given on the Connections page in iii's console. Open it there and paste the key.";

/** What an attempt's id that is not live says. */
const ATTEMPT_GONE =
  "This sign-in link has been used or has run out. Start again from the Connections page in iii's console.";

/** Resolve the service before showing a form, using a pending start or asking for a key. */
const forStart = Effect.fnUntraced(function* forStart(
  base: string,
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
      page: pages.failedPage(base, 409, found.failure.reason),
    };
  }
  return {
    reason: say("sign-in.unavailable"),
    page:
      attempt === "pending"
        ? pages.failedPage(base, 410, ATTEMPT_GONE)
        : pages.failedPage(
            base,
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
    return pages.failedPage(base, 410, ATTEMPT_GONE);
  }
  const found = yield* forStart(base, pending.value.service, "pending");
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
    return pages.attemptPage(
      base,
      suiteName(service),
      new URL(
        service.auth.type === "oauth2"
          ? service.auth.issuer
          : service.api.base_url
      ).origin,
      id,
      yield* keptElsewhereFor(service, account)
    );
  }
  // Used now, whatever follows: the same id never starts a second sign-in.
  if (Option.isNone(yield* attempts.take(id))) {
    return pages.failedPage(base, 410, ATTEMPT_GONE);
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
      // Replace only from the box on this page's own form, posted from it: never from a link.
      fromThisPage && query.replace === "1",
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
          base,
          error.said?.id === "connecting.not-yet" ? 409 : 502,
          error.reason
        );
      })
    )
  );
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
  const found = yield* forStart(base, query.service ?? "");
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
    query.service ?? "",
    query.account ?? "",
    false
  );
  if (tracked !== undefined) {
    yield* tracked.failed(found.reason ?? say("sign-in.unavailable"));
  }
  if ("page" in found) {
    return { page: found.page };
  }
  if (declared) {
    (yield* EvlogLogger).set({ connect: { refused: "declared_start" } });
    return { page: pages.failedPage(base, 403, START_IN_CONSOLE) };
  }
  // A stored managed service still starts only on Connections after its declaration goes away.
  return {
    page: pages.failedPage(
      base,
      400,
      `${found.service.name}'s accounts are added on the Connections page in iii's console.`
    ),
  };
});

export const startPageLive = implement(startPage, (request) =>
  Effect.gen(function* startPageHandler() {
    // Only through the http worker: called as a plain function, the headers mean nothing.
    const refused = yield* notThroughHttp;
    if (Option.isSome(refused)) {
      return refused.value;
    }
    const log = yield* EvlogLogger;
    const base = yield* publicUrl;
    const query = yield* formOf(request);
    // Only a POST of this page's own form, from its own address, starts what a link may not.
    const fromThisPage = postedHere(request, base);
    const start = yield* startOf(base, query, fromThisPage);
    if ("page" in start) {
      return start.page;
    }
    const { service } = start;
    // An MCP server is signed in to by mcp-client: its sign-in starts here all the same, and only
    // from this page's own form; a link is shown first.
    if (service.auth.type === "mcp") {
      return yield* mcpStart(base, service, service.auth, fromThisPage, query);
    }
    // Without a name there is nothing to sign in: the page asks for one.
    if (query.account === undefined) {
      return withoutAccount(base, service, query);
    }
    const account = pages.tidyName(query.account);
    log.set({ connect: { account, service: service.id } });
    if (!isLabel(account)) {
      return pages.failedPage(
        base,
        400,
        "That name cannot be used. Pick a short one made of letters and digits, such as work."
      );
    }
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
      return pages.failedPage(base, refusal.status, refusal.reason.text);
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
        false,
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
            return pages.failedPage(base, 409, error.reason);
          }
          // The retry is the same sign-in: a name the person gave stays theirs, and a renewal
          // stays one, so trying again never asks for more than the account has.
          return pages.failedPage(base, 502, error.reason, {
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
  })
);

/** How soon a callback that waits for its tab's browser asks again. */
const AGAIN_SECONDS = 2;

export const callbackPageLive = implement(
  callbackPage,
  ({ headers, query_params }) =>
    Effect.gen(function* callbackPageHandler() {
      // Only through the http worker: called as a plain function, the headers mean nothing.
      const refused = yield* notThroughHttp;
      if (Option.isSome(refused)) {
        return refused.value;
      }
      const log = yield* EvlogLogger;
      const base = yield* publicUrl;
      // A sign-in started in iii's browser finishes only from the tab connect opened for it; a
      // callback from anywhere else leaves the sign-in waiting for its own.
      const fromTab = yield* fromItsTab(query_params.state, headers);
      if (fromTab === "not_yet") {
        // The browser has not said which tab it opened yet: this page asks again by itself, and
        // the sign-in waits, not used up.
        log.set({ connect: { waiting: "tab" } });
        return pages.page(
          200,
          "Finishing the sign-in",
          `<h1>Finishing the sign-in</h1><p>${pages.escape(say("sign-in-here.finishing").text)}</p>`,
          { "cache-control": "no-store", refresh: String(AGAIN_SECONDS) }
        );
      }
      if (fromTab === "no") {
        // Said exactly as a sign-in connect does not know: nothing tells the two apart.
        log.set({ connect: { refused: "not_its_tab" } });
        return pages.failedPage(base, 400, say("sign-in.expired").text);
      }
      const finished = yield* (yield* SignIns)
        .finish(query_params)
        .pipe(Effect.result);
      // A sign-in started in iii's browser ends here either way: its tab closes once this page shows.
      const ended = yield* (yield* SignInTabs).release(query_params.state);
      if (finished._tag === "Failure") {
        // The reason is written for the person and may name them; the log gets the kind only.
        log.set({ connect: { refused: finished.failure.kind } });
        // The page waiting for a sign-in in iii's browser hears that it ended, and how, in a word.
        // Said with the tab it was in, so the page ends that attempt's wait and no other.
        if (Option.isSome(ended) && ended.value.tab !== undefined) {
          yield* raise(signInEnded, {
            account: ended.value.account,
            tab: ended.value.tab,
            outcome:
              finished.failure.kind === "declined" ? "declined" : "failed",
            service: ended.value.suite,
          }).pipe(
            Effect.tapError(() =>
              Effect.logWarning("the page was not told the sign-in ended")
            ),
            // Swallowed on purpose: the page's wait still ends at the sign-in's expiry.
            Effect.ignore
          );
        }
        // Only the page adds the public callback. A failure's phrase never carries an address.
        const { reason, said } = finished.failure;
        return pages.failedPage(
          base,
          400,
          said?.id === "sign-in.redirect-mismatch"
            ? `${reason} ${callbackUri(base)}`
            : reason
        );
      }
      // The same address again (a reload): it already finished, and nothing is done twice.
      if (finished.success.again === true) {
        log.set({ connect: { again: true } });
        return pages.donePage(
          base,
          "Already connected",
          say("sign-in-here.already-finished").text
        );
      }
      const { record, service, withheld } = finished.success;
      yield* deliverAll().pipe(Effect.ignore);
      log.set({ connect: { account: record.account, service: service.id } });
      return pages.connectedPage(
        base,
        suiteName(service),
        yield* publicAccount(record),
        withheld
      );
    })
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
        base,
        403,
        "Link a key from the accounts page itself."
      );
    }
    const query = yield* formOf(request);
    const found = yield* forStart(base, query.service ?? "");
    if ("page" in found) {
      return found.page;
    }
    const account = pages.tidyName(query.account ?? "");
    const secret = (query.secret ?? "").trim();
    if (!isLabel(account) || !isReference(secret)) {
      return pages.failedPage(
        base,
        400,
        "Give the account a short name made of letters and digits, and say where the key is kept, such as secret://TODOIST_KEY."
      );
    }
    const { service } = found;
    log.set({ connect: { account, service: service.id } });
    // A declared service's key ends in a copy: it is given only on connect's page in the console.
    if (yield* startsOnPageOnly(service)) {
      return pages.failedPage(base, 403, KEY_IN_CONSOLE);
    }
    return yield* link(
      {
        account,
        secret,
        service: service.id,
        ...siteField(query.site),
        ...userField(query.user),
      },
      { named: namedIn(query, account) }
    ).pipe(
      Effect.map((linked) =>
        pages.connectedPage(base, suiteName(service), linked, [], true, true)
      ),
      Effect.catchTags({
        SignInFailed: (failure) =>
          Effect.sync(() => {
            log.set({ connect: { refused: failure.kind } });
            return pages.failedPage(base, 400, failure.reason);
          }),
        UnknownService: () =>
          Effect.succeed(
            pages.failedPage(
              base,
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
          pages.donePage(base, "Connected", "The MCP server is signed in.")
        ),
        Effect.catch(() =>
          Effect.succeed(
            pages.failedPage(
              base,
              400,
              "mcp-client could not finish the sign-in."
            )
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
    const found = yield* forStart(base, query.service ?? "");
    if ("page" in found) {
      return found.page;
    }
    const failed = pages.failedPage(
      base,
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
              base,
              502,
              "The vault's pick page is not on this engine's own address, so you are not sent there."
            )
      ),
      Effect.catch(() => Effect.succeed(failed))
    );
  })
);
