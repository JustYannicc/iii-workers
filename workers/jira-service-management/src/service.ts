// How Jira Service Management signs people in and where its API lives. It is one service of the
// Atlassian suite: one Atlassian sign-in serves Jira, Confluence and Service Management.
import { atlassian } from "atlassian";
import { tables } from "atlassian/tables";
import { defineService } from "connect/service";

// The scopes the served functions name. Adding one later signs every account in again.
const SCOPES = [
  // Service Management's classic scopes: reading requests, request types, approvals, queues'
  // desks and the knowledge base; raising, commenting, transitioning, approving and sharing; and
  // managing customers and organisations.
  "read:servicedesk-request",
  "write:servicedesk-request",
  "manage:servicedesk-customer",
  // Queues and SLAs are read as Jira work.
  "read:jira-work",
  // A project admin's: deleting a request type and its properties.
  "manage:jira-project",
  // Granular scopes some operations name instead of a classic one: a desk's knowledge base,
  // creating request types, and a comment's attachments.
  "read:knowledgebase:jira-service-management",
  "read:requesttype:jira-service-management",
  "write:requesttype:jira-service-management",
  "read:request.attachment:jira-service-management",
  "read:request.comment:jira-service-management",
  "read:user:jira",
  // Assets: reading, creating, changing and deleting objects, and reading the schemas, object
  // types, attributes and statuses that describe them. Changing schemas, types, attributes and
  // imports is an Assets administrator's, in MORE_SCOPES.
  "read:cmdb-object:jira",
  "write:cmdb-object:jira",
  "delete:cmdb-object:jira",
  "read:cmdb-schema:jira",
  "read:cmdb-type:jira",
  "read:cmdb-attribute:jira",
  "read:cmdb-config:jira",
  // Operations: on-call schedules, rotations, overrides and teams (config), and alerts: reading,
  // and creating, acknowledging, closing and noting. Deleting either, and stakeholder
  // communications (status pages), are in MORE_SCOPES.
  "read:ops-config:jira-service-management",
  "write:ops-config:jira-service-management",
  "read:ops-alert:jira-service-management",
  "write:ops-alert:jira-service-management",
];

/**
 * Asked for beside those, for accounts that sign in from now on: one signed in before goes on
 * working, and what needs one of these asks its person to sign in again. Atlassian's app has to
 * have every one of them: by Atlassian's guide a sign-in may only ask for scopes its app has.
 */
export const MORE_SCOPES = [
  // What people are called: Jira's own scope, the one that answers a name for an account id.
  "read:jira-user",
  // Assets for its administrators: schemas, object types, attributes, statuses, icons, imports.
  "write:cmdb-schema:jira",
  "delete:cmdb-schema:jira",
  "write:cmdb-type:jira",
  "delete:cmdb-type:jira",
  "write:cmdb-attribute:jira",
  "delete:cmdb-attribute:jira",
  "write:cmdb-config:jira",
  "delete:cmdb-config:jira",
  "read:cmdb-icon:jira",
  "import:import-configuration:cmdb",
  // Operations: deleting configuration and alerts.
  "delete:ops-config:jira-service-management",
  "delete:ops-alert:jira-service-management",
  // Stakeholder communications: status pages, their incidents, and who is told.
  "read:stakeholder-comms.page:jira-service-management",
  "write:stakeholder-comms.page:jira-service-management",
  "delete:stakeholder-comms.page:jira-service-management",
  "read:stakeholder-comms.component:jira-service-management",
  "write:stakeholder-comms.component:jira-service-management",
  "read:stakeholder-comms.incident:jira-service-management",
  "write:stakeholder-comms.incident:jira-service-management",
  "read:stakeholder-comms.stakeholder:jira-service-management",
  "write:stakeholder-comms.stakeholder:jira-service-management",
  "delete:stakeholder-comms.stakeholder:jira-service-management",
  "read:stakeholder-comms.subscriber:jira-service-management",
  "write:stakeholder-comms.subscriber:jira-service-management",
  "delete:stakeholder-comms.subscriber:jira-service-management",
  "read:stakeholder-comms.assignment:jira-service-management",
];

/** The operation tables this worker serves: the REST API, Assets, and the Operations API. */
export const TABLES = [
  tables.jiraServiceManagement,
  tables.assets,
  tables.jiraServiceManagementOps,
];

/**
 * The scopes only Service Management asks for: a site Atlassian granted one of them on is a
 * Service Management site. Jira's scopes, which this service asks for too, do not mark one: a
 * site with Jira alone is not.
 */
export const IDENTIFYING = SCOPES.filter(
  (scope) =>
    scope.includes("servicedesk") || scope.endsWith(":jira-service-management")
);

const suite = atlassian({
  about: "Handle requests, queues, assets and alerts",
  id: "jira-service-management",
  more_scopes: MORE_SCOPES,
  name: "Jira Service Management",
  scopes: SCOPES,
});

/**
 * The credentials Service Management's answers carry. A name only credentials have is withheld
 * from every answer; a common one (`url`, `webhook`) only on the endpoints whose answers carry a
 * credential under it.
 */
export const WITHHELD = [
  // A JEC channel's API key, answered when a channel is created or read.
  "apiKey",
  // An Assets object's avatar comes with a media token that reads the file by itself.
  "mediaJwtToken",
  // An integration's or a sync's type-specific properties: a webhook's URL and headers, keys.
  "typeSpecificProperties",
  // Where a status page's subscribers are notified.
  "webhookEndpoint",
  // An alert attachment's temporary download URL, which reads the file by itself.
  { fields: ["url"], path: "/jsm/ops/api/*/v1/alerts/*/attachments" },
  // A status page's notification webhook.
  { fields: ["webhook"], path: "/jsm/ops/stakeholder-comms" },
] as const;

/**
 * The downloads, by the templates their requests use: a request's attachment and its thumbnail, each as
 * attachments.ts and as the generated functions name them, an Assets icon, and the calendars of who is on
 * call.
 */
const FILES = [
  ...[
    "{key}/attachment/{attachment_id}",
    "{issueIdOrKey}/attachment/{attachmentId}",
  ]
    .flatMap((file) => [file, `${file}/thumbnail`])
    .map((file) => `/ex/jira/{cloudId}/rest/servicedeskapi/request/${file}`),
  "/ex/jira/{cloudId}/jsm/assets/workspace/{workspaceId}/v1/icon/{id}/icon.png",
  "/jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}.ics",
  "/jsm/ops/api/{cloudId}/v1/schedules/on-calls/{userIdentifier}.ics",
].map((path) => ({ method: "GET" as const, path }));

export const service = defineService({
  ...suite,
  api: {
    ...suite.api,
    files: FILES,
    // Sent with every request; neither is a credential. Service Management's experimental calls
    // (customers, feedback, request types) answer only with X-ExperimentalApi: opt-in, and
    // Atlassian refuses an upload without X-Atlassian-Token: no-check. Both are ignored elsewhere.
    headers: { "X-Atlassian-Token": "no-check", "X-ExperimentalApi": "opt-in" },
    // What an answer hands out that works without the sign-in. connect answers [withheld] in its
    // place, so it never reaches a function or an agent.
    withhold: WITHHELD,
  },
});
