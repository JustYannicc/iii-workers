---
name: grafana
description: >-
  Does what a person does in their Grafana, a Grafana Cloud stack or one they run themselves: finds dashboards and the queries behind their panels, draws them, runs PromQL or LogQL (and, with approval, any query) against its data sources, lists alert rules and the alerts firing now, reads and writes annotations and silences, and reaches any other endpoint of Grafana's API. Use it when someone asks what their services are doing, what is alerting, or why a graph looks the way it does, or wants something changed in Grafana.
---

# grafana

This worker turns a Grafana into functions. Each one acts as one Grafana that a person connected through the `connect` worker by giving its address (such as `your-stack.grafana.net`) and picking a service account token from the secret store; the worker itself holds no token. A person can connect several Grafanas and give each a name, such as `prod` and `staging`. Every function takes that name as `account`, and uses the default one when it is left out. What a function may see is what the token's service account may see in Grafana.

Reach for it to answer questions about running services from their own dashboards and data: start from a dashboard to learn which queries people already trust, then run them, or run a fresh PromQL or LogQL query against a data source. It reads Grafana's own alerting (Grafana-managed rules and its built-in Alertmanager), not a separate Prometheus Alertmanager.

It needs `connect` running on the same engine and at least one connected Grafana.

## When to Use

- Someone asks what is alerting or broken right now: `grafana::alerts::list`, then `grafana::alert-rules::list` for rules that are pending or erroring.
- Someone asks why an alert fires: `grafana::alert-rules::get` for its queries, then `grafana::datasources::query` to run them over the time in question.
- Someone names a dashboard or a graph: `grafana::dashboards::search`, then `grafana::dashboards::get` for its panels and the query behind each.
- Someone asks a question the data answers (error rate, latency, log lines with an error): `grafana::datasources::list` for the data source's uid, then `grafana::datasources::query` with PromQL or LogQL.
- Someone asks what happened at a time (deploys, incidents): `grafana::annotations::list`.
- Someone asks to mark a deploy, or to quiet an alert during work: `grafana::annotations::create` or `grafana::silences::create`. Both change the Grafana and need approval.
- Someone asks who may use Grafana, or wants someone added: `grafana::invites::list`, `grafana::invites::create`.
- Someone asks where alerts go: `grafana::contact-points::list`.
- Someone wants to see a graph as it looks: `grafana::dashboards::render` with the dashboard's uid and the panel's id.
- Anything the named functions do not cover (folders, playlists, teams, contact points, notification policies, saving a dashboard's JSON, a data source's own API through Grafana's proxy): `grafana::api::get` to read any endpoint, `grafana::api::send` to change one. Both need approval. Grafana's HTTP API reference names the paths. A path goes as given, with no query string (put it in `query`), no trailing `/` or `//`, and `%20`, `%5B`, `%5D`, `%25` for a space, `[`, `]` or `%`.
- A function fails with `NeedsAnotherRoute`: tell the person what is missing and the `route` it names; nothing was sent.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can link a token.

## Boundaries

- It cannot connect a Grafana. A person links an address and a token on the Accounts page in iii's console (`connect::accounts::link` answers that page alone). Never ask anyone to paste a token into a chat.
- It never hands over a credential. Invitations are listed without their codes, contact points with their secrets null. `grafana::api::get` and `send` refuse paths that would answer with one; making a token and keeping a contact point's secrets fail with `NeedsAnotherRoute` until connect can keep them in the secret store.
- OnCall, Synthetic Monitoring, k6, the Grafana Cloud account, server administration, installing plugins and Grafana Assistant are not reachable through a stack's API yet; their functions fail with `NeedsAnotherRoute`.
- A panel query whose data source is a dashboard variable, such as `${datasource}`, names the variable, not the data source: read the variable's value in the dashboard's `variables` and look its uid up with `grafana::datasources::list`.
- Variables inside a query's text, such as `$job` or `$__rate_interval`, are sent as written; Grafana fills in only its own built-in ones. Replace a dashboard's variables before running its query.
- A query returns at most `frames` series of at most `rows` rows each (`frameCount` and `truncated` say what was cut). Aggregate (`sum by (job)`) or narrow the range rather than raising them.
- `grafana::datasources::query` takes PromQL or LogQL only. For SQL, InfluxQL, Graphite or a panel query that has no `expr`, `grafana::datasources::run` takes the query model as given; it needs approval, because a SQL data source may let a query change data.
- The engine's own traces, logs and alerts are `engine::*` (iii-observability), and the machine's figures are the `system` worker; this worker reads Grafana only.

## Functions

- `grafana::dashboards::search` — find dashboards by title words, tag, folder or starred.
- `grafana::dashboards::get` — one dashboard: its panels with the queries behind each, its variables and its time range.
- `grafana::dashboards::render` — a dashboard or one panel as Grafana draws it, a PNG; needs Grafana's image renderer.
- `grafana::datasources::list` — the data sources, with the uid a query needs.
- `grafana::datasources::query` — run one PromQL or LogQL query, as a panel would; frames come back as columns.
- `grafana::datasources::run` — run one query model as given (SQL, InfluxQL, a panel's model). A write.
- `grafana::alert-rules::list` — alert rules with their state (firing, pending, inactive) and health.
- `grafana::alert-rules::get` — one alert rule in full: queries, condition, labels, how long before it fires.
- `grafana::alerts::list` — the alerts firing now, and which silences cover them.
- `grafana::annotations::list` — annotations in a time range, by dashboard or tag.
- `grafana::annotations::create` — write an annotation, such as a deploy. A write.
- `grafana::silences::create` — silence alerts matching labels for some minutes. A write.
- `grafana::silences::expire` — end a silence now. A write.
- `grafana::invites::list` — pending invitations, without their codes or links.
- `grafana::invites::create` — invite someone by email with a role. A write.
- `grafana::contact-points::list` — contact points and their settings, secrets blanked and named.
- `grafana::api::get` — read any endpoint of Grafana's HTTP API. Needs approval.
- `grafana::api::send` — change anything Grafana's HTTP API can change. A write.
- `grafana::cloud::stacks::list`, `grafana::oncall::now`, `grafana::synthetics::checks::list`, `grafana::k6::tests::list`, `grafana::admin::users::list`, `grafana::assistant::ask`, `grafana::plugins::install`, `grafana::service-accounts::tokens::create`, `grafana::contact-points::secrets::keep`, `grafana::invites::revoke` — planned; each fails with `NeedsAnotherRoute`, naming its route.
