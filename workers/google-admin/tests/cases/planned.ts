// An input for each function not built yet, the input it will take once its route is built.
import * as admin from "../../src/contracts.ts";

export interface PlannedCase {
  readonly contract: { readonly id: string };
  readonly input: object;
}

export const plannedCases: readonly PlannedCase[] = [
  {
    contract: admin.listLicenses,
    input: { product_id: "Google-Apps", user: "ada@example.com" },
  },
  {
    contract: admin.updateGroupSettings,
    input: {
      changes: { whoCanJoin: "INVITED_CAN_JOIN" },
      group: "sales@example.com",
    },
  },
  { contract: admin.verifyDomain, input: { domain: "example.org" } },
  { contract: admin.listSubscriptions, input: {} },
  { contract: admin.updateRecovery, input: { enabled: false } },
  {
    contract: admin.createSupportCase,
    input: { description: "Mail to example.org bounces.", subject: "Bounces" },
  },
  {
    contract: admin.updateChromePolicies,
    input: {
      org_unit_id: "id:03ph8a2z1",
      policies: [
        {
          schema: "chrome.users.MaxConnectionsPerProxy",
          value: { maxConnectionsPerProxy: 32 },
        },
      ],
    },
  },
  { contract: admin.listChromeBrowsers, input: { org_unit: "/Sales" } },
  { contract: admin.listEndpointDevices, input: { limit: 10 } },
  { contract: admin.listAlerts, input: { filter: 'type="Suspicious login"' } },
  { contract: admin.startDataExport, input: {} },
  {
    contract: admin.startDataMigration,
    input: {
      credentials: "secret://MIGRATION_SOURCE",
      data: ["mail"],
      server: "imap.example.org",
      source: "imap",
      users: [{ from: "ada@example.org", to: "ada@example.com" }],
    },
  },
  { contract: admin.listVaultMatters, input: { state: "OPEN" } },
  {
    contract: admin.listSettings,
    input: { type: "security.two_step_verification_enforcement" },
  },
  {
    contract: admin.updateSettings,
    input: {
      org_unit_id: "id:03ph8a2z1",
      type: "drive_and_docs.external_sharing",
      value: { externalSharingMode: "DISALLOWED" },
    },
  },
  { contract: admin.listSsoProfiles, input: {} },
  {
    contract: admin.updateAppAccess,
    input: { access: "blocked", app: "123.apps.googleusercontent.com" },
  },
  { contract: admin.listAccessLevels, input: { policy: "1234567890" } },
];
