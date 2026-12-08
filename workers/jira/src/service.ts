// How Jira signs people in and where its API lives. Jira is one service of the Atlassian suite:
// one Atlassian sign-in serves Jira, Confluence and Service Management, each turned on by itself.
import { atlassian } from "atlassian";
import { defineService } from "signalbox-connect/service";

export const service = defineService(
  atlassian({
    id: "jira",
    name: "Jira",
    // Classic scopes: issues, comments, transitions and create metadata (jira-work), and the
    // people to assign or mention (jira-user). Adding one later signs every account in again.
    scopes: ["read:jira-work", "write:jira-work", "read:jira-user"],
  })
);
