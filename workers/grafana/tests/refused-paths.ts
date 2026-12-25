// Every path grafana::api::get does not read, by why, whatever way a call comes to it: as the path it
// gives, or as the one Grafana redirects it to. reach.test.ts, api-reads.test.ts and redirects.test.ts
// go through them.

interface Refused {
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
}

/** They hand over a credential, or delete through a link: refused by grafana::api::get-through too. */
export const CREDENTIALS: readonly Refused[] = [
  { path: "/api/org/invites" },
  { path: "/api/org/%69nvites/" },
  { path: "/api/snapshots-delete/abc" },
  { path: "/api/snapshots/k/deletekey" },
  { path: "/api/snapshots/a%252Fb/deletekey" },
  { path: "/api/frontend/settings" },
  { path: "/api/frontend/settings/" },
  { path: "/api/%66rontend/settings" },
  { path: "/api/licensing/token" },
  { path: "/api/v1/ngalert/admin_config" },
  { path: "/api/user/auth-tokens" },
  { path: "/api/admin/users/3/auth-tokens" },
  { path: "/api/dashboard/snapshots" },
  { path: "/api/dashboards/public-dashboards" },
  { path: "/api/dashboards/uid/d1/public-dashboards" },
  { path: "/api/dashboards/uid/d1/public-config" },
  {
    path: "/apis/dashboardsnapshot.grafana.app/v0alpha1/namespaces/default/dashboardsnapshots",
  },
  {
    path: "/apis/dashboard.grafana.app/v0alpha1/namespaces/default/dashboardsnapshots/s1",
  },
  {
    path: "/apis/dashboard.grafana.app/v0alpha1/namespaces/default/snapshots",
  },
  {
    path: "/apis/dashboard.grafana.app/v0alpha1/namespaces/default/snapshots/k/deletekey",
  },
  // A line break in a part of the path hides nothing.
  {
    path: "/apis/dashboard.grafana.app/v0alpha1/namespaces/x%0A/snapshots/k/deletekey",
  },
  { path: "/api/teams/search", query: { decrypt: "true" } },
  {
    path: "/api/v1/provisioning/policies/export",
    query: { Decrypt: "true" },
  },
];

/** Contact points hold secrets: grafana::contact-points::list reads them without. */
export const POINTS = [
  "/api/alert-notifications",
  "/api/alertmanager/grafana/api/v2/status",
  "/api/alertmanager/grafana/config/api/v1/alerts",
  "/api/alertmanager/grafana/config/api/v1/receivers",
  "/api/alertmanager/grafana/config/history",
  "/api/alertmanager/am/config/api/v1/alerts",
  "/api/v1/notifications/receivers",
  "/api/v1/provisioning/contact-points",
  "/api/v1/provisioning/contact-points/export",
  "/api/v1/provisioning/Contact%2Dpoints",
  "/apis/notifications.alerting.grafana.app/v0alpha1/namespaces/default/receivers",
  "/apis/notifications.alerting.grafana.app/v0alpha1/namespaces/default/receivers/r1",
] as const;

/** Another system has a part in these answers, and they are known: grafana::api::get-through asks. */
export const KNOWN = [
  "/api/datasources/uid/pg/health",
  "/api/datasources/uid/pg/resources/api/v1/labels",
  "/api/datasources/uid/pg/resources/api/v1/label/__name__/values",
  "/api/datasources/uid/pg/resources/labels",
  "/api/datasources/pg/cache",
  "/api/alertmanager/pg/api/v2/silences",
  "/api/prometheus/pg/api/v1/rules",
  "/api/ruler/pg/api/v1/rules",
  "/api/ruler/pg/api/v1/rules/team%2Fa/slow",
  "/api/access-control/datasources/pg",
  "/api/v1/ngalert/alertmanagers",
  "/api/plugins/grafana-slo-app/resources/v1/slo",
] as const;

/** Another system answers these, or nobody here knows what they answer: refused by both. */
export const HANDED_ON = [
  "/api/datasources/proxy/uid/pg/api/v1/labels",
  "/api/datasources/proxy/uid/pg/",
  "/api/datasources/proxy/4/x",
  "/api/datasources/%70roxy/uid/pg/x",
  "/api/datasources/4/health",
  "/api/datasources/4/resources/x",
  "/api/datasources/uid/pg/resources",
  "/api/datasources/uid/pg/resources/api/v1/targets",
  "/api/datasources/uid/pg/resources/api/v1/status/config",
  "/api/datasources/uid/pg/resources/api/v1/label/a%2Fb/values",
  "/api/datasources/uid/pg/resources/config",
  "/api/datasources/uid/pg/health/more",
  "/apis/prometheus.datasource.grafana.app/v0alpha1/namespaces/default/datasources/pg/resource/x",
  "/api/plugins/some-app/resources/run",
  "/api/plugins/some-app/health",
  "/api/plugin-proxy/some-app/x",
  "/api/plugins/grafana-slo-app/resources/v1/settings",
  "/api/plugin-proxy/grafana-slo-app/v1/slo",
  "/api/gnet/plugins",
  "/api/admin/settings",
  "/api/alertmanager/pg/api/v2/receivers",
  "/apis/provisioning.grafana.app/v0alpha1/namespaces/default/repositories/r",
  "/api/snapshots/abc",
  "/api/something-new",
  "/api/annotations/mass-delete",
  "/api/user/quotas",
  // GETs that write or reach another server, from Grafana's description of its API and its routes.
  "/api/user/helpflags/clear",
  "/api/user/email/update",
  "/api/licensing/refresh-stats",
  "/api/admin/ldap/status",
  "/api/admin/ldap/ada",
  "/api/cloudmigration/token",
  "/api/reports/render/pdfs",
  "/api/plugins/some-app/metrics",
  "/apis/dashboard.grafana.app/v1/namespaces/default/dashboards/d1/proxy",
  "/apis/provisioning.grafana.app/v0alpha1/namespaces/default/repositories/r/test",
] as const;

/** No path of the API, or one that climbs out of what it seems to name: refused by every function. */
export const NO_PATHS = [
  "/login",
  "/api/../admin",
  "/apis/./x",
  "/api/%2e%2E/admin",
  "/api//org/invites",
  "/api/x/..%2Forg/invites",
  "/api/teams%2f..%2fdatasources%2fproxy%2fuid%2fpg%2fx",
  "/api/folders/%2e%2e%2fgnet",
  "/api/gnet%2f..%2fsnapshots-delete%2fabc",
] as const;

/** Writes to them would answer with a new credential: grafana::api::send sends none of them. */
export const MINTS = [
  "/api/serviceaccounts/7/tokens",
  "/api/serviceaccounts/7/tokens/",
  "/api/serviceaccounts/7/TOKENS",
  "/api/auth/keys",
  "/api/auth/%6beys",
  "/api/cloudmigration/token",
  "/apis/iam.grafana.app/v0alpha1/namespaces/default/serviceaccounts/sa/tokens",
  "/apis/iam.grafana.app/v0alpha1/namespaces/default/serviceaccounts/sa/tokens/x",
  "/apis/iam.grafana.app/v0alpha1/namespaces/default/serviceaccounts/sa/tokens%2Fx",
  "/apis/iam.grafana.app/v0alpha1/namespaces/default/serviceaccounts/sa%0A/tokens/x",
  "/apis/iam.grafana.app/v0alpha1/namespaces/default/serviceaccounts/sa/%74okens/%ff",
  "/api/org/invites",
] as const;
