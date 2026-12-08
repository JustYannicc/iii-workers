// The functions whose route is not built yet: each fails with NotOffered naming its route, and
// sends nothing to Zendesk. When a route lands, its function's handler moves out of this file.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { NotOffered } from "./not-offered.ts";
import {
  changePassword,
  createApiToken,
  createOAuthClient,
  getBilling,
  getReport,
  listConversations,
  placeCall,
  replyToConversation,
  readApp,
  renewOAuthClientSecret,
  setUpTwoFactor,
  storeWebhookSecret,
  ticketViewers,
} from "./planned-contracts.ts";

const SECRET_STORE =
  "connect putting a credential from Zendesk's answer straight into the secret store, returning only secret://NAME, so it never passes through a function";

const refuse = (capability: string, why: NotOffered["why"], route: string) =>
  Effect.gen(function* refuseIt() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { not_offered: capability, why } });
    return yield* new NotOffered({ capability, route, why });
  });

export const plannedLive = [
  implement(getReport, () =>
    refuse(
      "Explore reports",
      "not_in_api",
      "the stock browser worker opening the dashboard in Explore as the person and reading its tables, or an Explore scheduled export by email read through the email worker"
    )
  ),
  implement(getBilling, () =>
    refuse(
      "the plan and billing",
      "not_in_api",
      "the stock browser worker reading Admin Center's Account → Billing page as the person"
    )
  ),
  implement(listConversations, () =>
    refuse(
      "messaging and live chat conversations",
      "other_api",
      "Zendesk's Sunshine Conversations API, at its own host with its own app key, connected as a second service on connect"
    )
  ),
  implement(replyToConversation, () =>
    refuse(
      "answering a messaging or live chat conversation",
      "other_api",
      "Zendesk's Sunshine Conversations API, at its own host with its own app key, connected as a second service on connect"
    )
  ),
  implement(ticketViewers, () =>
    refuse(
      "who else has a ticket open",
      "not_in_api",
      "the stock browser worker reading the collision notice on the ticket's page in the agent workspace"
    )
  ),
  implement(readApp, () =>
    refuse(
      "Marketplace apps in the ticket sidebar",
      "not_in_api",
      "the stock browser worker reading the app's panel beside the ticket in the agent workspace; an app with an API of its own is better reached as its own service"
    )
  ),
  implement(placeCall, () =>
    refuse(
      "placing or answering a Talk call",
      "not_possible",
      "a call is audio in the person's browser or phone; Talk's call logs and availability are zendesk::api::read under /api/v2/channels/voice"
    )
  ),
  implement(setUpTwoFactor, () =>
    refuse(
      "setting up two-factor sign-in",
      "not_possible",
      "Zendesk proves the second factor with the person's own device, on its own sign-in pages; whether it is on is two_factor_auth_enabled in zendesk::api::read /api/v2/users/me.json"
    )
  ),
  implement(changePassword, () =>
    refuse(
      "changing the password",
      "needs_connect",
      "connect reading the new password from the secret store into the request body itself (PUT /api/v2/users/me/password), so it never passes through a function"
    )
  ),
  implement(createApiToken, () =>
    refuse(
      "creating an API token",
      "not_possible",
      "Zendesk stopped creating API tokens on 2026-10-27 and turns every remaining one off on 2027-04-30; an OAuth client does what a token did (zendesk::oauth-clients::create)"
    )
  ),
  implement(createOAuthClient, () =>
    refuse("creating an OAuth client", "needs_connect", SECRET_STORE)
  ),
  implement(renewOAuthClientSecret, () =>
    refuse("a new OAuth client secret", "needs_connect", SECRET_STORE)
  ),
  implement(storeWebhookSecret, () =>
    refuse("a webhook's signing secret", "needs_connect", SECRET_STORE)
  ),
] as const;
