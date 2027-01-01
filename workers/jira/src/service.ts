// How Jira signs people in and where its API lives. Jira is one service of the Atlassian suite:
// one Atlassian sign-in serves Jira, Confluence and Service Management, each turned on by itself.
import { atlassian } from "atlassian";
import { defineService } from "connect/service";

/**
 * What a person consents to. Classic scopes wherever Atlassian accepts them (the platform API);
 * Jira Software's boards, sprints and epics accept granular scopes only. Adding one later signs
 * every account in again. Left out: the DevOps scopes (builds, deployments, feature flags,
 * development and security information), which Atlassian grants to a provider app, not a person.
 */
export const SCOPES = [
  // Issues, comments, worklogs, attachments, links, watchers, votes, filters, dashboards.
  "read:jira-work",
  "write:jira-work",
  // People to assign, mention and share with.
  "read:jira-user",
  // A project's settings: details, components, versions, roles, features.
  "manage:jira-project",
  // What a Jira administrator changes: fields, workflows, schemes, projects. Atlassian grants it
  // to anyone and Jira checks the person's permission on each call.
  "manage:jira-configuration",
  // Webhooks an app registers for itself, the only webhooks an OAuth app may.
  "manage:jira-webhook",
  // Jira Software: boards, backlogs, sprints, epics, ranking, estimation.
  "read:board-scope:jira-software",
  "write:board-scope:jira-software",
  "read:board-scope.admin:jira-software",
  "write:board-scope.admin:jira-software",
  "delete:board-scope.admin:jira-software",
  "read:sprint:jira-software",
  "write:sprint:jira-software",
  "delete:sprint:jira-software",
  "read:epic:jira-software",
  "write:epic:jira-software",
  "read:issue:jira-software",
  "write:issue:jira-software",
  // The granular platform scopes Jira Software's reads ask for besides their own.
  "read:project:jira",
  "read:issue-details:jira",
  "read:jql:jira",
  // Which projects the person holds a permission in (jira::api::get-bulk-permissions).
  "read:permission:jira",
] as const;

const described = atlassian({
  about: "Read and change issues, boards and sprints",
  id: "jira",
  name: "Jira",
  scopes: SCOPES,
});

export const service = defineService({
  ...described,
  api: {
    ...described.api,
    // Atlassian takes an upload only with X-Atlassian-Token: no-check, its guard against forms
    // posted from other sites, and ignores it on every other request.
    headers: { "X-Atlassian-Token": "no-check" },
    // When Jira answered, by its own clock: what the event goes on from (jira-time.ts).
    pass_headers: ["date"],
  },
  // Jira lists the fields it objects to by their ids, each with a sentence of its own: the ids alone
  // reach whoever asked, so that "did not accept the request" says where to look.
  refused_fields: "/errors",
});
