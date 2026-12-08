// What an administrator can do in the Admin console that no function does yet: the Admin SDK
// does not reach it. Each has its function under the name it will keep, which refuses with
// NotOffered naming the planned route (another Google API, or the browser worker on
// admin.google.com), so the gap is never silent.
import { Effect, Schema } from "effect";
import { defineFunction, EvlogLogger, implement, serve } from "iii-effect";

import { account, reads, writes } from "./shared.ts";

/** The function's route is not built: Google's API lacks it, or connect cannot carry it yet. */
// The same shape as google-photos' and google-meet's NotOffered; here it is always not_in_api.
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  route: Schema.String,
  why: Schema.Literals(["not_in_api", "needs_connect"]),
}) {
  override get message() {
    return this.why === "not_in_api"
      ? `Google's API does not offer ${this.capability}; planned route: ${this.route}.`
      : `${this.capability} waits on connect: ${this.route}.`;
  }
}

const BROWSER =
  "iii's browser worker on admin.google.com, signed in to the administrator's account in its profile";

/** Another Google API: its own scope and base path, so a service of its own in connect. */
const api = (name: string, origin: string, scope: string) =>
  `Google's ${name} (${origin}, scope ${scope}), as a service of its own in connect`;

const contractOf = (id: string, capability: string, write: boolean) =>
  defineFunction({
    ...(write ? writes : reads),
    description: `Not built yet: ${capability}. Fails with NotOffered, which names the planned route.`,
    error: NotOffered,
    id,
    input: Schema.Struct({ account }),
    output: Schema.Struct({}),
  });

const plans: {
  readonly contract: ReturnType<typeof contractOf>;
  readonly refusal: NotOffered;
}[] = [];

const plan = (
  id: string,
  capability: string,
  { route = BROWSER, write = false }: { route?: string; write?: boolean } = {}
) => {
  const contract = contractOf(id, capability, write);
  plans.push({
    contract,
    refusal: new NotOffered({ capability, route, why: "not_in_api" }),
  });
  return contract;
};

export const listLicenses = plan(
  "google-admin::licenses::list",
  "seeing which Workspace licences each user holds",
  {
    route: api(
      "Enterprise License Manager API",
      "licensing.googleapis.com",
      "apps.licensing"
    ),
  }
);
export const updateGroupSettings = plan(
  "google-admin::groups::settings::update",
  "a group's access settings: who can join, post and see members, and moderation",
  {
    route: api(
      "Groups Settings API",
      "www.googleapis.com/groups/v1",
      "apps.groups.settings"
    ),
    write: true,
  }
);
export const verifyDomain = plan(
  "google-admin::domains::verify",
  "verifying that the Workspace owns a domain",
  {
    route: api(
      "Site Verification API",
      "www.googleapis.com/siteVerification/v1",
      "siteverification"
    ),
    write: true,
  }
);
export const listSubscriptions = plan(
  "google-admin::subscriptions::list",
  "the Workspace's subscriptions and billing (the Reseller API serves resellers only)"
);
export const updateRecovery = plan(
  "google-admin::recovery::update",
  "super admin account recovery settings",
  { write: true }
);
export const createSupportCase = plan(
  "google-admin::support::create",
  "opening a support case with Google",
  { write: true }
);
export const updateChromePolicies = plan(
  "google-admin::chrome-policies::update",
  "Chrome policies for users, browsers and devices in an org unit",
  {
    route: api(
      "Chrome Policy API",
      "chromepolicy.googleapis.com",
      "chrome.management.policy"
    ),
    write: true,
  }
);
export const listChromeBrowsers = plan(
  "google-admin::chrome-browsers::list",
  "the Chrome browsers the Workspace manages, which only the Directory API's v1.1beta1 has",
  {
    route:
      "the Directory API's v1.1beta1 chromebrowsers on admin.googleapis.com, this service's own origin, once scope admin.directory.device.chromebrowsers.readonly is added here",
  }
);
export const listEndpointDevices = plan(
  "google-admin::endpoint-devices::list",
  "company-owned devices, and Windows, Mac and Linux endpoints (Android and iOS: google-admin::mobile-devices::list)",
  {
    route: api(
      "Cloud Identity Devices API",
      "cloudidentity.googleapis.com",
      "cloud-identity.devices.readonly"
    ),
  }
);
export const listAlerts = plan(
  "google-admin::alerts::list",
  "the security alert center's alerts",
  {
    route: api("Alert Center API", "alertcenter.googleapis.com", "apps.alerts"),
  }
);
export const startDataExport = plan(
  "google-admin::data-export::start",
  "exporting the whole organization's data",
  { write: true }
);
export const startDataMigration = plan(
  "google-admin::data-migration::start",
  "migrating mail, calendars and contacts in from another provider",
  { write: true }
);
export const listVaultMatters = plan(
  "google-admin::vault::matters::list",
  "Vault matters, holds and exports",
  { route: api("Vault API", "vault.googleapis.com", "ediscovery.readonly") }
);
export const listSettings = plan(
  "google-admin::settings::list",
  "seeing security and app settings: two-step enforcement, password policy, Drive and Calendar sharing and more",
  {
    route: api(
      "Cloud Identity Policy API",
      "cloudidentity.googleapis.com",
      "cloud-identity.policies.readonly"
    ),
  }
);
export const updateSettings = plan(
  "google-admin::settings::update",
  "changing security and app settings, and Gmail routing, compliance and spam settings",
  {
    route: `${api("Cloud Identity Policy API", "cloudidentity.googleapis.com", "cloud-identity.policies")} for the settings Google marks mutable (Drive and Docs sharing defaults, Meet, Chat, passkeys, DLP rules and more); ${BROWSER} for the rest (Gmail, passwords, two-step verification, API controls)`,
    write: true,
  }
);
export const listSsoProfiles = plan(
  "google-admin::sso-profiles::list",
  "single sign-on profiles and which org units use them",
  {
    route: api(
      "Cloud Identity Inbound SSO API",
      "cloudidentity.googleapis.com",
      "cloud-identity.inboundsso.readonly"
    ),
  }
);
export const updateAppAccess = plan(
  "google-admin::app-access::update",
  "controlling which third-party apps may reach the Workspace's data, and SAML apps",
  { write: true }
);
export const listAccessLevels = plan(
  "google-admin::access-levels::list",
  "context-aware access levels",
  {
    route: api(
      "Access Context Manager API",
      "accesscontextmanager.googleapis.com",
      "cloud-platform"
    ),
  }
);

/** Every planned contract, for tests and the live proof. */
export const plannedContracts = plans.map(({ contract }) => contract);

/** What each planned function refuses with: the README's table is checked against it. */
export const plannedRoutes = plans.map(({ contract, refusal }) => ({
  capability: refusal.capability,
  id: contract.id,
  readOnly: contract.readOnly === true,
  route: refusal.route,
}));

/** Every planned function, refusing with its route. Nothing reaches connect. */
export const planned = serve(
  ...plans.map(({ contract, refusal }) =>
    implement(contract, () =>
      Effect.gen(function* refuse() {
        const log = yield* EvlogLogger;
        log.set({ directory: { planned: contract.id } });
        return yield* Effect.fail(refusal);
      })
    )
  )
);
