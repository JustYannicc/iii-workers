// An input for each function not built yet: the input it will take once its route is built,
// with every optional field filled in, so a broken field schema fails here.
import * as admin from "../../src/contracts.ts";
import type { Case } from "./case.ts";

export type PlannedCase = Pick<Case, "contract" | "input">;

const page = { limit: 10, page_token: "p2" };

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
  { contract: admin.listSubscriptions, input: {} },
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
  { contract: admin.listVaultMatters, input: { ...page, state: "OPEN" } },
  {
    contract: admin.listSettings,
    input: { ...page, type: "security.two_step_verification_enforcement" },
  },
  { contract: admin.listSsoProfiles, input: page },
  { contract: admin.listSamlApps, input: {} },
  {
    contract: admin.listAccessLevels,
    input: { ...page, policy: "1234567890" },
  },
];
