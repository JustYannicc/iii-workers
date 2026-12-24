// What no approval of one call bounds, each with a full input: every one refuses, and sends nothing.
import * as admin from "../../src/contracts.ts";
import type { PlannedCase } from "./planned.ts";

export const neverCases: readonly PlannedCase[] = [
  { contract: admin.makeAdmin, input: { admin: true, user: "1001" } },
  { contract: admin.generateVerificationCodes, input: { user: "1001" } },
  { contract: admin.turnOffTwoStep, input: { user: "1001" } },
  { contract: admin.createDomain, input: { domain: "example.org" } },
  { contract: admin.deleteDomain, input: { domain: "example.org" } },
  {
    contract: admin.createDomainAlias,
    input: { alias: "example.net", parent: "example.com" },
  },
  { contract: admin.deleteDomainAlias, input: { alias: "example.net" } },
  {
    contract: admin.createRole,
    input: {
      name: "Helpdesk",
      privileges: [{ privilegeName: "USERS_RETRIEVE", serviceId: "s1" }],
    },
  },
  {
    contract: admin.updateRole,
    input: {
      description: "First line",
      privileges: [{ privilegeName: "USERS_RETRIEVE", serviceId: "s1" }],
      privileges_gone: [{ privilegeName: "USERS_UPDATE", serviceId: "s1" }],
      role: "9170",
    },
  },
  { contract: admin.deleteRole, input: { role: "9170" } },
  {
    contract: admin.createRoleAssignment,
    input: { assigned_to: "1001", role: "9170", scope: "CUSTOMER" },
  },
  { contract: admin.deleteRoleAssignment, input: { role_assignment: "777" } },
  {
    contract: admin.updateSchema,
    input: {
      display_name: "Staff",
      fields: [
        {
          fieldName: "desk",
          fieldType: "STRING",
          readAccessType: "ADMINS_AND_SELF",
        },
      ],
      fields_gone: ["number"],
      schema: "s1",
    },
  },
  { contract: admin.deleteSchema, input: { schema: "s1" } },
  {
    contract: admin.createTransfer,
    input: {
      applications: [
        {
          id: "55656082996",
          params: [{ key: "PRIVACY_LEVEL", value: ["SHARED"] }],
        },
      ],
      from: "1001",
      to: "1002",
    },
  },
  {
    contract: admin.setSignIn,
    input: {
      new_password: true,
      recoveryEmail: "ada@example.org",
      recoveryPhone: "+15555550100",
      user: "ada@example.com",
    },
  },
  {
    contract: admin.moveOrgUnit,
    input: { org_unit: "/Sales/EMEA", parent: "/" },
  },
  {
    contract: admin.deprovisionChromeOs,
    input: {
      deprovision_reason: "RETIRING_DEVICE",
      devices: [{ id: "d1", serial_number_now: "SN1" }],
    },
  },
  { contract: admin.takeOver, input: { command: "WIPE_USERS", device: "d1" } },
  {
    contract: admin.verifyDomain,
    input: { domain: "example.org", method: "DNS_CNAME" },
  },
  { contract: admin.updateRecovery, input: { enabled: false } },
  {
    contract: admin.updateChromePolicies,
    input: {
      org_unit_id: "id:03ph8a2z1",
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
  { contract: admin.startDataExport, input: {} },
  {
    contract: admin.startDataMigration,
    input: {
      data: ["mail"],
      from_date: "2025-01-01",
      server: "imap.example.org",
      source: "imap",
      users: [
        {
          from: "ada@example.org",
          to: "ada@example.com",
        },
      ],
    },
  },
  {
    contract: admin.updateSettings,
    input: {
      group: "sales@example.com",
      org_unit_id: "id:03ph8a2z1",
      type: "drive_and_docs.external_sharing",
      value: { externalSharingMode: "DISALLOWED" },
    },
  },
  {
    contract: admin.updateAppAccess,
    input: {
      access: "blocked",
      app: "123.apps.googleusercontent.com",
      org_unit_id: "id:03ph8a2z1",
    },
  },
];
