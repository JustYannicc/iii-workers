---
name: grafana
description: >-
  Does what a person does in their Grafana, a Grafana Cloud stack or one they run themselves: finds dashboards and the queries behind their panels, draws them, runs PromQL or LogQL (and, with approval, any query) against its data sources, lists alert rules and the alerts firing now, reads and writes annotations and silences, reads the rest of what Grafana keeps, and, with approval, makes the changes its README lists. Use it when someone asks what their services are doing, what is alerting, or why a graph looks the way it does, or wants something changed in Grafana.
---

# grafana

Each function uses one Grafana account managed by `connect`. Pass its name as `account` to choose between instances such as `prod` and `staging`, or omit it to use the default. The Grafana service account determines what the worker can see. The worker itself holds no token.

Reach for it to answer questions about running services from their own dashboards and data: start from a dashboard to learn which queries people already trust, then run them, or run a fresh PromQL or LogQL query against a data source. It reads Grafana's own alerting (Grafana-managed rules and its built-in Alertmanager), not a separate Prometheus Alertmanager.

It needs `connect` running on the same engine and at least one connected Grafana.

## When to Use

- Someone asks what is alerting or broken right now: `grafana::alerts::list`, then `grafana::alert-rules::list` for rules that are pending or erroring.
- Someone asks why an alert fires: `grafana::alert-rules::get` for its queries, then `grafana::datasources::query` to run them over the time in question.
- Someone names a dashboard or a graph: `grafana::dashboards::search`, then `grafana::dashboards::get` for its panels and the query behind each.
- Someone asks a question the data answers (error rate, latency, log lines with an error): `grafana::datasources::list` for the data source's uid, then `grafana::datasources::query` with PromQL or LogQL.
- Someone asks what happened at a time (deploys, incidents): `grafana::annotations::list`.
- Someone asks to mark a deploy, or to quiet an alert during work: `grafana::annotations::create` or `grafana::silences::create`. Both ask the person first.
- Someone asks who may use Grafana, or wants someone added: `grafana::invites::list`, `grafana::invites::create`. An invitation went to the wrong address, or should no longer count: `grafana::invites::revoke`.
- Someone asks where alerts go: `grafana::contact-points::list`.
- Someone wants to see a graph as it looks: `grafana::dashboards::render` with the dashboard's uid and the panel's id.
- Anything else to read (folders, playlists, teams, notification policies, silences, a dashboard's JSON): `grafana::api::get`. Whether a data source works, the labels and series of a Prometheus or Loki one, the rules and alerts of a ruler outside Grafana, SLOs: `grafana::api::get-through`, which asks the person and reads only the paths its README lists; a plugin's or a proxied API is never read. To rename or move a folder, delete or restore a dashboard, change an annotation, pause a rule, or change a contact point that mails or a mute timing: `grafana::api::send`, which takes only the writes the README lists. Grafana's HTTP API reference names the paths. A path goes as given, with no query string (put it in `query`), no trailing `/` or `//`, and `%20`, `%5B`, `%5D`, `%25` for a space, `[`, `]` or `%`.
- A function fails with `NeedsAnotherRoute`: tell the person what is missing and the `route` it names; nothing was sent.
- If a function fails with `AccountNotFound` or `SignInRequired`, direct the person to **Connections → Grafana** in iii's console to connect or reconnect the account.

## Boundaries

For dashboards, pass `next_cursor` as `cursor` with the same filters and limit until null. A full page may have more matches. For annotations, `more` means older results may exist and `oldest` gives the earliest time returned.

- Every function that writes runs only once the person approved exactly that call; without it, it fails with `NeedsPersonApproval`. The person reads names, not uids, so a call carries both: `datasourceName` with `datasource`, `dashboardTitle` with `dashboardUid`, `panelTitle` with `panelId`, `comment_now` and `matchers_now` to end a silence, `now` for `grafana::api::send` (names, and the whole old list as a JSON text where a field's list takes its place). When Grafana has it otherwise it fails with `NotWhatWasApproved` and changes nothing: read it again and ask anew. A call too long for the 256 characters the person is shown is refused.
- Only the person can connect Grafana. In **Connections → Grafana**, they enter the hostname (such as `your-stack.grafana.net`, without `https://` or a path) in **Your Grafana address**, paste the service account token into **Grafana key** and press **Connect Grafana**. Never ask for the token in chat or put it in a command.
- Invitations are listed without their codes, contact points with their secrets, the addresses they post to and their headers null. `grafana::api::get` and `::get-through` read only paths whose answer is known, and put `[blank]` where something may be a secret, as the dashboard, alert and annotation reads do (`blanked` says where). Of a plugin's query only the known fields come back. Never send `[blank]` as a value: a write or a query that holds it refuses. To change an annotation or end a silence, give what you read in `now`, `[blank]` included; making a token and keeping a contact point's secrets fail with `NeedsAnotherRoute` until connect can keep them in the secret store.
- OnCall, Synthetic Monitoring, k6, the Grafana Cloud account, server administration, installing plugins and Grafana Assistant are not reachable through a stack's API yet; their functions fail with `NeedsAnotherRoute`.
- A panel query whose data source is a dashboard variable, such as `${datasource}`, names the variable, not the data source: read the variable's value in the dashboard's `variables` and look its uid up with `grafana::datasources::list`.
- Variables inside a query's text, such as `$job` or `$__rate_interval`, are sent as written; Grafana fills in only its own built-in ones. Replace a dashboard's variables before running its query.
- In both query functions `from` and `to` are times Grafana reads (`2026-12-24T08:00:00Z`, at most three decimals, 13 digits of epoch milliseconds, or `now-1h`); any other is refused.
- A query returns at most `frames` series of at most `rows` rows each (`frameCount` and `truncated` say what was cut). Aggregate (`sum by (job)`) or narrow the range rather than raising them.
- `grafana::datasources::query` takes PromQL or LogQL only. For SQL, InfluxQL, Graphite or a panel query that has no `expr`, `grafana::datasources::run` takes the query model as given and asks the person, because a SQL data source may let a query change data. They read its range, its beginning, that it may change data, and the words in it that do. A text over 256 characters fails with `not_shown_in_full` where the deployment does not show calls whole.
- The engine's own traces, logs and alerts are `engine::*` (iii-observability), and the machine's figures are the `system` worker; this worker reads Grafana only.
- A write refuses a call with a field it does not take ("it takes no field …") and changes nothing: correct the name and call again.
- `blanked: true` on a dashboard's picture: something in it was changed on the way, so it is not byte for byte Grafana's. Tell the person.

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
- `grafana::invites::create` — invite someone by email with a role. A write; when it fails with 412 or 500 they may be in all the same, or the invitation be kept: look where its `reason` says before asking again.
- `grafana::invites::revoke` — withdraw every open invitation of an address. A write; whoever has joined already stays. When it fails midway, asking again withdraws the rest.
- `grafana::contact-points::list` — contact points and their settings, secrets blanked and named.
- `grafana::api::get` — read what Grafana itself keeps, by a path of its HTTP API.
- `grafana::api::get-through` — a known answer of a data source, an outside ruler or the SLO app. Asks the person.
- `grafana::api::send` — one of the writes the README lists. A write.
- `grafana::cloud::stacks::list`, `grafana::oncall::now`, `grafana::synthetics::checks::list`, `grafana::k6::tests::list`, `grafana::admin::users::list`, `grafana::assistant::ask`, `grafana::plugins::install`, `grafana::service-accounts::tokens::create`, `grafana::contact-points::secrets::keep` — planned; each fails with `NeedsAnotherRoute`, naming its route.
