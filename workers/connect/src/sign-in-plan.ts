// Resolve the account and requested services the same way for the confirmation and the sign-in.
import { createHash } from "node:crypto";

import { Effect, Option } from "effect";

import {
  accountsOf,
  boundOf,
  membersOf,
  movedSince,
  onOf,
  renewalWidens,
  signedInAt,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { safeAddress } from "./addresses.ts";
import { callbackUri } from "./callback.ts";
import { isOAuth } from "./contracts.ts";
import type { OAuthService } from "./contracts.ts";
import { BegunOnPage, closedSuite } from "./declared-gate.ts";
import { signInFailed } from "./failures.ts";
import { boundClient, clientServes, clientsOf } from "./oauth-clients.ts";
import { operatorAt } from "./oauth.ts";
import type { OAuth } from "./oauth.ts";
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

  return { asked, chosen, clientRef, existing, renew: renew === true, service };
});

/** Bind the person's confirmation to the actual grant and addresses, including a changed default account. */
export const reviewTab = Effect.fnUntraced(function* reviewTab(
  oauth: typeof OAuth.Service,
  plan: Effect.Success<ReturnType<typeof signInPlan>>,
  account: string,
  base: string
) {
  const { asked, chosen, clientRef, existing, service } = plan;
  const app = yield* operatorAt(service, { ref: clientRef });
  if (Option.isNone(app)) {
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
  const review = {
    account,
    address: address.origin,
    callback: callbackUri(base),
    client: app.value.name,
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
    services: asked.map((member) => member.name),
  };
  const confirm = createHash("sha256")
    .update(
      JSON.stringify([
        review,
        chosen,
        app.value.client_ref,
        app.value.client_id,
        existing?.account_id,
        endpoint,
        plan.renew,
        asked.map((member) => [
          member.id,
          boundOf(member),
          signedInAt(member),
          member.auth.scopes,
          member.auth.authorization_params,
        ]),
      ])
    )
    .digest("hex");
  return {
    publicReview: { ...review, confirm },
    path: address.pathname,
    ref: app.value.client_ref,
    id: app.value.client_id,
  };
});
