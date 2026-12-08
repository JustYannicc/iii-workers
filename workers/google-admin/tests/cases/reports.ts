// The Reports API and the Data Transfer API.
import * as admin from "../../src/contracts.ts";
import type { Case } from "./case.ts";

const R = "/admin/reports/v1";
const T = "/admin/datatransfer/v1";
const activity = {
  actor: { email: "ada@example.com", profileId: "1001" },
  events: [
    {
      name: "CHANGE_PASSWORD",
      parameters: [{ name: "USER_EMAIL", value: "bo@example.com" }],
      type: "USER_SETTINGS",
    },
  ],
  id: {
    applicationName: "admin",
    customerId: "C01abc",
    time: "2026-12-01T09:00:00.000Z",
    uniqueQualifier: "-1",
  },
  ipAddress: "192.0.2.1",
};
const usage = {
  date: "2026-12-01",
  entity: { customerId: "C01abc", type: "CUSTOMER" },
  parameters: [{ intValue: "12", name: "gmail:num_emails_sent" }],
};
const application = {
  id: "55656082996",
  name: "Drive and Docs",
  transferParams: [{ key: "PRIVACY_LEVEL", value: ["PRIVATE", "SHARED"] }],
};
const transfer = {
  applicationDataTransfers: [
    { applicationId: "55656082996", applicationTransferStatus: "pending" },
  ],
  id: "t1",
  newOwnerUserId: "1002",
  oldOwnerUserId: "1001",
  overallTransferStatusCode: "inProgress",
};

export const reports: readonly Case[] = [
  {
    answer: { items: [activity], nextPageToken: "a2" },
    contract: admin.listActivities,
    input: {
      application: "admin",
      event: "CHANGE_PASSWORD",
      start: "2026-12-01T00:00:00Z",
    },
    output: { activities: [activity], next_page_token: "a2" },
    sent: {
      method: "GET",
      path: `${R}/activity/users/all/applications/admin`,
      query: {
        eventName: "CHANGE_PASSWORD",
        startTime: "2026-12-01T00:00:00Z",
      },
    },
  },
  {
    answer: { usageReports: [usage] },
    contract: admin.customerUsage,
    input: { date: "2026-12-01", parameters: "gmail:num_emails_sent" },
    output: { next_page_token: null, reports: [usage], warnings: [] },
    sent: {
      method: "GET",
      path: `${R}/usage/dates/2026-12-01`,
      query: { parameters: "gmail:num_emails_sent" },
    },
  },
  {
    answer: {
      usageReports: [],
      warnings: [
        { code: "PARTIAL_DATA_AVAILABLE", message: "Data is partial" },
      ],
    },
    contract: admin.entityUsage,
    input: { date: "2026-12-01", entity_type: "gplus_communities" },
    output: {
      next_page_token: null,
      reports: [],
      warnings: [
        { code: "PARTIAL_DATA_AVAILABLE", message: "Data is partial" },
      ],
    },
    sent: {
      method: "GET",
      path: `${R}/usage/gplus_communities/all/dates/2026-12-01`,
    },
  },
  {
    answer: { usageReports: [usage] },
    contract: admin.userUsage,
    input: {
      date: "2026-12-01",
      groups: ["01abc", "id:02def"],
      org_unit_id: "03ph8a2z1",
      user: "ada@example.com",
    },
    output: { next_page_token: null, reports: [usage], warnings: [] },
    sent: {
      method: "GET",
      path: `${R}/usage/users/ada%40example.com/dates/2026-12-01`,
      query: { groupIdFilter: "id:01abc,id:02def", orgUnitID: "id:03ph8a2z1" },
    },
  },
  {
    answer: { applications: [application] },
    contract: admin.listApplications,
    input: {},
    output: { applications: [application], next_page_token: null },
    sent: { method: "GET", path: `${T}/applications` },
  },
  {
    answer: application,
    contract: admin.getApplication,
    input: { application: "55656082996" },
    output: application,
    sent: { method: "GET", path: `${T}/applications/55656082996` },
  },
  {
    answer: { dataTransfers: [transfer] },
    contract: admin.listTransfers,
    input: { from: "1001" },
    output: { next_page_token: null, transfers: [transfer] },
    sent: {
      method: "GET",
      path: `${T}/transfers`,
      query: { oldOwnerUserId: "1001" },
    },
  },
  {
    answer: transfer,
    contract: admin.getTransfer,
    input: { transfer: "t1" },
    output: transfer,
    sent: { method: "GET", path: `${T}/transfers/t1` },
  },
  {
    answer: transfer,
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
    output: transfer,
    sent: {
      body: {
        applicationDataTransfers: [
          {
            applicationId: "55656082996",
            applicationTransferParams: [
              { key: "PRIVACY_LEVEL", value: ["SHARED"] },
            ],
          },
        ],
        newOwnerUserId: "1002",
        oldOwnerUserId: "1001",
      },
      method: "POST",
      path: `${T}/transfers`,
    },
  },
];
