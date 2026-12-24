// Which GETs of Grafana's HTTP API only read what Grafana itself keeps. Many others Grafana passes on
// to a data source, a plugin or grafana.com, which decide what a GET does there; some write, hand out
// a credential or reach another server; and a Grafana may have paths this worker does not know. So
// this lists each path known to read, from Grafana's own routes
// (https://github.com/grafana/grafana/blob/main/pkg/api/api.go) and its description of its API
// (https://github.com/grafana/grafana/blob/main/public/api-merged.json); any other asks the person
// first. Data, and pure.

/** What stands for a part of a path: a number, an id of either kind, a uid, or any name. */
const PARTS = {
  "{id}": String.raw`(?:\d+|[A-Za-z0-9_-]{1,40})`,
  "{n}": String.raw`\d+`,
  "{uid}": "[A-Za-z0-9_-]{1,40}",
} as const;

const API = [
  "access-control/roles",
  "access-control/roles/{uid}",
  "access-control/roles/{uid}/assignments",
  "access-control/status",
  "access-control/teams/{id}/roles",
  "access-control/user/actions",
  "access-control/user/permissions",
  "access-control/users/permissions/search",
  "access-control/users/{id}/roles",
  "admin/stats",
  "alert-notifiers",
  // Grafana's own alerting: with a data source's uid in the place of grafana, it is that system's.
  // Its contact points come from grafana::contact-points::list.
  "alertmanager/grafana/api/v2/alerts",
  "alertmanager/grafana/api/v2/alerts/groups",
  "alertmanager/grafana/api/v2/silence/{uid}",
  "alertmanager/grafana/api/v2/silences",
  "annotations",
  "annotations/tags",
  "annotations/{n}",
  // Dashboards; sharing one and taking a snapshot are left to a person in Grafana.
  "dashboards/home",
  "dashboards/tags",
  "dashboards/uid/{uid}",
  "dashboards/uid/{uid}/permissions",
  "dashboards/uid/{uid}/versions",
  "dashboards/uid/{uid}/versions/{n}",
  // Data sources as Grafana lists them: never their health, resources or proxy.
  "datasources",
  "datasources/correlations",
  "datasources/id/{name}",
  "datasources/name/{name}",
  "datasources/uid/{uid}",
  "datasources/uid/{uid}/correlations",
  "datasources/uid/{uid}/correlations/{uid}",
  "datasources/{n}",
  "folders",
  "folders/id/{n}",
  "folders/{uid}",
  "folders/{uid}/counts",
  "folders/{uid}/permissions",
  "health",
  "library-elements",
  "library-elements/name/{name}",
  "library-elements/{uid}",
  "library-elements/{uid}/connections",
  "licensing/check",
  "licensing/custom-permissions",
  "live/list",
  "org",
  "org/preferences",
  "org/quotas",
  "org/users",
  "org/users/lookup",
  "org/users/search",
  "orgs",
  "orgs/name/{name}",
  "orgs/{n}",
  "orgs/{n}/quotas",
  "orgs/{n}/users",
  "orgs/{n}/users/search",
  "playlists",
  "playlists/{uid}",
  "playlists/{uid}/items",
  "plugins",
  "plugins/errors",
  "plugins/{uid}/dashboards",
  "plugins/{uid}/markdown/{uid}",
  "plugins/{uid}/settings",
  "prometheus/grafana/api/v1/alerts",
  "prometheus/grafana/api/v1/rules",
  "query-history",
  "recording-rules",
  "reports",
  "reports/dashboards/{uid}",
  "reports/settings",
  "reports/{n}",
  "ruler/grafana/api/v1/export/rules",
  "ruler/grafana/api/v1/rule/{uid}",
  "ruler/grafana/api/v1/rule/{uid}/versions",
  "ruler/grafana/api/v1/rules",
  "ruler/grafana/api/v1/rules/{name}",
  "ruler/grafana/api/v1/rules/{name}/{name}",
  "search",
  "search/sorting",
  "serviceaccounts/search",
  "serviceaccounts/{id}",
  // Each token's name and dates; Grafana answers its value only once, when it is made.
  "serviceaccounts/{id}/tokens",
  "teams/search",
  "teams/{id}",
  "teams/{id}/groups",
  "teams/{id}/groups/search",
  "teams/{id}/members",
  "teams/{id}/preferences",
  "user",
  "user/orgs",
  "user/preferences",
  "user/teams",
  "users",
  "users/lookup",
  "users/search",
  "users/{id}",
  "users/{id}/orgs",
  "users/{id}/teams",
  "v1/provisioning/alert-rules",
  "v1/provisioning/alert-rules/export",
  "v1/provisioning/alert-rules/{uid}",
  "v1/provisioning/alert-rules/{uid}/export",
  "v1/provisioning/folder/{uid}/rule-groups/{name}",
  "v1/provisioning/mute-timings",
  "v1/provisioning/mute-timings/export",
  "v1/provisioning/mute-timings/{name}",
  "v1/provisioning/policies",
  "v1/provisioning/policies/export",
  "v1/provisioning/templates",
  "v1/provisioning/templates/{name}",
  "v1/rules/history",
] as const;

/** The newer API's groups that hold Grafana's own things, and which of them each keeps. */
const GROUPS = {
  annotation: ["annotations"],
  dashboard: ["dashboards", "librarypanels"],
  folder: ["folders"],
  "notifications.alerting": ["routingtrees", "templategroups", "timeintervals"],
  playlist: ["playlists"],
  preferences: ["preferences", "stars"],
  "rules.alerting": ["alertrules", "recordingrules"],
} as const;

const escaped = (text: string) => text.replaceAll(/[.]/gu, String.raw`\.`);
/** A listed path as a pattern; a name is one part of the path as written, and may hold a / decoded. */
const patternsOf = (name: string) => [
  ...API.map((path) => {
    let pattern = path.replaceAll("{name}", name);
    for (const [part, holds] of Object.entries(PARTS)) {
      pattern = pattern.replaceAll(part, holds);
    }
    return new RegExp(`^/api/${pattern}$`, "u");
  }),
  /^\/apis$/u,
  ...Object.entries(GROUPS).map(
    ([group, kinds]) =>
      new RegExp(
        String.raw`^/apis/${escaped(group)}\.grafana\.app(?:/v\d+(?:(?:alpha|beta)\d+)?(?:/namespaces/[a-z0-9-]+/(?:${kinds.join("|")})(?:/[A-Za-z0-9._-]+)?)?)?$`,
        "u"
      )
  ),
];
const AS_WRITTEN = patternsOf("[^/]+");
const AS_DECODED = patternsOf(".+");

/** A path as Grafana's router may read it: decoded, in lowercase; empty for a broken `%`. */
export const decoded = (path: string) => {
  let text = "";
  try {
    text = decodeURIComponent(path).toLowerCase();
  } catch {
    // A % that begins no character: no path anybody knows.
  }
  return text;
};

const isIn = (patterns: readonly RegExp[], path: string) => {
  const plain = path.replace(/\/+$/u, "");
  return patterns.some((pattern) => pattern.test(plain));
};

/**
 * Whether a path climbs or skips once it is decoded: an encoded slash hides `..` from a look at the
 * path as it is written, and a router may follow it out of what was looked at.
 */
export const climbs = (path: string) =>
  decoded(path)
    .replace(/\/+$/u, "")
    .split("/")
    .slice(1)
    .some((part) => part === "" || part === "." || part === "..");

/** Whether a GET of this path only reads what Grafana keeps, however its router reads the path. */
export const isOwnRead = (path: string) =>
  !climbs(path) && isIn(AS_WRITTEN, path) && isIn(AS_DECODED, decoded(path));

/** A data source as a path names it: by its uid, or by the number older paths use. */
export interface DatasourceIn {
  readonly by: "number" | "uid";
  readonly id: string;
}

const DATASOURCE = [
  { by: "uid", pattern: /^\/api\/datasources\/(?<id>[^/]+)\/cache(?:\/|$)/u },
  { by: "uid", pattern: /^\/api\/datasources\/(?:proxy\/)?uid\/(?<id>[^/]+)/u },
  {
    by: "number",
    pattern: /^\/api\/datasources\/(?:proxy\/)?(?<id>\d+)(?:\/|$)/u,
  },
  {
    by: "uid",
    pattern:
      /^\/api\/(?:alertmanager|prometheus|ruler)\/(?!grafana(?:\/|$))(?<id>[^/]+)/u,
  },
] as const;

/** The data source a path goes through; undefined for none. */
export const datasourceIn = (path: string): DatasourceIn | undefined => {
  for (const { by, pattern } of DATASOURCE) {
    const id = pattern.exec(path)?.groups?.id;
    if (id !== undefined) {
      return { by, id };
    }
  }
  return undefined;
};

/**
 * Whether a path names a data source by digits where one Grafana reads a uid and another its number,
 * so that nobody can tell which data source is meant.
 */
export const isEitherWay = (path: string) =>
  /^\/api\/(?:(?:alertmanager|prometheus|ruler)\/\d+(?:\/|$)|datasources\/\d+\/cache(?:\/|$))/u.test(
    path
  );

/**
 * Whether a path goes to a data source it does not name plainly: Grafana reads `+12` as number 12, and
 * its newer API has a group of its own for each kind of data source.
 */
export const isUnnamed = (path: string) =>
  /^\/apis\/(?:[^/]+\.)?datasource\.grafana\.app(?:\/|$)/u.test(path) ||
  /^\/api\/datasources\/proxy\/(?!uid\/|\d+(?:\/|$))/u.test(path) ||
  /^\/api\/datasources\/(?!proxy\/|correlations(?:\/|$)|(?:id|name|uid)\/|\d+(?:\/|$)|[^/]+\/cache(?:\/|$))./su.test(
    path
  );
