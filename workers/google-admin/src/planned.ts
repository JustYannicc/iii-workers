// What an administrator can do in the Admin console that no function does yet: the Admin SDK
// does not reach it. Each has its function already, under the name and with the input and output
// it will keep (src/planned/), so a caller's code does not change when its route lands. Until
// then it fails with NotOffered naming the planned route (another Google API, or the browser
// worker on admin.google.com) and sends nothing, so the gap is never silent.
import { Effect } from "effect";
import { EvlogLogger, implement, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  createSupportCase,
  listLicenses,
  listSubscriptions,
  startDataExport,
  startDataMigration,
  updateGroupSettings,
  updateRecovery,
  verifyDomain,
} from "./planned/account.ts";
import {
  listChromeBrowsers,
  listEndpointDevices,
  updateChromePolicies,
} from "./planned/devices.ts";
import { NotOffered } from "./planned/refusal.ts";
import {
  listAccessLevels,
  listAlerts,
  listSamlApps,
  listSettings,
  listSsoProfiles,
  listVaultMatters,
  updateAppAccess,
  updateSettings,
} from "./planned/security.ts";

export { NotOffered } from "./planned/refusal.ts";

const refuse = <I, O, E>(
  contract: FunctionSpec<I, O, E | NotOffered>,
  capability: string,
  route: string
) => ({
  capability,
  contract,
  handler: implement(contract, () =>
    Effect.gen(function* refused() {
      const log = yield* EvlogLogger;
      log.set({ directory: { planned: contract.id } });
      return yield* new NotOffered({ capability, route, why: "not_in_api" });
    })
  ),
  route,
});

const plans = [
  refuse(
    listLicenses,
    "seeing which Workspace licences each user holds",
    "Google's Enterprise License Manager API (licensing.googleapis.com, scope apps.licensing), as a service of its own in connect"
  ),
  refuse(
    updateGroupSettings,
    "a group's access settings: who can join, post and see members, and moderation",
    "Google's Groups Settings API (www.googleapis.com/groups/v1, scope apps.groups.settings), as a service of its own in connect"
  ),
  refuse(
    verifyDomain,
    "verifying that the Workspace owns a domain",
    "Google's Site Verification API (www.googleapis.com/siteVerification/v1, scope siteverification), as a service of its own in connect"
  ),
  refuse(
    listSubscriptions,
    "the Workspace's subscriptions and billing (the Reseller API serves resellers only)",
    "iii's browser worker on admin.google.com, signed in to the administrator's account in its profile"
  ),
  refuse(
    updateRecovery,
    "super admin account recovery settings",
    "iii's browser worker on admin.google.com, signed in to the administrator's account in its profile"
  ),
  refuse(
    createSupportCase,
    "opening a support case with Google",
    "iii's browser worker on admin.google.com, signed in to the administrator's account in its profile"
  ),
  refuse(
    updateChromePolicies,
    "Chrome policies for users, browsers and devices in an org unit",
    "Google's Chrome Policy API (chromepolicy.googleapis.com, scope chrome.management.policy), as a service of its own in connect"
  ),
  refuse(
    listChromeBrowsers,
    "the Chrome browsers the Workspace manages, which only the Directory API's v1.1beta1 has",
    "the Directory API's v1.1beta1 chromebrowsers on admin.googleapis.com, this service's own origin, once scope admin.directory.device.chromebrowsers.readonly is added here"
  ),
  refuse(
    listEndpointDevices,
    "company-owned devices, and Windows, Mac and Linux endpoints (Android and iOS: google-admin::mobile-devices::list)",
    "Google's Cloud Identity Devices API (cloudidentity.googleapis.com, scope cloud-identity.devices.readonly), as a service of its own in connect"
  ),
  refuse(
    listAlerts,
    "the security alert center's alerts",
    "Google's Alert Center API (alertcenter.googleapis.com, scope apps.alerts), as a service of its own in connect"
  ),
  refuse(
    startDataExport,
    "exporting the whole organization's data",
    "iii's browser worker on admin.google.com, signed in to the administrator's account in its profile"
  ),
  refuse(
    startDataMigration,
    "migrating mail, calendars and contacts in from another provider",
    "iii's browser worker on admin.google.com, signed in to the administrator's account in its profile"
  ),
  refuse(
    listVaultMatters,
    "Vault matters, holds and exports",
    "Google's Vault API (vault.googleapis.com, scope ediscovery.readonly), as a service of its own in connect"
  ),
  refuse(
    listSettings,
    "seeing security and app settings: two-step enforcement, password policy, Drive and Calendar sharing and more",
    "Google's Cloud Identity Policy API (cloudidentity.googleapis.com, scope cloud-identity.policies.readonly), as a service of its own in connect"
  ),
  refuse(
    updateSettings,
    "changing security and app settings, and Gmail routing, compliance and spam settings",
    "Google's Cloud Identity Policy API (cloudidentity.googleapis.com, scope cloud-identity.policies), as a service of its own in connect for the settings Google marks mutable (Drive and Docs sharing defaults, Meet, Chat, passkeys, DLP rules and more); iii's browser worker on admin.google.com, signed in to the administrator's account in its profile for the rest (Gmail, passwords, two-step verification, API controls)"
  ),
  refuse(
    listSsoProfiles,
    "single sign-on profiles and which org units or groups use them",
    "Google's Cloud Identity Inbound SSO API (cloudidentity.googleapis.com, scope cloud-identity.inboundsso.readonly), as a service of its own in connect"
  ),
  refuse(
    updateAppAccess,
    "controlling which third-party apps may reach the Workspace's data through OAuth",
    "iii's browser worker on admin.google.com, signed in to the administrator's account in its profile"
  ),
  refuse(
    listSamlApps,
    "the SAML apps the Workspace signs people in to",
    "iii's browser worker on admin.google.com, signed in to the administrator's account in its profile"
  ),
  refuse(
    listAccessLevels,
    "context-aware access levels",
    "Google's Access Context Manager API (accesscontextmanager.googleapis.com, scope cloud-platform), as a service of its own in connect"
  ),
];

/** Every planned contract, for tests and the live proof. */
export const plannedContracts = plans.map(({ contract }) => contract);

/** What each planned function refuses with: the README's table is checked against it. */
export const plannedRoutes = plans.map(({ capability, contract, route }) => ({
  capability,
  id: contract.id,
  readOnly: contract.readOnly === true,
  route,
}));

/** Every planned function, refusing with its route. Nothing reaches connect. */
export const planned = serve(...plans.map(({ handler }) => handler));
