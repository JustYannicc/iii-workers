# grafana

A Grafana as functions on the engine: everything a person does in Grafana's web app, through its HTTP API or a named route. Typed functions cover what an agent asks most: dashboards and the queries behind their panels, queries against its data sources (Prometheus, Loki and the rest), alert rules and the alerts firing now, annotations, silences, and a dashboard drawn as a picture. `grafana::api::get` reads the rest of what Grafana keeps, `grafana::api::get-through` asks the person before the few reads another system answers and this worker knows the answer of, `grafana::api::send` makes the writes listed below, and what the API does not offer stands under its own name and fails with `NeedsAnotherRoute`, naming the route that will do it. It works with any Grafana connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), a Grafana Cloud stack or one you run yourself.

The worker holds no token. It tells connect how Grafana is reached, and sends every request through `connect::request`, which adds the account's token.

iii's own [`iii-observability`](https://iii.dev/docs/creating-workers/observability) (`engine::traces::*`, `engine::logs::*`, `engine::metrics::*`, `engine::alerts::*`) and the stock `system` and `sentinel` workers watch iii and the machine it runs on. This worker reads a Grafana; none of them does. The engine can also send its own telemetry to a Grafana Cloud stack by OTLP, with `exporter: both` and an endpoint in `iii-observability`'s configuration; that needs no worker.

Grafana also ships an MCP server, [`mcp-grafana`](https://github.com/grafana/mcp-grafana), which iii's stock `mcp-client` can carry. It covers far more than this worker (label and metric discovery, Pyroscope, OnCall, incidents, Sift investigations, dashboard editing), and stays current with Grafana. What it lacks here: it is a separate Go process to run and keep, its token lives in that process's environment or in `mcp-client`'s configuration rather than in connect's accounts and the secret store, its answers are text rather than typed outputs an automation can rely on, and its writes are not told apart from its reads unless it is started with `--disable-write`. This worker reaches the same API with typed answers for what is asked most and connect's accounts for all of it.

## Install

```sh
iii call compose::add worker=grafana worker=connect
```

## Quickstart

With a Grafana connected (below):

```sh
iii call grafana::dashboards::search query=api
# { "dashboards": [ { "title": "API", "uid": "api", "url": "/d/api/api", … } ] }
iii call grafana::datasources::query --json '{"datasource":"prom","expr":"sum(rate(http_requests_total[5m]))","from":"now-6h"}'
# { "frameCount": 1, "frames": [ { "fields": [ … ], "values": [ … ] } ], "refId": "A" }
iii call grafana::alerts::list
# { "alerts": [ { "labels": { "alertname": "High latency" }, "state": "active", … } ] }
```

## Configuration

| Setting | Default | For |
| --- | --- | --- |
| `queryRows` | `500` | Rows of each frame the query functions return when the caller does not say; the rest are counted, not returned. It is also how many points per series Grafana computes unless a call gives `maxDataPoints`, so fewer rows widen the time step |
| `longestSilenceHours` | `168` | The longest silence `grafana::silences::create` sets; longer ones fail with `SilenceTooLong` |
| `silenceAuthor` | `an agent` | Who a silence says created it when the caller does not say |

```sh
pnpm call configuration::set '{"id":"default-grafana","value":{"longestSilenceHours":24}}'
```

### Connect a Grafana

1. In Grafana, under **Administration → Users and access → Service accounts**, add a service account with the **Admin** role and give it a token with no expiration. Admin covers every function here but those for a whole server, which take a server administrator. A token takes its rights from its account, so one made with a lesser role works in full once the account's role is changed. The table below names the permission each function needs; a function the role lacks fails with `ServiceRefused` 403.
2. Open **Connections** in iii's console. Select **Grafana**, enter the Grafana address (for example, `your-stack.grafana.net`), paste the token in the key field and press **Connect Grafana**. Keep the token out of chat and commands.

Connect checks the token by asking Grafana who it belongs to (`GET /api/user`), so a wrong address or a dead token is caught when it is linked. Every address is its own account; each takes its own token.

The address is the account's own (connect's `site`, a whole host name): two Grafanas are two accounts, even when their service accounts have the same name. A Grafana served under a path (`example.com/grafana`) or on a port other than 443 cannot be connected.

## Functions

Every function takes `account`, the name of a connected Grafana, and uses the default one without it.

| Function | Does | Grafana permission it needs |
| --- | --- | --- |
| `grafana::dashboards::search` | Dashboards by title words, tag, folder or starred | `dashboards:read` |
| `grafana::dashboards::get` | One dashboard: panels with the queries behind each, variables, time range | `dashboards:read` |
| `grafana::dashboards::render` | A dashboard or panel as Grafana draws it, a PNG; `blanked: true` when something in it was changed on the way | `dashboards:read`; Grafana's image renderer |
| `grafana::datasources::list` | Data sources and their uids | `datasources:read` |
| `grafana::datasources::query` | One PromQL or LogQL query, frames as columns | `datasources:query` |
| `grafana::datasources::run` | One query model as given: SQL, traces, profiles, a panel's (a write: it can change data) | `datasources:query` |
| `grafana::alert-rules::list` | Alert rules with their state and health | `alert.rules:read` |
| `grafana::alert-rules::get` | One alert rule in full | `alert.rules:read` and `folders:read` on current Grafanas, `alert.provisioning:read` on older ones |
| `grafana::alerts::list` | Alerts firing now, with the silences that cover them | `alert.instances:read` |
| `grafana::annotations::list` | Annotations in a range, by dashboard or tag | `annotations:read` |
| `grafana::annotations::create` | Write an annotation (a write) | `annotations:create` |
| `grafana::silences::create` | Silence matching alerts for some minutes (a write) | `alert.instances:create` |
| `grafana::silences::expire` | End a silence, handing back what it was (a write) | `alert.instances:write` |
| `grafana::invites::list` | Pending invitations, without their codes or links | `org.users:add` |
| `grafana::invites::create` | Invite someone by email with a role (a write); Grafana must be able to send email. It adds somebody who has a user, or keeps the invitation, before it sends one: a failure with 412 or 500 says in its `reason` what may be left and where to look | `org.users:add` |
| `grafana::invites::revoke` | Withdraw every open invitation of an email address, so that its links let nobody join (a write). Grafana tells nobody, and whoever has joined already stays | `org.users:add` |
| `grafana::contact-points::list` | Contact points with their settings, secrets blanked and named | `alert.notifications:read` |
| `grafana::api::get` | What a Grafana itself keeps, by a path of its HTTP API | what that endpoint needs |
| `grafana::api::get-through` | One of the [few answers](#the-answers-grafanaapiget-through-reads) another system has a part in and whose fields are known (asks the person) | what that endpoint needs |
| `grafana::api::send` | One of the writes [below](#the-writes-grafanaapisend-sends) (a write) | what that endpoint needs |

These wait for another route and fail with `NeedsAnotherRoute { capability, route }` until it is built; each keeps its name and contract when it is:

| Function | Capability | Route |
| --- | --- | --- |
| `grafana::cloud::stacks::list` | The Grafana Cloud account: stacks, usage, billing, access policies | The Grafana Cloud API at grafana.com, signed in with a Cloud access policy token |
| `grafana::oncall::now` | OnCall: who is on call, schedules | OnCall's own API, at an address of its own |
| `grafana::synthetics::checks::list` | Synthetic Monitoring checks | Its own API and token |
| `grafana::k6::tests::list` | k6 load tests | The k6 Cloud API and its token |
| `grafana::admin::users::list` | Server administration | A server admin's sign-in, sent as basic auth; a service account cannot be one |
| `grafana::assistant::ask` | Grafana Assistant (a write: it may change the stack) | iii's `browser` worker on Grafana's page |
| `grafana::service-accounts::tokens::create` | Making a token, kept in the secret store, its `secret://` name returned (a write) | Connect keeping a field of an answer in the secret store |
| `grafana::contact-points::secrets::keep` | A contact point's secrets kept in the secret store, `secret://` names returned (a write) | Connect keeping a field of an answer in the secret store |
| `grafana::plugins::install` | Installing, updating or removing a plugin (a write) | A server admin's sign-in on a Grafana run by its owner; the Grafana Cloud API on Cloud |

`grafana::api::get` takes only the paths `src/api-reads.ts` lists, each known to read what Grafana keeps by [Grafana's own routes](https://github.com/grafana/grafana/blob/main/pkg/api/api.go) and [its description of its API](https://github.com/grafana/grafana/blob/main/public/api-merged.json): folders, dashboards with versions and permissions, data sources without their health, resources and proxy, plugins without theirs, provisioning but for contact points, Grafana's own alerts, silences and rules, teams, users, organisations, playlists, reports, and Grafana's own groups under `/apis`. An export is read as JSON alone (`query: {"format":"json"}`). Every other path refuses, since what it answers could be a credential.

#### The answers grafana::api::get-through reads

Grafana hands many GETs on: to a data source's own API, to a plugin's code, to grafana.com. What comes back is theirs to say and could be a password or a key, and a person who approves a call has not seen its answer. So only these are read, each once the person approved it, and any other path refuses, approved or not:

| Path | What comes back | Why it is known |
| --- | --- | --- |
| `/api/datasources/uid/:uid/health` | `status` alone; a data source that does not work is `ServiceRefused` with 400 | Grafana writes the status; the message and details are the plugin's words and are left out |
| `/api/datasources/uid/:uid/resources/api/v1/labels`, `…/label/:label/values`, `…/series`, `…/metadata` | Names, values, series, and each metric's type, unit and help | [Prometheus's API](https://prometheus.io/docs/prometheus/latest/querying/api/), of a data source Grafana says is Prometheus |
| `/api/datasources/uid/:uid/resources/labels`, `…/label/:label/values`, `…/series`, `…/index/stats` | Names, values, series, and how much is stored | [Loki's API](https://grafana.com/docs/loki/latest/reference/loki-http-api/), of a data source Grafana says is Loki |
| `/api/ruler/:uid/api/v1/rules` with a namespace and a group, `/api/prometheus/:uid/api/v1/rules` and `/alerts`, `/api/alertmanager/:uid/api/v2/alerts`, `/alerts/groups`, `/silences` and `/silence/:id` | Rules, alerts and silences of a system outside Grafana | [Grafana reads them into its own types](https://github.com/grafana/grafana/blob/v12.0.0/pkg/services/ngalert/api/lotex_ruler.go) and drops what these do not have |
| `/api/access-control/datasources/:uid`, `/api/datasources/:uid/cache`, `/api/v1/ngalert`, `/api/v1/ngalert/alertmanagers` | Who may use a data source, how long its answers are cached, and which external Alertmanagers there are | Grafana answers them itself; a sign-in in an address is blank |
| `/api/plugins/grafana-slo-app/resources/v1/slo` and `/:uuid` | Each SLO's name, description, objectives, labels, data source, and its query of the type `freeform`, `ratio`, `threshold`, `failureRatio` or `failureThreshold` | [Its published description](https://github.com/grafana/slo-openapi-client/blob/main/openapi.yaml); its alerts and the queries of other data sources are left out |

A path that goes through a data source takes `datasourceName`, and nothing is asked there when Grafana calls it otherwise, or when it is of another kind than the path is known for (`NotWhatWasApproved` with `another_kind`). An answer without the fields it should have fails and hands nothing back.

Both functions refuse, decoded and in any case, the paths that answer with a credential, such as `/api/org/invites` (whose answers carry join codes), and `decrypt`; and Grafana's one GET that deletes, a snapshot's delete link.

#### What is left out of an answer

`[blank]` stands wherever something may be a secret, in what the two functions above and `grafana::api::send` answer, and in `grafana::dashboards::get`, `grafana::alert-rules::list` and `::get`, `grafana::alerts::list`, `grafana::annotations::list` and `grafana::silences::expire`. The answer's `blanked` names each place as a dotted path, such as `panels.0.queries.0.model.url`, which goes on inside a text that is JSON.

- **A query's own text** (`expr`, `rawSql`, `query` and the like) comes back exactly as it is stored, wherever a read shows it, unless it is JSON: of a kind not known that is read as the query it is. A text that is one whole address, in a field called so outside a query, goes by the rules for an address.
- **A plugin's query:** a plugin nobody here knows can keep a key under any name. So of a query, an annotation or a correlation only the text of the query and the fields that say how it runs are handed on (`src/query-fields.ts` lists them), and every other text and number is blank, also where it is kept as JSON in a text. The queries of Prometheus, Loki, PostgreSQL, MySQL and Microsoft SQL Server and Grafana's own expressions have known fields and keep them, but for what goes by name below. A query is of the kind it says itself; one that says none is of the kind around it, or of none. Of CloudWatch's and Elasticsearch's queries, which are not among the known, little is left: a person reads those panels in Grafana.
- **Headers and parameters,** kept as fields, as pairs, as rows or in one text, and the parameters of an address: every value whose name is not known to be harmless, such as `Accept`, `limit`, `from` or a dashboard's `var-…`.
- **By name,** everywhere else and whatever stands there, a list or a number too: a name with a word in it for a password, a secret, a token, a credential, a cookie or a connection string, or for an API, access, private, signing or other such key, and a dashboard's variable called so. One that says how many, of which kind or where (`tokenCount`, `secretName`, `tokenUrl`) is none. In `jsonData` any name that ends in `key` or `token`.
- **The sign-in in an address** (`https://[blank]@example.com`).
- **An error** of a query comes in the data source's own words where its kind is known. Of any other kind, and where a rule or an alert carries one, it is said again from what is known of it, as it is for an account that may query but not read data sources, since Grafana does not tell it the kind: what is wrong with the query, or that the data source could not be reached, refused or took too long.

What a Prometheus or a Loki answers through `grafana::api::get-through`, its labels, series and metrics, comes as it is, as the rows of a query do.

Not recognised are a key in the path of an address, as a webhook has; one under a name that does not say so, outside a query or in a query of a known kind; one a person typed as ordinary text, into a query's text, a label or a panel; and one inside the words of an error that are handed on.

`grafana::api::send`, `grafana::datasources::query` and `::run`, `grafana::annotations::create` and `grafana::silences::create` refuse a call that would send `[blank]`, in any letters and encoded too. What a call only names goes by the text as it was read: an annotation whose text holds a key is changed or deleted with `[blank]` in `now`, and a silence on a label called `secret` is ended with `[blank]` as its value. Each is then held to its id and to all that is not left out, and the line says that a part is, and that a silence may be of all alerts where its pattern was left out.

No write in the list below takes or answers one. A path goes to Grafana byte for byte as it was given, while connect's span and failures record it as `/api/<raw path>` (or `/apis/…`), and this worker's own events do not name it. It holds only a path's characters and `%XX` (write a space as `%20`, `[` and `]` as `%5B` and `%5D`); one that holds `//` (`/api/a//b`), has a `%` not followed by two hex digits, or has a `.` or `..` segment, encoded or not, is refused, as is one over 2,000 characters, and a query goes in `query`. The capabilities stay: `grafana::invites::list`, `::create` and `::revoke` manage invitations without showing a code, `grafana::contact-points::list` reads contact points with every secret, each address they post to and each header `null` and named in `secretFields`, and making a token or keeping a contact point's secrets waits for connect to put the value straight into the secret store.

### The writes grafana::api::send sends

Only these, since a person can agree only to a write whose effect somebody knows. `fields` are named as here; `now` says what each id stands for, and nothing changes when Grafana has it otherwise. Bold fields are needed. Each part of a path is written as `encodeURIComponent` gives it, and no other way. A rule or a contact point that is changed keeps all the call does not name. Grafana marks what comes in through its provisioning API, and nobody can then edit it on its pages. So the worker sends `X-Disable-Provenance` where Grafana has no such mark yet, and the rule, contact point or mute timing stays as editable as it was; one that is marked already is sent without it, and stays marked. One that comes from a file on Grafana's server is not changed (`NotWhatWasApproved` with `comes_from_a_file`), since Grafana would write the file over the change later. When Grafana does not say, nothing is changed. This is from [Grafana's source](https://github.com/grafana/grafana/blob/v12.0.0/pkg/services/ngalert/api/api_provisioning.go) (11.6, 12.0 and main), and was not tried on a Grafana.

| Write | `fields` | `now` | What follows |
| --- | --- | --- | --- |
| `POST /api/folders` | `description`, `parentUid`, **`title`** | `parent folder`: its title | Everyone who sees where it goes sees it |
| `PUT /api/folders/{folder_uid}` | `description`, **`title`** | `folder`: its title | Everyone sees that. Its alerts carry the new title: notification policies and silences that match the old one NO LONGER do. A new description takes the place of the old one, which Grafana does not give back |
| `POST /api/folders/{folder_uid}/move` | **`parentUid`** | `folder`: its title; `old parent`: the title of the folder it is in, the last of its `parents`, or `none`; `new parent`: its title | Who can see and change all in it changes with that, and policies or silences that match its place may not match its alerts |
| `DELETE /api/dashboards/uid/{uid}` |  | `dashboard`: its title | Everyone loses it, with its versions, notes and permissions; this Grafana may not be able to bring it back |
| `POST /api/dashboards/uid/{uid}/restore` | **`version`** | `dashboard`: its title | It changes for everyone who sees it |
| `PATCH /api/annotations/{annotation_id}` | `tags`, `text`, `time`, `timeEnd` | `annotation`: its text; with `tags`, `its tags`: its tags | Everyone who sees the graphs reads it |
| `DELETE /api/annotations/{annotation_id}` |  | `annotation`: its text | It is gone for good, for everyone |
| `DELETE /api/library-elements/{uid}` |  | `library panel`: its name | It is gone for good, for everyone |
| `DELETE /api/playlists/{uid}` |  | `playlist`: its name | It is gone for good, for everyone |
| `PATCH /api/org/preferences` | `theme`, `timezone`, `weekStart` |  | It changes for everyone in the organisation who chose nothing else |
| `PUT /api/v1/provisioning/alert-rules/{uid}` | **`isPaused`** | `alert rule`: its title | While isPaused is true NOBODY hears this alarm |
| `DELETE /api/v1/provisioning/alert-rules/{uid}` |  | `alert rule`: its title | NOBODY hears this alarm any more. It is gone for good |
| `POST /api/v1/provisioning/contact-points` | **`addresses`**, `disableResolveMessage`, **`name`** |  | They are mailed the alarms that notification policies send to it |
| `PUT /api/v1/provisioning/contact-points/{uid}` | **`addresses`**, `disableResolveMessage` | `contact point`: its name; `its addresses`: its settings.addresses | Anyone left out hears its alarms NO LONGER |
| `DELETE /api/v1/provisioning/contact-points/{uid}` |  | `contact point`: its name | Whoever hears alarms through it hears them NO LONGER. It is gone for good |
| `POST /api/v1/provisioning/mute-timings` | **`name`**, **`time_intervals`** |  | Policies can then use it to hold alarms back at those times, or to send them ONLY then |
| `PUT /api/v1/provisioning/mute-timings/{name}` | **`time_intervals`** | `its time intervals`: its time_intervals | Policies that mute by it: NOBODY hears their alarms then. Policies active by it: alarms go out ONLY then |
| `DELETE /api/v1/provisioning/mute-timings/{name}` |  |  | Alarms it held back are sent, and what was sent only then may go out at any time. It is gone for good |

A field that holds a list takes the place of all that was there. `now` then takes the old list whole, as a JSON text such as `["deploy"]`, or a contact point's addresses as Grafana writes them; the line names what falls out, and nothing changes when Grafana has another list by then. Where there is little room it counts those that stay (`4 stay`), and names everybody who is new or gone. A time interval is said in words, `monday:friday 12:00-13:00 Europe/Lisbon`, in UTC where it names no zone, and as JSON when it holds anything the worker does not know. `time` and `timeEnd` of an annotation go together, the same twice for a moment: with one alone Grafana keeps the other end, and a moment becomes a range.

Left to a person in Grafana, because one line cannot show them whole or because they decide who may see or do what: saving a dashboard's JSON or a rule's queries, deleting a folder with all that is in it, the tree of notification policies, contact points other than mail (their settings hold secrets), sharing a dashboard or a snapshot, permissions, users, teams, service accounts, data sources, plugins and sign-in settings.

Both query functions send one query to Grafana's `/api/ds/query`, as a panel does. The rows a query answers are handed on as they are: whatever the data source keeps, a credential in a table included, is what the query asked for. `grafana::datasources::query` sends only `expr`, which Prometheus and Loki read and SQL data sources ignore, so it is a read that cannot change anything. `grafana::datasources::run` sends a query model as given (a panel's `model` from `grafana::dashboards::get`, or `rawSql` for a SQL data source); a SQL data source whose database user may write would run an `UPDATE` too, and Grafana does not check, so the person is asked. They read the data source, the query, as much of it as fits, and always that it runs with the data source's own rights and may change data: no list of words can tell a query that changes data from one that does not, since a database may do so under any name. Where the query holds a word that does (`DELETE`, `DROP`, a call of `delete_old_jobs()`), the line names it, as a help to find it, with "and 4 more" where they don't all fit; nothing is refused for them. A query that is cut says how long it is, and one over 256 characters to read all of it below; where room is short, the id beside the data source's name is cut or left out first, since Grafana has one data source of a name and the name is checked. `from` and `to` take only a time that Grafana's own library reads, in both functions, since Grafana would start at 1970 for any other and run the query; any other is refused, saying which to send: `2026-12-24T08:00:00Z`, with at most three decimals and `Z` or an offset such as `+01:00`; `2026-12-24`, which is its first moment in UTC at either end; epoch milliseconds in 13 digits, which the person reads as a date; and Grafana's own `now-1h`, `now/d` or `now-1d/d`, up to a hundred years away. `now` is when the query runs, not when the person approved it, and `now/d` rounds in UTC. A range counts only where the query uses it, so the line always says `now-1h to now if used`: `delete from jobs` without `$__timeFilter` deletes every row. `now/fy` and `now/fQ` are the calendar's year and quarter, as Grafana's server takes them, and the line says `now/y` and `now/Q`. A model with a `timeRange` of its own is refused, since some Grafanas take that in place of the call's. A query with a text over 256 characters needs a deployment that shows calls whole: approval-gate has to say that the person was shown all of it, and sign that, or the call fails with `not_shown_in_full`. The same holds for the `query` of `grafana::api::get-through`. What a model says of `refId` and `maxDataPoints` is not sent, since the call says it, and one that names another data source than the call is refused. Grafana fills in its built-in variables (`$__interval`, `$__rate_interval`); a dashboard's own variables (`$job`) are sent as written. A query Grafana refuses (bad PromQL, say) is not a failure of the function: its reason comes back in `error`.

Each answer is cut to at most `frames` frames (series) of at most `rows` rows; `frameCount` and `truncated` say what was left out. The whole answer still travels from Grafana through connect first, so aggregate a query over many series (`sum by (job)`) rather than asking for all of them.

The typed alerting functions read Grafana's own alerting: Grafana-managed rules and its built-in Alertmanager. Rules in a Prometheus, Mimir or Loki ruler are read through `grafana::api::get-through` (`/api/ruler/:datasource-uid/api/v1/rules`).

## What a person can do in Grafana, and how an agent does it

Everything in Grafana's web app (open source, Enterprise and Cloud), and which route does it. "Through the API" works today, in full or for the part it names. "Through another route" has its function, failing with `NeedsAnotherRoute` until the route is built, except a second organisation, which is a second account and works today.

| Area | Capability | Through the API (60) | Through another route (11) | Not here (14) |
| --- | --- | --- | --- | --- |
| Find | Search dashboards by title, tag, folder, starred | `grafana::dashboards::search` |  |  |
| Find | Browse folders and nested folders | `grafana::api::get` `/api/folders` |  |  |
| Find | Create, rename, move and delete folders | `grafana::api::send` POST, PUT `/api/folders…`, POST `/api/folders/:uid/move`; deleting one is left to the person, since everything in it goes too |  |  |
| Find | Folder permissions | `grafana::api::get` `/api/folders/:uid/permissions`; changing them is left to the person |  |  |
| Find | Star and unstar a dashboard |  |  | Left to the person: a star is the service account's own, not theirs |
| Find | Recently viewed dashboards |  |  | Kept in the person's own browser, not in Grafana: there is nothing to read |
| Dashboards | Open a dashboard: panels, the query behind each, variables, time range | `grafana::dashboards::get` |  |  |
| Dashboards | See a panel's data, at any time range and variable value | `grafana::datasources::query`, `grafana::datasources::run` |  |  |
| Dashboards | See a dashboard or panel as drawn | `grafana::dashboards::render`, a PNG (Grafana's image renderer; without it, it fails with `NeedsAnotherRoute` naming the browser) |  |  |
| Dashboards | Panel inspect: data, query, stats, JSON; download CSV | `grafana::dashboards::get`, `grafana::datasources::query` |  |  |
| Dashboards | The dashboard's whole JSON model; export it | `grafana::api::get` `/api/dashboards/uid/:uid` |  |  |
| Dashboards | Create a dashboard; edit panels, layout, queries, visualisations, settings; save as a copy |  |  | Left to the person: one line cannot show what a dashboard's JSON changes |
| Dashboards | Delete a dashboard; restore a deleted one | `grafana::api::send` DELETE `/api/dashboards/uid/:uid`; bringing one back is left to the person |  |  |
| Dashboards | Version history: list, compare, restore | `grafana::api::get` `/api/dashboards/uid/:uid/versions`, `grafana::api::send` POST `…/restore` |  |  |
| Dashboards | Import a dashboard from JSON or grafana.com |  |  | Left to the person, as creating one |
| Dashboards | Share a link (short URL) | `grafana::dashboards::get` gives its address; a short one is left to the person |  |  |
| Dashboards | Embed a panel | `grafana::dashboards::get` gives its address; the embed is that address with `/d-solo/` |  |  |
| Dashboards | Snapshots: take, list, delete |  |  | Left to the person |
| Dashboards | Share a dashboard publicly (externally shared) |  |  | Left to the person: it opens the dashboard to anyone with the link |
| Dashboards | Dashboard permissions | `grafana::api::get` `/api/dashboards/uid/:uid/permissions`; changing them is left to the person |  |  |
| Dashboards | Library panels: list, use, edit | `grafana::api::get` `/api/library-elements`, `grafana::api::send` DELETE `/api/library-elements/:uid`; editing one is left to the person |  |  |
| Dashboards | Playlists: make and edit | `grafana::api::get` `/api/playlists`, `grafana::api::send` DELETE `/api/playlists/:uid`; making and editing one is left to the person |  |  |
| Dashboards | Play a playlist; kiosk and TV mode |  |  | A way of showing dashboards on a screen; what is on them is already read with `dashboards::get` and `dashboards::render` |
| Dashboards | Watch a panel update live (Grafana Live, streaming) |  |  | A function answers once; calling it again shows the new values |
| Dashboards | Scheduled reports and PDFs (Enterprise, Cloud) | `grafana::api::get` `/api/reports`; changing them is left to the person |  |  |
| Dashboards | Usage insights: who viewed what (Enterprise, Cloud) | Left to the person |  |  |
| Dashboards | Keep dashboards in Git (Git sync, Grafana 12) | Left to the person: a repository's settings hold its token |  |  |
| Annotations | See annotations on graphs, by dashboard, panel, tag, time | `grafana::annotations::list` |  |  |
| Annotations | Add an annotation | `grafana::annotations::create` |  |  |
| Annotations | Edit or delete an annotation | `grafana::api::send` PATCH, DELETE `/api/annotations/:id` |  |  |
| Explore | Run PromQL or LogQL | `grafana::datasources::query` |  |  |
| Explore | Run any other query: SQL, traces (Tempo), profiles (Pyroscope), InfluxQL, Graphite, Elasticsearch | `grafana::datasources::run` |  |  |
| Explore | Metrics and label browser, autocomplete | `grafana::api::get-through` `/api/datasources/uid/:uid/resources/…`, for Prometheus and Loki |  |  |
| Explore | Logs: context around a line, log volume | `grafana::datasources::run` |  |  |
| Explore | Drilldown apps (Metrics, Logs, Traces, Profiles) | The same queries: `grafana::datasources::query`, `grafana::datasources::run` |  |  |
| Explore | Query history and starred queries | `grafana::api::get` `/api/query-history`; starring is left to the person |  |  |
| Explore | Correlations between data sources | `grafana::api::get` `/api/datasources/correlations`; changing them is left to the person |  |  |
| Explore | Recorded queries (Enterprise, Cloud) | `grafana::api::get` `/api/recording-rules`; changing them is left to the person |  |  |
| Alerting | Alert rules with their state and health | `grafana::alert-rules::list` |  |  |
| Alerting | One rule in full | `grafana::alert-rules::get` |  |  |
| Alerting | A rule's state history | `grafana::api::get` `/api/v1/rules/history` |  |  |
| Alerting | Create, edit, delete, pause rules; rule groups and their interval | `grafana::api::send` PUT, DELETE `/api/v1/provisioning/alert-rules/:uid` to pause or delete one; its queries, making one and groups are left to the person |  |  |
| Alerting | Export rules (YAML, JSON, Terraform) | `grafana::api::get` `/api/v1/provisioning/alert-rules/export` |  |  |
| Alerting | Alerts firing now | `grafana::alerts::list` |  |  |
| Alerting | Alert groups as notifications group them | `grafana::api::get` `/api/alertmanager/grafana/api/v2/alerts/groups` |  |  |
| Alerting | Silence alerts; end a silence | `grafana::silences::create`, `grafana::silences::expire` |  |  |
| Alerting | List and edit silences | `grafana::api::get` `/api/alertmanager/grafana/api/v2/silences`; a changed one is ended and made anew |  |  |
| Alerting | Contact points: list them with their settings, secrets blanked | `grafana::contact-points::list` |  |  |
| Alerting | Contact points: make, edit, delete | `grafana::api::send` POST, PUT `/api/v1/provisioning/contact-points…` for one that mails, DELETE for any; the others hold secrets and are left to the person |  |  |
| Alerting | Test a contact point |  |  | Left to the person: it notifies people at once |
| Alerting | Contact points' secrets (webhook addresses, keys), kept for later use |  | `grafana::contact-points::secrets::keep`: connect keeping each in the secret store and answering with its `secret://` name, so the value never reaches the caller (Needs from Connect) |  |
| Alerting | Alertmanager settings and external Alertmanagers | `grafana::api::get-through` `/api/v1/ngalert/alertmanagers` lists the external ones; the settings, and changing them, are left to the person |  |  |
| Alerting | Alertmanager configuration history and restore |  |  | Left to the person |
| Alerting | Notification policies | `grafana::api::get` `/api/v1/provisioning/policies`; changing them is left to the person, since the whole tree is replaced |  |  |
| Alerting | Mute timings | `grafana::api::send` POST, PUT, DELETE `/api/v1/provisioning/mute-timings…` |  |  |
| Alerting | Notification templates | `grafana::api::get` `/api/v1/provisioning/templates`; changing them is left to the person |  |  |
| Alerting | Rules in a Mimir, Loki or Prometheus ruler | `grafana::api::get-through` `/api/ruler/:datasource-uid/api/v1/rules` |  |  |
| Connections | Data sources: list | `grafana::datasources::list` |  |  |
| Connections | Data sources: add, edit, test, delete | `grafana::api::get-through` `/api/datasources/uid/:uid/health` to test one; the rest is left to the person |  |  |
| Connections | Installed plugins and their settings | `grafana::api::get` `/api/plugins` |  |  |
| Connections | Data source permissions and query caching (Enterprise, Cloud) | `grafana::api::get-through` `/api/access-control/datasources/:uid`; changing them is left to the person |  |  |
| Connections | Enable a plugin and change its settings |  |  | Left to the person: it changes the Grafana for everyone |
| Connections | Install, update or remove a plugin |  | `grafana::plugins::install`: a server admin's sign-in on a Grafana run by its owner, the Grafana Cloud API on Cloud |  |
| Apps | SLOs | `grafana::api::get-through` `/api/plugins/grafana-slo-app/resources/v1/slo…`; changing them is left to the person |  |  |
| Apps | Incidents (IRM) |  |  | Left to the person: writes through a plugin are not known here |
| Apps | OnCall: schedules, who is on call, escalations |  | `grafana::oncall::now`: OnCall's own API, at an address of its own |  |
| Apps | Synthetic Monitoring checks |  | `grafana::synthetics::checks::list`: its own API and token |  |
| Apps | k6 load tests |  | `grafana::k6::tests::list`: the k6 Cloud API and its token |  |
| Apps | Machine Learning: forecasts, outlier detection, Sift investigations | Left to the person |  |  |
| Apps | Fleet Management, Adaptive Metrics, Adaptive Logs, Adaptive Traces |  | The Grafana Cloud APIs with a Cloud access policy token, the route of `grafana::cloud::stacks::list` |  |
| Apps | Frontend Observability, Kubernetes Monitoring, Asserts | Their data through `grafana::datasources::query` and `grafana::datasources::run`; their settings are left to the person |  |  |
| Apps | Grafana Assistant |  | `grafana::assistant::ask`: the browser worker on Grafana's page |  |
| Administration | Users of the organisation: add an existing user, change role, remove | `grafana::api::get` `/api/org/users`; changing them is left to the person |  |  |
| Administration | Invite someone to the organisation by email; see pending invitations | `grafana::invites::create` (Grafana needs to be able to send email), `grafana::invites::list` (without codes or links) |  |  |
| Administration | Withdraw a pending invitation | `grafana::invites::revoke`, every open one of an address. Grafana takes an invitation's code in the path; connect fills it in there and records the path without it |  |  |
| Administration | Teams and their members | `grafana::api::get` `/api/teams/search`; changing them is left to the person |  |  |
| Administration | Service accounts: list, make, change role; list and delete their tokens | `grafana::api::get` `/api/serviceaccounts/search`, `/api/serviceaccounts/:id/tokens`; changing them is left to the person |  |  |
| Administration | Make a service account token |  | `grafana::service-accounts::tokens::create`: connect keeping the token in the secret store and answering with its `secret://` name, so the value never reaches the caller (Needs from Connect) |  |
| Administration | Organisation settings and preferences (home dashboard, theme, timezone) | `grafana::api::get` `/api/org/preferences`, `grafana::api::send` PATCH to it for the theme, time zone and first day of the week |  |  |
| Administration | Custom roles and role assignments (Enterprise, Cloud) | `grafana::api::get` `/api/access-control/roles`; changing them is left to the person |  |  |
| Administration | Another organisation of the same Grafana |  | A second account, linked with a token of that organisation's service account; every function takes `account`. Works today |  |
| Administration | Server: every user and organisation, server settings, stats, SSO, licence |  | `grafana::admin::users::list`: a server admin's sign-in, which a service account cannot be |  |
| Grafana Cloud | Stacks, usage, billing, access policies, Cloud users |  | `grafana::cloud::stacks::list`: the Grafana Cloud API at grafana.com |  |
| You | Profile, password, sessions, two-factor sign-in |  |  | The account is a service account: it has no password, sessions or profile of its own, and a person's own sign-in is never handed to an agent |
| You | Help, keyboard shortcuts, what's new, news feed |  |  | Help for the person at the screen; nothing in Grafana to do or read |

## Prove it on an engine

`live/fake-grafana.ts` is a stand-in Grafana on this machine that answers the requests the worker sends as Grafana's API does, and accepts only the token it is started with. Two of them on two ports are two Grafanas: register the service with connect at `http://localhost:{site}` with the port as the site (the one address connect takes in plain HTTP), and link an account to each on the console's Connections page:

```sh
FAKE_GRAFANA_TOKEN=… FAKE_GRAFANA_NAME=Checkout node workers/grafana/live/fake-grafana.ts 39301
FAKE_GRAFANA_TOKEN=… FAKE_GRAFANA_NAME=Payments node workers/grafana/live/fake-grafana.ts 39302
pnpm call connect::services::register '{"id":"grafana","name":"Grafana","api":{"base_url":"http://localhost:{site}"},"auth":{"type":"api_key","in":"header","name":"Authorization","prefix":"Bearer "},"identity":{"id":"login","name":"name","path":"/api/user"},"site":{"kind":"label","name":"Port","example":"39301"}}'
# Link checkout (site 39301) and payments (site 39302) on the scratch engine console's Accounts
# page, pasting each stand-in's token: connect::accounts::link answers that page alone, and takes
# only a key kept for connect alone.
pnpm call grafana::dashboards::search '{"account":"payments"}'
```

Start the worker before registering the stand-in: the worker registers its own description when it starts. Afterwards remove the accounts (`connect::accounts::remove`), the secrets (`secrets::delete`) and the service (`state::delete` of `grafana` in scope `connect.services`). The worker's settings entry stays.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Grafana is connected, or none has that name | A person links one on connect's page |
| `SignInRequired` | Grafana refused the token, or it is gone from the secret store | A person links a working token |
| `ServiceUnavailable` | Grafana or connect could not be reached | Try again later |
| `ServiceRefused` | Grafana answered with an error, such as 403 for a role without the permission above, or 301 to 308 for a redirect that is not followed: `grafana::api::get` follows one only to a path of Grafana's that it reads itself, and no call the person approved, nor a read it is held to, follows any | Read its `reason`, and `redirected_to`, when it is there, for the other host a redirect leads to. A write that was redirected may have happened: look before sending it again |
| `UnexpectedAnswer` | Grafana answered with something this worker cannot read | For a write, look before sending it again: it may have happened |
| `SilenceTooLong` | A silence longer than `longestSilenceHours` | Ask for a shorter one, or change the setting |
| `AnswerTooLarge` | A drawn dashboard larger than connect hands on | A smaller `width` and `height`, or one panel |
| `NeedsPersonApproval` | The person has not approved exactly this call | Ask through the approval gate; do not retry it unasked |
| `NotWhatWasApproved` | What the call names reads otherwise in Grafana, was not found, comes from a file on Grafana's server, or is a data source of a kind whose answer is not known (`what`, `reason`); nothing was changed | Read it again, and ask with what it says now; what comes from a file, a person changes there |
| `NeedsAnotherRoute` | Grafana's HTTP API does not offer this | Its `route` says what will; nothing was sent |

## Permissions

The reads may be called by agents without approval: the typed ones, `grafana::api::get`, `grafana::dashboards::render` and the planned reads. `grafana::datasources::query` is one of them, though it is a POST, because it sends only `expr`.

Everything else is seen or felt by others: an alarm nobody hears, a note on shared graphs, data changed by a query. So the worker holds each to the person's approval of exactly that call (`person-approval`) and refuses with `NeedsPersonApproval` otherwise. A write refuses a call with a field it does not take, names the field and changes nothing. The person reads one line, for example:

> Silence every alert whose "alertname" is "High latency" in Grafana for 90 minutes: NOBODY is told of them. Comment "Deploying", signed as set in iii. As account "ops"

The line names every field the call sends, with its value, and what the caller wrote stands in quotes in it. A silence none of whose matchers asks for a particular value says ALL ALERTS. A long text is cut where that shows, with its length; people, dashboards, data sources, labels and accounts never are, a character in one that looks like a space or like nothing is written out (`\u00a0`), as is every space after another (`\u0020`), and a call that does not fit in the 256 characters the gate shows is refused, as is a field the function does not take. A uid says nothing to a person, so a call also carries what it stands for (a data source's name, a dashboard's title, a silence's comment and matchers); the worker reads those from Grafana after the approval and fails with `NotWhatWasApproved`, changing nothing, when Grafana has it otherwise.

`grafana::plugins::install` would run new code on the server for everybody, which no approval of one call bounds: it is never offered to agents, and refuses.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Grafana is reached and whose a token is |
| `src/contracts.ts`, `src/shapes.ts` | The functions' contracts and what they return |
| `src/dashboards.ts` | Search, and a dashboard flattened to its panels and their queries |
| `src/datasources.ts` | Data sources, and running a query |
| `src/alerts.ts` | Alert rules, firing alerts, silences |
| `src/annotations.ts` | Annotations |
| `src/silence-contracts.ts`, `src/change-contracts.ts` | Silences, annotations and queries that ask the person |
| `src/asking.ts`, `src/words.ts`, `src/describing.ts` | A contract that asks, its line, and the lines served |
| `src/held.ts` | What a uid in an approved call has to name, read from Grafana before anything changes |
| `src/api-reads.ts`, `src/api-table.ts`, `src/api-writes.ts` | Which paths only read, the writes `grafana::api::send` sends, and how a call is held to them |
| `src/times.ts` | Which times Grafana reads, and how the person reads them |
| `src/patterns.ts` | Whether a silence's pattern matches a text, however the pattern is built; one Alertmanager would read otherwise is refused |
| `src/query-words.ts` | The words in a query that change data, named in the line a person reads |
| `src/known-answers.ts` | The answers `grafana::api::get-through` reads, and the fields kept of each |
| `src/blanking.ts`, `src/query-fields.ts`, `src/secret-names.ts` | What is left out of an answer: the walk through it, which fields of a query are known, and what a name says |
| `src/secrets.ts` | What is null in a contact point's settings |
| `src/handed-over.ts` | The last step of a read: what is secret left out, and where |
| `src/reach.ts`, `src/reach-live.ts` | Any endpoint, a drawn dashboard, and the capabilities that wait for another route |
| `src/keep.ts`, `src/keep-live.ts` | Invitations, contact points and tokens, with their credentials kept out of every answer |
| `src/fields.ts` | Reading Grafana's loosely shaped fields |
| `live/fake-grafana.ts` | A stand-in Grafana for proving the worker on an engine |
| `src/settings.ts` | The settings above |
| `tests/` | The handlers against a stand-in for connect that answers as Grafana does |
