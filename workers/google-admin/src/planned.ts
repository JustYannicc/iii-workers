// What an administrator can do in the Admin console that no function does yet: the Admin SDK
// does not reach it. Each has its function already, under the name and with the input and output
// it will keep (src/planned/), so a caller's code does not change when its route lands. Until
// then it fails with NotOffered naming the planned route (another Google API, or the browser
// worker on admin.google.com) and sends nothing, so the gap is never silent.
import { Effect } from "effect";
import { EvlogLogger, implement, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { refusing } from "person-approval";

import { never } from "./asks.ts";
import { refusedLine } from "./lines/said.ts";
import {
  createSupportCase,
  describeCreateSupportCase,
  describeStartDataExport,
  describeStartDataMigration,
  describeUpdateGroupSettings,
  describeUpdateRecovery,
  describeVerifyDomain,
  listLicenses,
  listSubscriptions,
  startDataExport,
  startDataMigration,
  updateGroupSettings,
  updateRecovery,
  verifyDomain,
} from "./planned/account.ts";
import {
  describeUpdateChromePolicies,
  listChromeBrowsers,
  listEndpointDevices,
  updateChromePolicies,
} from "./planned/devices.ts";
import { NotOffered } from "./planned/refusal.ts";
import {
  describeUpdateAppAccess,
  describeUpdateSettings,
  listAccessLevels,
  listAlerts,
  listSamlApps,
  listSettings,
  listSsoProfiles,
  listVaultMatters,
  updateAppAccess,
  updateSettings,
} from "./planned/security.ts";
import { describing } from "./takes.ts";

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

/** The same for a write: `refusing` holds it to its refusal, and it asks nobody. */
const NOT_BUILT = {
  createSupportCase: {
    capability: "opening a support case with Google",
    route:
      "iii's browser worker on admin.google.com, signed in to the administrator's account in its profile",
  },
  updateGroupSettings: {
    capability:
      "a group's access settings: who can join, post and see members, and moderation",
    route:
      "Google's Groups Settings API (www.googleapis.com/groups/v1, scope apps.groups.settings), as a service of its own in connect",
  },
} as const;
const notBuilt = (which: keyof typeof NOT_BUILT) =>
  new NotOffered({ ...NOT_BUILT[which], why: "not_in_api" });

const plans = [
  refuse(
    listLicenses,
    "seeing which Workspace licences each user holds",
    "Google's Enterprise License Manager API (licensing.googleapis.com, scope apps.licensing), as a service of its own in connect"
  ),
  {
    ...NOT_BUILT.updateGroupSettings,
    contract: updateGroupSettings,
    handler: implement(
      updateGroupSettings,
      refusing(updateGroupSettings, () => notBuilt("updateGroupSettings"))
    ),
  },
  refuse(
    listSubscriptions,
    "the Workspace's subscriptions and billing (the Reseller API serves resellers only)",
    "iii's browser worker on admin.google.com, signed in to the administrator's account in its profile"
  ),
  {
    ...NOT_BUILT.createSupportCase,
    contract: createSupportCase,
    handler: implement(
      createSupportCase,
      refusing(createSupportCase, () => notBuilt("createSupportCase"))
    ),
  },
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
    listSsoProfiles,
    "single sign-on profiles and which org units or groups use them",
    "Google's Cloud Identity Inbound SSO API (cloudidentity.googleapis.com, scope cloud-identity.inboundsso.readonly), as a service of its own in connect"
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

/** Every planned function, refusing with its route, and what no approval of one call bounds. Nothing reaches connect. */
export const planned = serve(
  ...plans.map(({ handler }) => handler),
  implement(
    verifyDomain,
    refusing(verifyDomain, () => never(verifyDomain))
  ),
  implement(
    updateRecovery,
    refusing(updateRecovery, () => never(updateRecovery))
  ),
  implement(
    startDataExport,
    refusing(startDataExport, () => never(startDataExport))
  ),
  implement(
    startDataMigration,
    refusing(startDataMigration, () => never(startDataMigration))
  ),
  implement(
    updateChromePolicies,
    refusing(updateChromePolicies, () => never(updateChromePolicies))
  ),
  implement(
    updateSettings,
    refusing(updateSettings, () => never(updateSettings))
  ),
  implement(
    updateAppAccess,
    refusing(updateAppAccess, () => never(updateAppAccess))
  ),
  describing(
    describeCreateSupportCase,
    refusedLine("Open a support case with Google")
  ),
  describing(
    describeUpdateGroupSettings,
    refusedLine("Change who can join, read and write in a group")
  ),
  describing(
    describeVerifyDomain,
    refusedLine("Prove to Google that a domain is the organization's")
  ),
  describing(
    describeUpdateRecovery,
    refusedLine("Change how super administrators get back into their accounts")
  ),
  describing(describeStartDataExport, refusedLine("Copy out everybody's data")),
  describing(
    describeStartDataMigration,
    refusedLine("Write another provider's data into people's accounts")
  ),
  describing(
    describeUpdateChromePolicies,
    refusedLine("Change Chrome policies for an org unit")
  ),
  describing(
    describeUpdateSettings,
    refusedLine("Change a setting of the Workspace")
  ),
  describing(
    describeUpdateAppAccess,
    refusedLine("Change what an app may reach of everybody's data")
  )
);
