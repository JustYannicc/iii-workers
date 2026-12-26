// How Confluence signs people in and where its API lives. Confluence is one service of the
// Atlassian suite: one Atlassian sign-in serves Jira, Confluence and Service Management.
import { atlassian } from "atlassian";
import { defineService } from "connect/service";

/**
 * The scopes a person consents to. Confluence's v2 API takes only granular scopes; v1 takes the
 * classic ones it names, and granular ones where it names no classic scope. Together they cover
 * what a person does in Confluence: spaces and their permissions, pages, blog posts, comments,
 * attachments, labels, versions, restrictions, watching, templates, search, people and groups to
 * share with, tasks, whiteboards, databases, folders and smart links. Left out, so Confluence's own list stays
 * under 50 with room for what a route needs later: what apps keep (custom content, app data on
 * people and files), site administration (audit log, changing groups, look and feel, space
 * roles and permission migrations), and four lookups: v2's user lookup (v1's answers it), who
 * watches a space, a permission check and a person's own page statuses. The generated functions
 * that need one refuse with NotOffered before sending (src/api.ts): Atlassian answers a token
 * without the scope with 401, which connect would take for a revoked sign-in. Adding a scope later
 * signs every account in again.
 */
export const SCOPES: readonly string[] = [
  // v2, granular.
  "read:page:confluence",
  "write:page:confluence",
  "delete:page:confluence",
  "read:space:confluence",
  "write:space:confluence",
  "read:space.permission:confluence",
  "write:space.permission:confluence",
  "read:comment:confluence",
  "write:comment:confluence",
  "delete:comment:confluence",
  "read:attachment:confluence",
  "delete:attachment:confluence",
  "read:content.metadata:confluence",
  "read:hierarchical-content:confluence",
  "read:task:confluence",
  "write:task:confluence",
  "read:whiteboard:confluence",
  "write:whiteboard:confluence",
  "delete:whiteboard:confluence",
  "read:database:confluence",
  "write:database:confluence",
  "delete:database:confluence",
  "read:folder:confluence",
  "write:folder:confluence",
  "delete:folder:confluence",
  "read:embed:confluence",
  "write:embed:confluence",
  "delete:embed:confluence",
  "read:label:confluence",
  // Classification levels to pick from, and who has access by email when inviting.
  "read:configuration:confluence",
  // v1, classic.
  "search:confluence",
  "read:confluence-content.summary",
  "read:confluence-content.all",
  "write:confluence-content",
  "write:confluence-file",
  "write:confluence-props",
  "read:confluence-space.summary",
  "write:confluence-space",
  "read:confluence-user",
  "read:confluence-groups",
  // v1, granular where it names no classic scope: an attachment's bytes, and people search.
  "readonly:content.attachment:confluence",
  "read:content-details:confluence",
];

/**
 * Asked for beside those, for accounts that sign in from now on: one signed in before goes on
 * working, and what needs one of these asks its person to sign in again. Atlassian's app has to
 * have every one of them: by Atlassian's guide a sign-in may only ask for scopes its app has.
 */
export const MORE_SCOPES: readonly string[] = [
  // Who can see or edit a slide deck, and changing it.
  "read:slide:confluence",
  "write:slide:confluence",
];

const description = atlassian({
  about: "Read, write and search pages",
  id: "confluence",
  name: "Confluence",
  more_scopes: MORE_SCOPES,
  scopes: SCOPES,
});

export const service = defineService({
  ...description,
  api: {
    ...description.api,
    // The downloads, by the templates their requests use (attachments.ts and the generated functions):
    // an attachment's file, and its thumbnail.
    files: [
      "/wiki/rest/api/content/{container}/child/attachment/{id}/download",
      "/wiki/rest/api/content/{id}/child/attachment/{attachmentId}/download",
      "/wiki/api/v2/attachments/{id}/thumbnail/download",
    ].map((path) => ({
      method: "GET" as const,
      path: `/ex/confluence/{cloudId}${path}`,
    })),
    // Atlassian refuses an upload without it (its guard against cross-site requests), and
    // ignores it on every other request. It is not a credential.
    headers: { "X-Atlassian-Token": "no-check" },
    // v1 answers a page's body with a mediaToken that reads the page's files without the
    // sign-in. It is a credential, so connect answers [withheld] in its place; the generated
    // functions let that field take any JSON (src/api.ts), so their answers still read.
    withhold: ["mediaToken"],
    // When Confluence answered, by its own clock: what the events go on from (confluence-time.ts).
    pass_headers: ["date"],
  },
});
