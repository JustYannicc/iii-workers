---
name: grafana
description: >-
  Reads a person's Grafana, a Grafana Cloud stack or one they run themselves: finds dashboards and the queries behind their panels, runs PromQL or LogQL (and, with approval, any query) against its data sources, lists alert rules and the alerts firing now, reads annotations, and, with approval, writes annotations and silences. Use it when someone asks what their services are doing, what is alerting, or why a graph looks the way it does.
---

# grafana

This worker turns a Grafana into functions. Each one acts as one Grafana that a person connected through the `connect` worker by giving its address (such as `your-stack.grafana.net`) and picking a service account token from the secret store; the worker itself holds no token. A person can connect several Grafanas and give each a name, such as `prod` and `home`. Every function takes that name as `account`, and uses the default one when it is left out. What a function may see is what the token's service account may see in Grafana.

Reach for it to answer questions about running services from their own dashboards and data: start from a dashboard to learn which queries people already trust, then run them, or run a fresh PromQL or LogQL query against a data source. It reads Grafana's own alerting (Grafana-managed rules and its built-in Alertmanager), not a separate Prometheus Alertmanager.

It needs `connect` running on the same engine and at least one connected Grafana.

## When to Use

- Someone asks what is alerting or broken right now: `grafana::alerts::list`, then `grafana::alert-rules::list` for rules that are pending or erroring.
- Someone asks why an alert fires: `grafana::alert-rules::get` for its queries, then `grafana::datasources::query` to run them over the time in question.
- Someone names a dashboard or a graph: `grafana::dashboards::search`, then `grafana::dashboards::get` for its panels and the query behind each.
- Someone asks a question the data answers (error rate, latency, log lines with an error): `grafana::datasources::list` for the data source's uid, then `grafana::datasources::query` with PromQL or LogQL.
- Someone asks what happened at a time (deploys, incidents): `grafana::annotations::list`.
- Someone asks to mark a deploy, or to quiet an alert during work: `grafana::annotations::create` or `grafana::silences::create`. Both change the Grafana and need approval.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can link a token.

## Boundaries

- It cannot connect a Grafana. A person links an address and a token on connect's page, or with `connect::accounts::link`. Never ask anyone to paste a token into a chat.
- It does not create or change dashboards, data sources, alert rules, contact points or users.
- A panel query whose data source is a dashboard variable, such as `${datasource}`, names the variable, not the data source: read the variable's value in the dashboard's `variables` and look its uid up with `grafana::datasources::list`.
- Variables inside a query's text, such as `$job` or `$__rate_interval`, are sent as written; Grafana fills in only its own built-in ones. Replace a dashboard's variables before running its query.
- A query returns at most `frames` series of at most `rows` rows each (`frameCount` and `truncated` say what was cut). Aggregate (`sum by (job)`) or narrow the range rather than raising them.
- `grafana::datasources::query` takes PromQL or LogQL only. For SQL, InfluxQL, Graphite or a panel query that has no `expr`, `grafana::datasources::run` takes the query model as given; it needs approval, because a SQL data source may let a query change data.
- The engine's own traces, logs and alerts are `engine::*` (iii-observability), and the machine's figures are the `system` worker; this worker reads Grafana only.

## Functions

- `grafana::dashboards::search` — find dashboards by title words, tag, folder or starred.
- `grafana::dashboards::get` — one dashboard: its panels with the queries behind each, its variables and its time range.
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
