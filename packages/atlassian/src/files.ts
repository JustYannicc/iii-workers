// The endpoints of each product that answer with a file, by the path templates the functions use: a
// download of one is handed on as it came. One list for the sign-in and for the token.
const JIRA = "/ex/jira/{cloudId}";
const WIKI = "/ex/confluence/{cloudId}/wiki";

const downloads = (paths: readonly string[]) =>
  paths.map((path) => ({ method: "GET" as const, path }));

/** Jira's: an attachment and its thumbnail, and avatars. */
export const JIRA_FILES = downloads(
  [
    "attachment/content/{id}",
    "attachment/thumbnail/{id}",
    "universal_avatar/view/type/{type}",
    "universal_avatar/view/type/{type}/avatar/{id}",
    "universal_avatar/view/type/{type}/owner/{entityId}",
  ].map((path) => `${JIRA}/rest/api/3/${path}`)
);

/**
 * Service Management's: a request's attachment and its thumbnail, each as attachments.ts and as the
 * generated functions name them.
 */
export const DESK_FILES = downloads(
  [
    "{key}/attachment/{attachment_id}",
    "{issueIdOrKey}/attachment/{attachmentId}",
  ]
    .flatMap((file) => [file, `${file}/thumbnail`])
    .map((file) => `${JIRA}/rest/servicedeskapi/request/${file}`)
);

/** An Assets icon. */
export const ASSET_FILES = downloads([
  `${JIRA}/jsm/assets/workspace/{workspaceId}/v1/icon/{id}/icon.png`,
]);

/** The calendars of who is on call. */
export const ON_CALL_FILES = downloads([
  "/jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}.ics",
  "/jsm/ops/api/{cloudId}/v1/schedules/on-calls/{userIdentifier}.ics",
]);

/** Confluence's: an attachment's file, as attachments.ts and the generated functions name it, and its thumbnail. */
export const WIKI_FILES = downloads(
  [
    "rest/api/content/{container}/child/attachment/{id}/download",
    "rest/api/content/{id}/child/attachment/{attachmentId}/download",
    "api/v2/attachments/{id}/thumbnail/download",
  ].map((path) => `${WIKI}/${path}`)
);
