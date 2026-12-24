# planetscale

PlanetScale the platform as functions on the engine: organizations, databases, branches, metrics, Query Insights, backups, roles and deploy requests, for any PlanetScale account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

The worker holds no token and has no settings. It tells connect how PlanetScale signs people in and where its API is, and sends every request through `connect::request`, which adds the account's token.

## Install

```sh
iii call compose::add worker=planetscale worker=connect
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

No settings: PlanetScale accounts are connected through `connect`.

With both workers running, open the Connections page in iii's console and press **Connect PlanetScale**, or hand a person the link from `connect::accounts::sign-in` with `{"service":"planetscale"}`. They sign in at PlanetScale and choose which organizations and databases to allow.

Connect uses a configured operator app for new sign-ins. Otherwise it tries to register a public client with `token_endpoint_auth_method` set to `none` and uses PKCE (S256). PlanetScale's [server metadata](https://api.planetscale.com/.well-known/oauth-authorization-server) advertises a registration endpoint and both `none` and `client_secret_post` for token requests. Its [MCP guide](https://planetscale.com/docs/mcp-server) describes registration for MCP clients. Neither guarantees that PlanetScale will accept this worker's callback or grant the requested access.

With either app, Connect asks for `read_user`, `read_organizations`, `read_organization`, `read_databases`, `organization:read_branches` and `organization:read_backups`. It also asks for everything else on PlanetScale's [list of scopes](https://planetscale.com/docs/api/reference/oauth-access-scopes), and works without what is withheld: when the token response lists scopes, only those six are needed to enable the service. If the response omits the scope field, Connect assumes the requested scopes.

Connect then asks at the consent page only for what PlanetScale gave the app. One that registered itself gets passwords, new databases, deploy requests to read and invoices. PlanetScale keeps writing and deleting branches, opening and deploying deploy requests, backups and members for an app made in the organization's settings: use [your own app](#optional-operator-app) for those.

### Optional operator app

If automatic registration fails, check whether your version of Connections lets you add an optional app before creating one. The **Set up the app** form only appears for services that require an app. PlanetScale uses dynamic registration by default, so that form stays hidden.

To use your own app, follow [PlanetScale's OAuth guide](https://planetscale.com/docs/api/reference/oauth) under **Settings → OAuth applications** in your organization. Register `<public_url>/connect/callback` on the same domain as the app and tick every user and organization scope, since a sign-in asks for all of them. An app that has only the six reads needs the others ticked before its next sign-in. Connect needs the app's client ID and client secret. PlanetScale shows the secret only once.

### Additional permissions

Some functions need additional [permissions](https://planetscale.com/docs/api/reference/oauth-access-scopes) on the target resource. Check the account's grant if PlanetScale returns 403 (`ServiceRefused`). Configuring an app alone does not grant access.

| Function | Additional permission |
| --- | --- |
| `planetscale::roles::list`, `planetscale::roles::get` | `manage_passwords`, which can also create and delete passwords |
| `planetscale::deploy-requests::list`, `planetscale::deploy-requests::get` | `read_deploy_requests` |
| `planetscale::branches::create` | `write_branches` |
| `planetscale::branches::delete` | `delete_branches` for a development branch, `delete_production_branches` for production |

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
| `planetscale::branches::create` | Makes a development branch, which PlanetScale can bill; asks the person |
| `planetscale::branches::delete` | Deletes a branch for good, with its data and access to its backups; asks the person |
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
pnpm --filter connect dev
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
| `NeedsPersonApproval` | Creating or deleting a branch without the person's approval of exactly this call; nothing was sent | Ask in a way the person can approve |
| `NotAsApproved` | The branch is production and the call said it is not, or the other way round; nothing was deleted | Read it again with `planetscale::branches::get` |
| `UnexpectedAnswer` | PlanetScale answered with something this worker cannot read | After `planetscale::branches::create`, look before sending it again: the branch may exist |

## Permissions

Every function but `planetscale::branches::create` and `planetscale::branches::delete` only reads, is marked `readOnly`, and may be called by agents without approval ([`iii-permissions.yaml`](iii-permissions.yaml)). Creating a branch can cost money, and deleting one takes it from everyone who uses it, so each runs only on the person's approval of exactly that call ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)). PlanetScale's answer names no price, so the line says that a branch may be billed, not how much. A deletion says whether the branch is production, and one that is not as said is left alone (`NotAsApproved`). Put both in approval-gate's `always_ask`.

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
