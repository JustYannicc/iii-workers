# grafana

A Grafana as functions on the engine: dashboards and the queries behind their panels, queries against its data sources (Prometheus, Loki and the rest), its alert rules and the alerts firing now, annotations, and silences. It works with any Grafana connected through [`connect`](../connect), a Grafana Cloud stack or one you run yourself.

The worker holds no token. It tells connect how Grafana is reached, and sends every request through `connect::request`, which adds the account's token.

iii's own [`iii-observability`](https://iii.dev/docs/creating-workers/observability) (`engine::traces::*`, `engine::logs::*`, `engine::metrics::*`, `engine::alerts::*`) and the stock `system` and `sentinel` workers watch iii and the machine it runs on. This worker reads a Grafana; none of them does. The engine can also send its own telemetry to a Grafana Cloud stack by OTLP, with `exporter: both` and an endpoint in `iii-observability`'s configuration; that needs no worker.

Grafana also ships an MCP server, [`mcp-grafana`](https://github.com/grafana/mcp-grafana), which iii's stock `mcp-client` can carry. It covers far more than this worker (label and metric discovery, Pyroscope, OnCall, incidents, Sift investigations, dashboard editing), and stays current with Grafana. What it lacks here: it is a separate Go process to run and keep, its token lives in that process's environment or in `mcp-client`'s configuration rather than in connect's accounts and the secret store, its answers are text rather than typed outputs an automation can rely on, and its writes are not told apart from its reads unless it is started with `--disable-write`. This worker is the small typed core; for the long tail, run `mcp-grafana` with `--disable-write` beside it.

## Connect a Grafana

1. In Grafana, under **Administration → Users and access → Service accounts**, add a service account with the **Viewer** role and give it a token. Viewer reads dashboards, runs the queries behind them and reads alert rules and alerts. The rest needs more, and which role holds which permission differs between Grafana versions: the table below names the permission each function needs, and a function the role lacks fails with `ServiceRefused` 403. Grant what you want an agent to do.
2. Put the token in the engine's secret store and allow `connect` to read it.
3. Open `<public_url>/connect`, give the account a name, the Grafana's address (`your-stack.grafana.net`, or `grafana.example.com` for your own) and the token's place, such as `secret://GRAFANA_TOKEN`, and press **Link Grafana key**. The token itself is never typed on the page or into a chat.

An agent can link one the same way:

```sh
pnpm call connect::accounts::link '{"service":"grafana","site":"your-stack.grafana.net","secret":"secret://GRAFANA_TOKEN"}'
```

Connect checks the token by asking Grafana who it belongs to (`GET /api/user`), so a wrong address or a dead token is caught when it is linked. Every address is its own account; each takes its own token.

The address is a host name only: a Grafana served under a path (`example.com/grafana`) or on a port other than 443 cannot be connected.

**Connect does not keep an address per account yet.** `src/service.ts` describes Grafana the way connect will take it, with `site` and `https://{site}`. A connect without it registers the description as written, ignores `site`, and fails every link with `SignInFailed`, since `{site}` is no address. The functions and tests do not depend on it.

## Functions

Every function takes `account`, the name of a connected Grafana, and uses the default one without it.

| Function | Does | Grafana permission it needs |
| --- | --- | --- |
| `grafana::dashboards::search` | Dashboards by title words, tag, folder or starred | `dashboards:read` |
| `grafana::dashboards::get` | One dashboard: panels with the queries behind each, variables, time range | `dashboards:read` |
| `grafana::datasources::list` | Data sources and their uids | `datasources:read` |
| `grafana::datasources::query` | One PromQL or LogQL query, frames as columns | `datasources:query` |
| `grafana::datasources::run` | One query model as given: SQL, InfluxQL, Graphite, a panel's (a write) | `datasources:query` |
| `grafana::alert-rules::list` | Alert rules with their state and health | `alert.rules:read` |
| `grafana::alert-rules::get` | One alert rule in full | `alert.rules:read` and `folders:read` on current Grafanas, `alert.provisioning:read` on older ones |
| `grafana::alerts::list` | Alerts firing now, with the silences that cover them | `alert.instances:read` |
| `grafana::annotations::list` | Annotations in a range, by dashboard or tag | `annotations:read` |
| `grafana::annotations::create` | Write an annotation (a write) | `annotations:create` |
| `grafana::silences::create` | Silence matching alerts for some minutes (a write) | `alert.instances:create` |
| `grafana::silences::expire` | End a silence (a write) | `alert.instances:write` |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter grafana dev
pnpm call grafana::dashboards::search '{"query":"api"}'
pnpm call grafana::datasources::query '{"datasource":"prom","expr":"sum(rate(http_requests_total[5m]))","from":"now-6h"}'
```

Both query functions send one query to Grafana's `/api/ds/query`, as a panel does. `grafana::datasources::query` sends only `expr`, which Prometheus and Loki read and SQL data sources ignore, so it is a read that cannot change anything. `grafana::datasources::run` sends a query model as given (a panel's `model` from `grafana::dashboards::get`, or `rawSql` for a SQL data source); a SQL data source whose database user may write would run an `UPDATE` too, so it needs approval like any write. Grafana fills in its built-in variables (`$__interval`, `$__rate_interval`); a dashboard's own variables (`$job`) are sent as written. A query Grafana refuses (bad PromQL, say) is not a failure of the function: its reason comes back in `error`.

Each answer is cut to at most `frames` frames (series) of at most `rows` rows; `frameCount` and `truncated` say what was left out. The whole answer still travels from Grafana through connect first, so aggregate a query over many series (`sum by (job)`) rather than asking for all of them.

Alerting is Grafana's own: Grafana-managed rules and its built-in Alertmanager. Rules evaluated in a Prometheus, Mimir or Loki ruler and alerts in an external Alertmanager are not read.

## Settings

| Setting | Default | For |
| --- | --- | --- |
| `queryRows` | `500` | Rows of each frame the query functions return when the caller does not say |
| `longestSilenceHours` | `168` | The longest silence `grafana::silences::create` sets; longer ones fail with `SilenceTooLong` |
| `silenceAuthor` | `an agent` | Who a silence says created it when the caller does not say |

```sh
pnpm call configuration::set '{"id":"grafana","value":{"longestSilenceHours":24}}'
```

## Prove it on an engine

`live/fake-grafana.ts` is a stand-in Grafana on this machine that answers every request the worker sends as Grafana's API does, and accepts only the token it is started with. With connect and this worker running against the engine in `III_URL`: start it with a throwaway token, put the same token in the secret store as `GRAFANA_PROOF_TOKEN` for `signalbox-connect`, register the service with connect at `http://127.0.0.1:39300` instead of `https://{site}` (the one address connect takes in plain HTTP), link it, and call the functions:

```sh
FAKE_GRAFANA_TOKEN=… node workers/grafana/live/fake-grafana.ts 39300
pnpm call connect::services::register '{"id":"grafana","name":"Grafana","api":{"base_url":"http://127.0.0.1:39300"},"auth":{"type":"api_key","in":"header","name":"Authorization","prefix":"Bearer "},"identity":{"id":"login","name":"name","path":"/api/user"}}'
pnpm call connect::accounts::link '{"service":"grafana","account":"proof","secret":"secret://GRAFANA_PROOF_TOKEN"}'
pnpm call grafana::alerts::list '{"account":"proof"}'
```

Afterwards remove the account (`connect::accounts::remove`), the secret (`secrets::delete`) and the service (`state::delete` of `grafana` in scope `connect.services`). The worker's settings entry stays.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Grafana is connected, or none has that name | A person links one on connect's page |
| `SignInRequired` | Grafana refused the token, or it is gone from the secret store | A person links a working token |
| `ServiceUnavailable` | Grafana or connect could not be reached | Try again later |
| `ServiceRefused` | Grafana answered with an error, such as 403 for a role without the permission above | Read its `reason` |
| `UnexpectedAnswer` | Grafana answered with something this worker cannot read | For a write, look before sending it again: it may have happened |
| `SilenceTooLong` | A silence longer than `longestSilenceHours` | Ask for a shorter one, or change the setting |

## Permissions

The eight reads may be called by agents without approval; `grafana::datasources::query` is one of them, though it is a POST, because it sends only `expr`. `grafana::datasources::run` may change data behind a SQL data source, and writing an annotation and creating or expiring a silence change the Grafana: those four need approval (`iii-permissions.yaml`).

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Grafana is reached and whose a token is |
| `src/contracts.ts`, `src/shapes.ts` | The functions' contracts and what they return |
| `src/dashboards.ts` | Search, and a dashboard flattened to its panels and their queries |
| `src/datasources.ts` | Data sources, and running a query |
| `src/alerts.ts` | Alert rules, firing alerts, silences |
| `src/annotations.ts` | Annotations |
| `src/settings.ts` | The settings above |
| `tests/` | The handlers against a stand-in for connect that answers as Grafana does |
