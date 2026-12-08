// An input for each function not built yet: the input it will take once its route is built,
// with every optional field filled in, so a broken field schema fails here.
import * as admin from "../../src/contracts.ts";

export interface PlannedCase {
  readonly contract: { readonly id: string };
  readonly input: object;
}

const page = { limit: 10, page_token: "p2" };
const OU = "id:03ph8a2z1";

export const plannedCases: readonly PlannedCase[] = [
  {
    contract: admin.listLicenses,
    input: {
      ...page,
      product_id: "Google-Apps",
      sku_id: "1010020027",
      user: "ada@example.com",
    },
  },
  {
    contract: admin.updateGroupSettings,
    input: {
      changes: {
        allowExternalMembers: "false",
        messageModerationLevel: "MODERATE_NONE",
        whoCanContactOwner: "ALL_MANAGERS_CAN_CONTACT",
        whoCanJoin: "INVITED_CAN_JOIN",
        whoCanPostMessage: "ALL_MEMBERS_CAN_POST",
        whoCanViewGroup: "ALL_MEMBERS_CAN_VIEW",
        whoCanViewMembership: "ALL_MANAGERS_CAN_VIEW",
      },
      group: "sales@example.com",
    },
  },
  {
    contract: admin.verifyDomain,
    input: { domain: "example.org", method: "DNS_CNAME" },
  },
  { contract: admin.listSubscriptions, input: {} },
  { contract: admin.updateRecovery, input: { enabled: false } },
  {
    contract: admin.createSupportCase,
    input: {
      description: "Mail to example.org bounces.",
      priority: "P3",
      product: "Gmail",
      subject: "Bounces",
    },
  },
  {
    contract: admin.updateChromePolicies,
    input: {
      org_unit_id: OU,
      policies: [
        {
          additional_target_keys: {
            app_id: "chrome:abcdefghijklmnopabcdefghijklmnop",
          },
          schema: "chrome.users.apps.InstallType",
          value: { appInstallType: "FORCED" },
        },
      ],
    },
  },
  {
    contract: admin.listChromeBrowsers,
    input: { ...page, org_unit: "/Sales", query: "os:mac" },
  },
  {
    contract: admin.listEndpointDevices,
    input: { ...page, filter: "type:windows" },
  },
  {
    contract: admin.listAlerts,
    input: {
      ...page,
      filter: 'type="Suspicious login"',
      order_by: "createTime desc",
    },
  },
  { contract: admin.startDataExport, input: {} },
  {
    contract: admin.startDataMigration,
    input: {
      credentials: "secret://MIGRATION_SOURCE",
      data: ["mail"],
      from_date: "2025-01-01",
      server: "imap.example.org",
      source: "imap",
      users: [
        {
          from: "ada@example.org",
          password: "secret://ADA_IMAP",
          to: "ada@example.com",
        },
      ],
    },
  },
  { contract: admin.listVaultMatters, input: { ...page, state: "OPEN" } },
  {
    contract: admin.listSettings,
    input: { ...page, type: "security.two_step_verification_enforcement" },
  },
  {
    contract: admin.updateSettings,
    input: {
      group: "sales@example.com",
      org_unit_id: OU,
      type: "drive_and_docs.external_sharing",
      value: { externalSharingMode: "DISALLOWED" },
    },
  },
  { contract: admin.listSsoProfiles, input: page },
  {
    contract: admin.updateAppAccess,
    input: {
      access: "blocked",
      app: "123.apps.googleusercontent.com",
      org_unit_id: OU,
    },
  },
  { contract: admin.listSamlApps, input: {} },
  {
    contract: admin.listAccessLevels,
    input: { ...page, policy: "1234567890" },
  },
];
