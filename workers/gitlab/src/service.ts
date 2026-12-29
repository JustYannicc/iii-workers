// Whose token is used at GitLab and where its API lives: everything connect needs to offer
// "Connect GitLab". Every GitLab instance is its own site: gitlab.com, or one a company runs.
import { defineService, given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

/** Put what a call is about on its wide event, beside the account and status the kit adds. */
export const note = (
  fields: Readonly<Record<string, string | number | boolean | undefined>>
) =>
  Effect.gen(function* noteOnEvent() {
    const log = yield* EvlogLogger;
    log.set({ gitlab: given(fields) });
  });

/** Where GitLab's REST API lives under an instance's address. */
export const API = "/api/v4";

/** An endpoint pattern under the API, from a literal such as the variables of every project. */
const v4 = (endpointPath: string) => `${API}${endpointPath}`;

/**
 * The fields of GitLab's answers that hold a credential, and the endpoints whose answers hold
 * them. Connect blanks them there and nowhere else, so a field that only shares a name (a DORA
 * metric's value, a custom attribute's value, a key in a file) comes back as it is.
 */
export const WITHHELD = [
  // Wherever an answer carries one: an OAuth access token; the token that registers a runner, the
  // instance's or, in every list of projects and groups, theirs; and the one in an invitation, with
  // which whoever holds it joins.
  "access_token",
  "invite_token",
  "runners_registration_token",
  "runners_token",
  // CI/CD variables' values: a project's, a group's, the instance's, a pipeline's, a schedule's.
  ...[
    "/projects/*/variables",
    "/groups/*/variables",
    "/admin/ci/variables",
    "/projects/*/pipelines/*/variables",
    "/projects/*/pipeline_schedules",
  ].map((path) => ({ fields: ["value"], path: v4(path) })),
  // Tokens GitLab hands out: trigger, deploy, project, group, personal, impersonation and
  // service account tokens, cluster agent tokens, runner authentication tokens, and the
  // feature flags client's token.
  ...[
    "/projects/*/triggers",
    "/projects/*/deploy_tokens",
    "/groups/*/deploy_tokens",
    "/projects/*/access_tokens",
    "/groups/*/access_tokens",
    "/groups/*/manage",
    "/personal_access_tokens",
    "/user/personal_access_tokens",
    "/users/*/personal_access_tokens",
    "/users/*/impersonation_tokens",
    "/groups/*/service_accounts",
    "/projects/*/service_accounts",
    "/projects/*/cluster_agents/*/tokens",
    "/runners",
    "/user/runners",
    "/projects/*/runners",
    "/groups/*/runners",
    "/projects/*/feature_flags_client",
    // Short-lived tokens for Duo and code suggestions to reach their AI gateway.
    "/ai/duo_workflows/direct_access",
    "/code_suggestions/direct_access",
  ].map((path) => ({ fields: ["token"], path: v4(path) })),
  // OAuth applications' client secrets, the instance's, a group's and the account's own.
  ...["/applications", "/groups/*/applications", "/user/applications"].map(
    (path) => ({
      fields: ["secret"],
      path: v4(path),
    })
  ),
  // Integrations' credentials; GitLab blanks most itself, these are the names it uses.
  ...[
    "/projects/*/integrations",
    "/projects/*/services",
    "/groups/*/integrations",
  ].map((path) => ({
    fields: ["token", "password", "api_key", "api_token"],
    path: v4(path),
  })),
  // The instance's settings, for an admin: the keys and secrets of what it talks to.
  {
    fields: [
      "akismet_api_key",
      "recaptcha_private_key",
      "elasticsearch_password",
      "elasticsearch_aws_secret_access_key",
      "slack_app_secret",
      "slack_app_signing_secret",
      "slack_app_verification_token",
      "spam_check_api_key",
      "mailgun_signing_key",
      "external_auth_client_key",
      "external_auth_client_key_pass",
      "external_pipeline_validation_service_token",
      "error_tracking_access_token",
      "secret_detection_token_revocation_token",
      "cube_api_key",
      "jitsu_administrator_password",
      "product_analytics_configurator_connection_string",
      "eks_secret_access_key",
      "arkose_labs_private_api_key",
      "telesign_api_key",
      "static_objects_external_storage_auth_token",
      "secret_detection_service_auth_token",
    ],
    path: v4("/application/settings"),
  },
];

/**
 * The names GitLab takes an encoded slash in: a project or group by its full path, a branch, and a
 * file in a repository. It matches its routes with the slash still encoded.
 * https://docs.gitlab.com/api/rest/#encoding
 */
const SLASHED = ["project", "group", "ref", "path"];

/**
 * The downloads that answer with a file, by the templates requests.ts and its callers make: connect
 * hands each on as it came. The raw file of a repository is here for what Git LFS keeps.
 */
const FILES = [
  ...["/projects/{project}", "/groups/{group}"].flatMap((place) =>
    [
      "/avatar",
      "/export/download",
      "/uploads/{secret}/{filename}",
      "/uploads/{upload_id}",
    ].map((path) => `${place}${path}`)
  ),
  ...[
    "/jobs/artifacts/{ref}/download",
    "/jobs/artifacts/{ref}/raw/{path*}",
    "/jobs/{id}/artifacts",
    "/jobs/{id}/artifacts/{path*}",
    "/packages/generic/{name}/{version}/{path*}",
    "/packages/{package_id}/package_files/{file_id}/download",
    "/repository/archive.{format}",
    "/repository/files/{path}/raw",
  ].map((path) => `/projects/{project}${path}`),
].map((path) => ({
  method: "GET" as const,
  path: v4(path),
  slashes: SLASHED.filter((name) => path.includes(`{${name}}`)),
}));

export const pagingHeaders = ["x-next-page", "x-per-page"];
/** When GitLab answered, by its own clock: what the events go on from (service-time.ts). */
const ANSWERED = "date";

/** How GitLab is reached, where its API lives, and what connect withholds from its answers. */
export const service = defineService({
  api: {
    base_url: "https://{site}",
    files: FILES,
    // GitLab scales ratelimit-limit to a minute whatever the window, so what was used and what is left
    // make the whole. Which limit is in force, and is reported, changes from answer to answer.
    // https://docs.gitlab.com/administration/settings/user_and_ip_rate_limits/#response-headers
    limits: {
      headers: [
        {
          name: "requests",
          name_from: "ratelimit-name",
          remaining: "ratelimit-remaining",
          resets: "ratelimit-reset",
          used: "ratelimit-observed",
        },
      ],
    },
    pass_headers: [...pagingHeaders, ANSWERED],
    withhold: WITHHELD,
  },
  // A personal access token, sent as a bearer token. GitLab gives an app that registers itself only
  // the mcp scope, which does not reach the REST API, so signing in there would take an OAuth app
  // that somebody registers on every instance first. A token takes one form, filled in by the link.
  auth: {
    // GitLab says it of the token that asks: a day, at whose first moment (UTC) it stops.
    ends: { field: "expires_at", path: "/api/v4/personal_access_tokens/self" },
    // A new token for the old, which stops then. Only one the link below made is called iii.
    renews: {
      began: "created_at",
      ends: "expires_at",
      name: "iii",
      path: "/api/v4/personal_access_tokens/self/rotate",
      says: "/api/v4/personal_access_tokens/self",
    },
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  // The form on the account's own GitLab, with its name and scopes filled in. api is everything the
  // person can do, Git over HTTPS included. GitLab's form suggests an early end, and takes at most a
  // year unless the instance says otherwise.
  connecting: {
    plans_url: "https://about.gitlab.com/pricing/",
    key_from: {
      how: "Name and rights are filled in there. If no form shows, press the button for a new token. Pick the latest expiry date, finish it and paste the token here. Use it nowhere else: iii renews it before it ends, and the old one stops then.",
      url: "https://{site}/-/user_settings/personal_access_tokens?name=iii&scopes=api",
    },
    site_from: {
      how: "gitlab.com, or the address of your company's GitLab.",
    },
  },
  // A project is cloned over HTTPS with the token as the password, and this name beside it.
  // https://docs.gitlab.com/topics/git/clone/#clone-using-a-token
  git: { user: "oauth2" },
  identity: {
    email: "email",
    id: "id",
    name: "username",
    path: `${API}/user`,
  },
  site: {
    example: "gitlab.com",
    kind: "host",
    options: [{ label: "gitlab.com", value: "gitlab.com" }],
    name: "GitLab address",
  },
  id: "gitlab",
  name: "GitLab",
});
