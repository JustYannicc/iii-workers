// The addresses of each service a tool may reach, and how. Anything that is not here is not sent:
// an address may hand out a key, charge the person, run code or start a deployment on a plain GET,
// and the vendors add new ones all the time. Add one only after reading what it answers and does.
//
// `*` is one part of an address, `**` one or more. Vercel's version (`/v9`, `/now`) is left out.
// A line that changes something is only ever sent for a command a person approved.
import type { ToolName } from "./contracts.ts";

const OPEN: Readonly<Record<ToolName, readonly string[]>> = {
  // Under /api/v4. Not here: variables, tokens, keys, hooks, runners, triggers, secure files,
  // Terraform state, settings and integrations; release downloads and artifacts, which lead on to
  // an address somebody else wrote; starting or retrying a job, which runs code; GraphQL, which can
  // rename any field.
  glab: [
    "GET /user",
    "GET /users",
    "GET /users/*",
    "GET /users/*/projects",
    "GET /version",
    "GET /metadata",
    "GET /events",
    "GET /todos",
    "GET /search",
    "GET /issues",
    "GET /merge_requests",
    "GET /namespaces",
    "GET /namespaces/*",
    "GET /groups",
    "GET /groups/*",
    "GET /groups/*/projects",
    "GET /groups/*/subgroups",
    "GET /groups/*/descendant_groups",
    "GET /groups/*/issues",
    "GET /groups/*/merge_requests",
    "GET /groups/*/labels",
    "GET /groups/*/milestones",
    "GET /groups/*/members",
    "GET /groups/*/members/all",
    "GET /groups/*/search",
    "GET /projects",
    "GET /projects/*",
    "GET /projects/*/events",
    "GET /projects/*/forks",
    "GET /projects/*/languages",
    "GET /projects/*/members",
    "GET /projects/*/members/all",
    "GET /projects/*/members/*",
    "GET /projects/*/users",
    "GET /projects/*/search",
    "GET /projects/*/issues",
    "GET /projects/*/issues/*",
    "GET /projects/*/issues/*/notes",
    "GET /projects/*/issues/*/discussions",
    "GET /projects/*/issues/*/links",
    "GET /projects/*/issues/*/related_merge_requests",
    "GET /projects/*/issues/*/closed_by",
    "GET /projects/*/issues/*/participants",
    "GET /projects/*/issues/*/time_stats",
    "GET /projects/*/merge_requests",
    // Not merge_ref: asked for, it writes a ref.
    "GET /projects/*/merge_requests/*",
    "GET /projects/*/merge_requests/*/notes",
    "GET /projects/*/merge_requests/*/discussions",
    "GET /projects/*/merge_requests/*/commits",
    "GET /projects/*/merge_requests/*/changes",
    "GET /projects/*/merge_requests/*/diffs",
    "GET /projects/*/merge_requests/*/raw_diffs",
    "GET /projects/*/merge_requests/*/versions",
    "GET /projects/*/merge_requests/*/versions/*",
    "GET /projects/*/merge_requests/*/pipelines",
    "GET /projects/*/merge_requests/*/approvals",
    "GET /projects/*/merge_requests/*/approval_state",
    "GET /projects/*/merge_requests/*/closes_issues",
    "GET /projects/*/merge_requests/*/related_issues",
    "GET /projects/*/merge_requests/*/participants",
    "GET /projects/*/merge_requests/*/reviewers",
    "GET /projects/*/merge_requests/*/time_stats",
    "GET /projects/*/pipelines",
    "GET /projects/*/pipelines/*",
    "GET /projects/*/pipelines/*/jobs",
    "GET /projects/*/pipelines/*/bridges",
    "GET /projects/*/pipelines/*/test_report",
    "GET /projects/*/jobs",
    "GET /projects/*/jobs/*",
    "GET /projects/*/jobs/*/trace",
    "GET /projects/*/labels",
    "GET /projects/*/labels/*",
    "GET /projects/*/milestones",
    "GET /projects/*/milestones/*",
    "GET /projects/*/releases",
    "GET /projects/*/releases/*",
    "GET /projects/*/environments",
    "GET /projects/*/deployments",
    "GET /projects/*/repository/tree",
    "GET /projects/*/repository/compare",
    "GET /projects/*/repository/contributors",
    "GET /projects/*/repository/branches",
    "GET /projects/*/repository/branches/*",
    "GET /projects/*/repository/tags",
    "GET /projects/*/repository/tags/*",
    "GET /projects/*/repository/commits",
    "GET /projects/*/repository/commits/**",
    "GET /projects/*/repository/files/*",
    "GET /projects/*/repository/files/*/raw",
    "POST /projects/*/issues",
    "PUT /projects/*/issues/*",
    "POST /projects/*/issues/*/notes",
    "POST /projects/*/issues/*/subscribe",
    "POST /projects/*/issues/*/unsubscribe",
    "POST /projects/*/merge_requests",
    "PUT /projects/*/merge_requests/*",
    "POST /projects/*/merge_requests/*/notes",
    "POST /projects/*/merge_requests/*/discussions",
    "PUT /projects/*/merge_requests/*/discussions/*",
    "POST /projects/*/merge_requests/*/approve",
    "POST /projects/*/merge_requests/*/unapprove",
    "PUT /projects/*/merge_requests/*/merge",
    "PUT /projects/*/merge_requests/*/rebase",
    "POST /projects/*/pipelines/*/cancel",
    "POST /projects/*/jobs/*/cancel",
    "POST /projects/*/labels",
    "PUT /projects/*/labels/*",
    "DELETE /projects/*/labels/*",
    "POST /projects/*/milestones",
    "PUT /projects/*/milestones/*",
    "POST /projects/*/releases",
    "PUT /projects/*/releases/*",
    "POST /projects/*/repository/branches",
    "POST /projects/*/repository/tags",
    "POST /projects/*/star",
    "POST /projects/*/unstar",
    "POST /projects/*/archive",
    "POST /projects/*/unarchive",
    "POST /todos/*/mark_as_done",
  ],
  // Not here: tokens, sign-ins, and changing the person's own profile, password included; and
  // adding a member to an organization, which it is charged for.
  npm: [
    "GET /*",
    "GET /-/ping",
    "GET /-/whoami",
    "GET /-/npm/v1/user",
    "GET /-/v1/search",
    "GET /-/package/*/dist-tags",
    "GET /-/package/*/access",
    "GET /-/package/*/visibility",
    "GET /-/package/*/collaborators",
    "GET /-/user/*/package",
    "GET /-/org/*/package",
    "GET /-/org/*/user",
    "GET /-/org/*/team",
    "GET /-/team/*/*/user",
    "GET /-/team/*/*/package",
    // A package's own page, written back with a version marked deprecated.
    "PUT /*",
    "PUT /-/package/*/dist-tags/*",
    "DELETE /-/package/*/dist-tags/*",
    "POST /-/package/*/access",
    "DELETE /-/org/*/user",
    "PUT /-/org/*/team",
    "DELETE /-/team/*/*",
    "PUT /-/team/*/*/user",
    "DELETE /-/team/*/*/user",
    "PUT /-/team/*/*/package",
    "DELETE /-/team/*/*/package",
  ],
  // Not here: passwords, roles, service tokens, webhooks, and whatever adds to the bill: a new
  // database, branch, keyspace or replica, a bigger cluster, a branch made production.
  pscale: [
    "GET /user",
    "GET /regions",
    "GET /organizations",
    "GET /organizations/*",
    "GET /organizations/*/regions",
    "GET /organizations/*/members",
    "GET /organizations/*/teams",
    "GET /organizations/*/audit-log",
    "GET /organizations/*/cluster-size-skus",
    "GET /organizations/*/databases",
    "GET /organizations/*/databases/*",
    "GET /organizations/*/databases/*/regions",
    "GET /organizations/*/databases/*/read-only-regions",
    "GET /organizations/*/databases/*/deploy-queue",
    "GET /organizations/*/databases/*/deploy-requests",
    "GET /organizations/*/databases/*/deploy-requests/**",
    "GET /organizations/*/databases/*/schema-recommendations",
    "GET /organizations/*/databases/*/schema-recommendations/*",
    "GET /organizations/*/databases/*/branches",
    "GET /organizations/*/databases/*/branches/*",
    "GET /organizations/*/databases/*/branches/*/diff",
    "GET /organizations/*/databases/*/branches/*/routing-rules",
    "GET /organizations/*/databases/*/branches/*/cluster-size-skus",
    "GET /organizations/*/databases/*/branches/*/schema",
    "GET /organizations/*/databases/*/branches/*/schema/lint",
    "GET /organizations/*/databases/*/branches/*/backups",
    "GET /organizations/*/databases/*/branches/*/backups/*",
    "GET /organizations/*/databases/*/branches/*/keyspaces",
    "GET /organizations/*/databases/*/branches/*/keyspaces/**",
    "GET /organizations/*/databases/*/branches/*/parameters",
    "GET /organizations/*/databases/*/branches/*/extensions",
    "GET /organizations/*/databases/*/branches/*/resizes",
    "GET /organizations/*/databases/*/branches/*/insights",
    "POST /organizations/*/databases/*/deploy-requests",
    "PATCH /organizations/*/databases/*/deploy-requests/*",
    "POST /organizations/*/databases/*/deploy-requests/*/reviews",
    "POST /organizations/*/databases/*/deploy-requests/*/deploy",
    "POST /organizations/*/databases/*/deploy-requests/*/cancel",
    "POST /organizations/*/databases/*/deploy-requests/*/apply-deploy",
    "POST /organizations/*/databases/*/deploy-requests/*/complete-deploy",
    "POST /organizations/*/databases/*/deploy-requests/*/revert",
    "POST /organizations/*/databases/*/deploy-requests/*/skip-revert",
    "PUT /organizations/*/databases/*/deploy-requests/*/auto-apply",
    "POST /organizations/*/databases/*/branches/*/safe-migrations",
    "DELETE /organizations/*/databases/*/branches/*/safe-migrations",
  ],
  // Not here: tokens, keys, drains, webhooks and deploy hooks; a new deployment or a sandbox, which
  // run code; one variable's value; a new
  // project, whose settings decide what it costs; purchases, renewals and a domain's transfer code; and
  // starting a project again that was paused, which may be for what it costs.
  vercel: [
    "GET /user",
    "GET /teams",
    "GET /teams/*",
    "GET /teams/*/members",
    "GET /projects",
    "GET /projects/*",
    "GET /projects/*/env",
    "GET /projects/*/domains",
    "GET /projects/*/domains/*",
    "GET /projects/*/custom-environments",
    "GET /projects/*/members",
    "GET /projects/*/promote/aliases",
    "GET /projects/*/rolling-release",
    "GET /deployments",
    "GET /deployments/*",
    "GET /deployments/*/events",
    "GET /deployments/*/aliases",
    "GET /deployments/*/checks",
    "GET /deployments/*/check-runs",
    "GET /deployments/*/builds",
    "GET /certs",
    "GET /aliases",
    "GET /aliases/*",
    "GET /domains",
    "GET /domains/*",
    "GET /domains/*/config",
    "GET /domains/*/project-domains",
    "GET /domains/*/records",
    "GET /domains/records/*",
    "GET /registrar/domains/*/price",
    "GET /registrar/domains/*/availability",
    "POST /projects/*/domains",
    "DELETE /projects/*/domains/*",
    "POST /projects/*/alias",
    "DELETE /projects/*/env/*",
    "POST /projects/*/promote/*",
    "POST /projects/*/rollback/*",
    "POST /projects/*/pause",
    "PATCH /deployments/*/cancel",
    "POST /deployments/*/aliases",
    "DELETE /aliases/*",
    "POST /domains/*/records",
    "PATCH /domains/records/*",
    "DELETE /domains/*/records/*",
  ],
};

interface Line {
  readonly method: string;
  readonly parts: readonly string[];
}

const lineOf = (line: string): Line => {
  const [method = "", path = ""] = line.split(" ");
  return { method, parts: path.slice(1).split("/") };
};

const LINES: Readonly<Record<ToolName, readonly Line[]>> = {
  glab: OPEN.glab.map(lineOf),
  npm: OPEN.npm.map(lineOf),
  pscale: OPEN.pscale.map(lineOf),
  vercel: OPEN.vercel.map(lineOf),
};

/**
 * Those that hand out a file, which the service may keep at another host. What any other address
 * answers is read, so it comes from the service itself.
 */
const FILES: Readonly<Partial<Record<ToolName, readonly Line[]>>> = {
  glab: [lineOf("GET /projects/*/repository/files/*/raw")],
};

const matches = (wanted: readonly string[], parts: readonly string[]) =>
  (wanted.at(-1) === "**"
    ? parts.length >= wanted.length
    : parts.length === wanted.length) &&
  wanted.every(
    (part, at) => part === "*" || part === "**" || part === parts[at]
  );

const isAmong = (
  lines: readonly Line[],
  method: string,
  parts: readonly string[]
) => lines.some((line) => line.method === method && matches(line.parts, parts));

/**
 * Whether a tool may send this: `parts` is the address under the service's API, each part decoded.
 * A part is compared as it is, so an address in other capitals or with an ending is not on the list.
 */
export const isOpen = (
  tool: ToolName,
  method: string,
  parts: readonly string[]
): boolean => isAmong(LINES[tool], method, parts);

/** Whether what this answers is a file, which may lie at another host. */
export const isFile = (
  tool: ToolName,
  method: string,
  parts: readonly string[]
): boolean => isAmong(FILES[tool] ?? [], method, parts);
