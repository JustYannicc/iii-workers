// Resolve the account and requested services the same way for the confirmation and the sign-in.
import { createHash } from "node:crypto";

import { Effect, Option } from "effect";

import {
  accountsOf,
  boundOf,
  membersOf,
  movedSince,
  onOf,
  services,
  renewalWidens,
  signedInAt,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { safeAddress } from "./addresses.ts";
import { appSuite, sharesApp } from "./apart.ts";
import { callbackUri } from "./callback.ts";
import { isOAuth } from "./contracts.ts";
import type { OAuthService } from "./contracts.ts";
import { BegunOnPage, closedSuite } from "./declared-gate.ts";
import { signInFailed } from "./failures.ts";
import { askedScopes } from "./grant.ts";
import { boundClient, clientServes, clientsOf } from "./oauth-clients.ts";
import type { Client } from "./oauth-clients.ts";
import { operatorAt } from "./oauth.ts";
import type { OAuth } from "./oauth.ts";
import { freeName } from "./own-label.ts";
import { movedAddress } from "./pages.ts";
import { ownPlace } from "./place.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";
import { atSite, siteOf } from "./sites.ts";
import { mayStart } from "./start-service.ts";

/** A fresh sign-in keeps the account's client while it serves the current address.
 * After a move the new address has its own default. An explicit choice never falls back. */
const clientToStart = Effect.fnUntraced(function* clientToStart(
  service: OAuthService,
  existing: AccountRecord | undefined,
  given: string | undefined
) {
  if (given !== undefined || existing === undefined) {
    return given;
  }
  const at = signedInAt(service);
  const bound = boundClient(yield* clientsOf(suiteOf(service)), existing, at);
  if (bound._tag === "missing") {
    return yield* signInFailed(
      "not_set_up",
      say("sign-in.bound-client-gone", { suite: suiteNameOf(service) })
    );
  }
  return bound._tag === "client" && clientServes(bound.client, at)
    ? bound.client.client_ref
    : undefined;
});

/** The services named that belong to other suites signing in through the same app, by suite. */
const laterOf = Effect.fnUntraced(function* laterOf(
  service: OAuthService,
  named: readonly string[]
) {
  const suite = suiteOf(service);
  const others: OAuthService[] = [];
  for (const member of yield* services.list) {
    const own = suiteOf(member);
    if (
      named.includes(member.id) &&
      own !== suite &&
      appSuite(own) === appSuite(suite) &&
      isOAuth(member) &&
      // The person confirms one address for every page of a press.
      signedInAt(member) === signedInAt(service) &&
      member.auth.authorization_endpoint ===
        service.auth.authorization_endpoint &&
      // iii's browser takes a press by its first service, and only where the provider checks PKCE.
      (member.auth.checks_pkce !== false || service.auth.checks_pkce === false)
    ) {
      yield* mayStart(member);
      others.push(member);
    }
  }
  return [
    ...Map.groupBy(
      others.toSorted((a, b) => a.id.localeCompare(b.id)),
      suiteOf
    ).values(),
  ];
});

export const signInPlan = Effect.fnUntraced(function* signInPlan(
  given: OAuthService,
  account: string,
  turnOn?: readonly string[],
  site?: string,
  renew?: boolean,
  givenClient?: string
) {
  // What the account has on stays on: a sign-in that asked for less would take it away.
  const suite = suiteOf(given);
  // A suite a declaration closed signs in only from connect's page, whichever of its
  // services this names, turns on or already has on: every path to an attempt meets this.
  if ((yield* closedSuite(suite)) !== undefined && !(yield* BegunOnPage)) {
    return yield* signInFailed(
      "not_set_up",
      say("declared.start-in-console", { service: nameOf(given) })
    );
  }
  const existing = (yield* accountsOf(suite)).find(
    (record) => record.account === account
  );
  const chosen = yield* siteOf(given, account, existing, site, yield* ownPlace);
  const service = atSite(given, chosen);
  // Only services explicitly requested must allow a start. A member already on
  // still needs its scopes in the replacement grant, even when it cannot start.
  const explicit = [service.id, ...(turnOn ?? [])];
  const wanted = new Set([
    ...explicit,
    ...Object.keys(existing === undefined ? {} : onOf(existing)),
  ]);
  const asked = [service];
  for (const member of yield* membersOf(suite)) {
    if (wanted.has(member.id) && isOAuth(member)) {
      if (explicit.includes(member.id)) {
        yield* mayStart(member);
      }
      if (member.id !== service.id) {
        asked.push(atSite(member, chosen));
      }
    }
  }
  if (renew === true && renewalWidens(existing, explicit)) {
    return yield* signInFailed(
      "not_set_up",
      say("sign-in.renew-widens", { suite: suiteNameOf(service) })
    );
  }
  const clientRef = yield* clientToStart(service, existing, givenClient);
  // Those of a suite kept apart from this one get a grant of their own, in the same press. A
  // renewal renews one grant.
  const later =
    renew === true || !sharesApp(suite)
      ? []
      : yield* laterOf(service, turnOn ?? []);

  return {
    later,
    asked,
    chosen,
    clientRef,
    existing,
    renew: renew === true,
    service,
  };
});

const describeTab = (
  plan: Effect.Success<ReturnType<typeof signInPlan>>,
  app: Client | undefined,
  account: string,
  callback: string,
  address: URL
) => {
  const { asked, chosen, existing, later, service } = plan;
  const all = [...asked, ...later.flat()];
  const review = {
    account,
    address: address.origin,
    callback,
    service: service.id,
    client: app?.name ?? "automatic registration",
    moves:
      existing === undefined
        ? []
        : asked
            .flatMap((member) => movedSince(member, existing))
            .map(({ name, from, to }) => ({
              name,
              from: movedAddress(from),
              to: movedAddress(to),
            })),
    services: all.map((member) => member.name),
  };
  const confirm = createHash("sha256")
    .update(
      JSON.stringify([
        review,
        chosen,
        app?.client_ref,
        app?.client_id,
        existing !== undefined,
        existing?.account_id,
        address.href,
        plan.renew,
        all.map((member) => [
          member.id,
          boundOf(member),
          signedInAt(member),
          askedScopes(member.auth),
          member.auth.authorization_params,
        ]),
      ])
    )
    .digest("hex");
  const confirmed = { ...review, confirm };
  return app === undefined
    ? { ...confirmed, registration: null }
    : {
        ...confirmed,
        registration: { id: app.client_id, ref: app.client_ref },
      };
};

/** The first click can confirm a fixed destination shown on the row. Listing does no discovery. */
export const firstSignIns = (
  members: readonly OAuthService[],
  app: Client,
  /** The names a new account cannot have, by suite: a sign-in refuses a confirmation of another. */
  taken: ReadonlyMap<string, readonly string[]>,
  redirectUri: string
) => {
  const first = members.flatMap((service) => {
    const { auth } = service;
    const address =
      auth.authorization_endpoint === undefined
        ? null
        : URL.parse(auth.authorization_endpoint);
    if (
      service.site !== undefined ||
      auth.token_endpoint === undefined ||
      address?.protocol !== "https:" ||
      address.origin !== URL.parse(auth.issuer)?.origin ||
      address.username !== "" ||
      address.password !== "" ||
      address.hash !== "" ||
      address.pathname.endsWith("/connect/start") ||
      !clientServes(app, signedInAt(service)) ||
      !safeAddress(redirectUri)
    ) {
      return [];
    }
    return [
      describeTab(
        {
          asked: [service],
          chosen: undefined,
          clientRef: app.client_ref,
          existing: undefined,
          later: [],
          renew: false,
          service,
        },
        app,
        freeName(taken.get(suiteOf(service)) ?? []),
        redirectUri,
        address
      ),
    ];
  });
  return first.length === 0 ? {} : { first_sign_ins: first };
};

/** Bind the person's confirmation to the actual grant and addresses, including a changed default account. */
export const reviewTab = Effect.fnUntraced(function* reviewTab(
  oauth: typeof OAuth.Service,
  plan: Effect.Success<ReturnType<typeof signInPlan>>,
  account: string,
  base: string
) {
  const { clientRef, service } = plan;
  const app = Option.getOrUndefined(
    yield* operatorAt(service, { ref: clientRef })
  );
  if (
    app === undefined &&
    (clientRef !== undefined || service.auth.client.type !== "dynamic")
  ) {
    return yield* signInFailed(
      "not_set_up",
      say("sign-in.client-not-set", { suite: suiteNameOf(service) })
    );
  }
  const endpoint = yield* oauth
    .authorizationEndpoint(service)
    .pipe(
      Effect.mapError(() =>
        signInFailed(
          "service",
          say("sign-in.not-reached", { suite: suiteNameOf(service) })
        )
      )
    );
  const address = endpoint === undefined ? null : URL.parse(endpoint);
  if (
    address === null ||
    !safeAddress(address.href) ||
    !safeAddress(base) ||
    address.username !== "" ||
    address.password !== "" ||
    address.hash !== "" ||
    address.pathname.endsWith("/connect/start")
  ) {
    return yield* signInFailed("not_set_up", say("sign-in.unavailable"));
  }
  const publicReview = describeTab(
    plan,
    app,
    account,
    callbackUri(base),
    address
  );
  return {
    publicReview,
    path: address.pathname,
    ref: app?.client_ref,
    id: app?.client_id,
  };
});
