# planetscale

PlanetScale the platform as functions on the engine: organizations, databases, branches, metrics, Query Insights, backups, roles and deploy requests, for any PlanetScale account connected through [`signalbox-connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

The worker holds no token and has no settings. It tells connect how PlanetScale signs people in and where its API is, and sends every request through `connect::request`, which adds the account's token.

## Install

```sh
iii call compose::add worker=planetscale worker=signalbox-connect
```

## Quickstart

With an account connected (below):

```sh
iii call planetscale::organizations::list
# { "organizations": [ { "name": "acme", "plan": "…", "database_count": …, … } ], "next_page": null }

iii call planetscale::databases::list organization=acme
# { "databases": [ { "name": "app-db", "kind": "…", "default_branch": "main", "ready": true, … } ], "next_page": null }

iii call planetscale::metrics::get organization=acme database=app-db branch=main period=1h
# { "start_date": "…", "end_date": "…", "interval": …, "series": [ { "metric": "…", "label": "…", "labels": { … }, "points": [ [ <unix seconds>, <value> ], … ] } ] }
```

## Configuration

No settings: PlanetScale accounts are connected through `signalbox-connect`.

With both workers running, open `<public_url>/connect`, name the account and press **Connect PlanetScale**, or hand a person the link from `connect::accounts::sign-in` with `{"service":"planetscale"}`. They sign in at PlanetScale and choose which organizations and databases to allow.

Nobody has to create an OAuth app first. PlanetScale lets an app register itself ([RFC 7591](https://datatracker.ietf.org/doc/html/rfc7591)): its server metadata at `https://api.planetscale.com/.well-known/oauth-authorization-server` names a registration endpoint, and its [MCP documentation](https://planetscale.com/docs/mcp-server) describes every MCP client signing in that way. A self-registered app is granted PlanetScale's own default set of scopes, whatever it asks for at registration. That set holds every scope this worker asks for (`read_user`, `read_organizations`, `read_organization`, `read_databases`, `organization:read_branches`, `organization:read_backups`) and password management, but not `write_branches`, `delete_branches` or the organization-wide `read_deploy_requests`.

Connect turns the service on only when the sign-in granted every scope it asks for. Functions that need more fail with PlanetScale's own 403 (`ServiceRefused`) on an account that lacks it:

| Function | Needs, beyond what is asked | Self-registered sign-in |
| --- | --- | --- |
| `planetscale::roles::list`, `planetscale::roles::get` | a password scope, such as `manage_passwords` | granted by default |
| `planetscale::deploy-requests::list`, `planetscale::deploy-requests::get` | `read_deploy_requests` | only per database |
| `planetscale::branches::create` | `write_branches` | not granted |
| `planetscale::branches::delete` | `delete_branches` | not granted |

`manage_passwords` is not asked for because it can also make and delete passwords, and nothing else here needs it.

To create and delete branches, whoever runs the engine registers an OAuth app at PlanetScale (organization **Settings → OAuth applications**, redirect `<public_url>/connect/callback`; PlanetScale wants the redirect on the app's own domain) and gives it to connect with `connect::clients::set` as connect's README describes. Its scopes are chosen on the app, so give it the six scopes above plus `organization:manage_passwords`, `organization:read_deploy_requests`, `organization:write_branches` and `organization:delete_branches`: an app without one of the six makes every sign-in fail. Connect then uses that app for new sign-ins.

## The data in a database is iii's `database` worker

This worker runs no SQL. Querying a PlanetScale database, reading its schema and watching its rows is what iii's stock [`database`](https://github.com/iii-hq/workers/tree/main/database) worker does for any Postgres or MySQL server, and a PlanetScale database is one more connection of it. With a PlanetScale role (Postgres) or password (Vitess) kept in the secret store, readable by `database`:

```yaml
databases:
  app-db:
    driver: postgres # mysql for a Vitess database
    host: <the role's access_host_url>
    port: 5432
    user: <the role's username>
    password: secret://APP_DB_PASSWORD
    database: postgres
    tls: { mode: verify-full }
```

Then `database::query {"db":"app-db","sql":"…"}` and every other `database::*` function works on it, and anything written against `database` works on PlanetScale unchanged. `planetscale::roles::list` gives the host and user name; the password PlanetScale shows once, when the role or password is made.

## Functions

Every function takes `account`, the name of a connected PlanetScale account, and uses the default account without it. Most take `organization`, `database` and `branch`, the names the list functions give.

| Function | Does |
| --- | --- |
| `planetscale::organizations::list` | The organizations the account can see |
| `planetscale::databases::list`, `planetscale::databases::get` | An organization's databases, and one database |
| `planetscale::branches::list`, `planetscale::branches::get` | A database's branches, and one branch |
| `planetscale::branches::create` | Makes a development branch (write) |
| `planetscale::branches::delete` | Deletes a branch for good (write) |
| `planetscale::metrics::get` | A branch's metrics over a period, as time series |
| `planetscale::metrics::instant` | A branch's current values per pod |
| `planetscale::metrics::queries` | Time series for one query pattern, or the top ones |
| `planetscale::insights::queries` | Query Insights: a branch's query patterns, ranked |
| `planetscale::insights::errors` | The query errors a branch saw |
| `planetscale::changes::list`, `planetscale::changes::get` | A branch's change requests (resizes, replicas, versions, parameters) |
| `planetscale::parameters::list` | A Postgres branch's cluster parameters |
| `planetscale::roles::list`, `planetscale::roles::get` | A Postgres branch's roles, without passwords |
| `planetscale::backups::list` | A branch's backups |
| `planetscale::deploy-requests::list`, `planetscale::deploy-requests::get` | A database's deploy requests |
| `planetscale::cluster-sizes::list` | The cluster sizes an organization can use, with prices when asked |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter planetscale dev
pnpm call planetscale::organizations::list
pnpm call planetscale::metrics::get '{"organization":"acme","database":"app-db","branch":"main","metrics":["queries","latency_p99"],"period":"1h"}'
```

Metric names are PlanetScale's own (`queries`, `latency_p99`, `planetscale_pods_cpu_util_percentages`, …); its [metrics reference](https://planetscale.com/docs/api/reference/get_branch_metrics) lists them. Without `metrics` PlanetScale picks its default set.

**Never a credential.** Connect removes `password`, `plain_text`, `connection_strings` and `database_url` from every answer before this worker sees it, and the outputs carry none of them. That is why there is no function to create a role or a password: PlanetScale shows the secret once, in that answer, and it belongs in the secret store for `database`, not in a function's output. Making one that lands there needs connect to store a field of an answer instead of passing it on, which it cannot yet.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No PlanetScale account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | PlanetScale ended the sign-in, or the person removed the app | A person signs in again |
| `ServiceUnavailable` | PlanetScale or connect could not be reached | Try again later |
| `ServiceRefused` | PlanetScale answered with an error; 403 when the sign-in did not grant what the function needs | Read its `reason` |
| `UnexpectedAnswer` | PlanetScale answered with something this worker cannot read | After `planetscale::branches::create`, look before sending it again: the branch may exist |

## Permissions

Every function but `planetscale::branches::create` and `planetscale::branches::delete` only reads, is marked `readOnly`, and may be called by agents without approval ([`iii-permissions.yaml`](iii-permissions.yaml)). The two branch functions act in the person's name and need approval.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How PlanetScale signs people in, which scopes are asked for, whose an account is |
| `src/fields.ts`, `src/schemas.ts` | The input fields the functions share, and PlanetScale's answers cut to the fields kept |
| `src/contracts.ts`, `src/performance-contracts.ts` | The contracts: what an account has, and how a branch is doing |
| `src/inventory.ts`, `src/performance.ts` | Their handlers, one connect request each |
| `src/paths.ts` | Where each thing lives in PlanetScale's API |
| `src/request.ts` | The two reads every handler makes, one thing or one page, with where it looked on the wide event |
| `tests/` | The handlers against a stand-in for connect, with answers in the shapes of PlanetScale's OpenAPI document |
