---
name: planetscale
description: >-
  Reads a person's PlanetScale organizations, databases and branches, and how each branch is doing: metrics, Query Insights, backups, roles and change requests. Use it when a person asks about their PlanetScale databases or why one is slow or failing.
---

# planetscale

This worker turns PlanetScale's API into functions. Each one acts as one PlanetScale account that a person connected through `connect` by signing in at PlanetScale; the worker itself holds no token. A person can connect several accounts and name each, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

Most questions start from names: `planetscale::organizations::list` gives the organizations, `planetscale::databases::list` the databases of one, `planetscale::branches::list` the branches of one database. The other functions take those names as `organization`, `database` and `branch`. For a slow or failing database, look at its production branch's metrics and Query Insights first.

It needs `connect` running on the same engine and at least one connected PlanetScale account.

## When to Use

- A person asks which PlanetScale databases or branches they have, or what state one is in.
- A database is slow, busy or failing: branch metrics over time, the current disk and connection values, the worst query patterns and the query errors.
- A person asks about backups, roles, cluster parameters, a resize or other change request, or open deploy requests.
- A person wants to query a PlanetScale database: find its host and role here (`planetscale::roles::list`), then query it through `database`.
- A person wants a development branch made or removed: `planetscale::branches::create` and `planetscale::branches::delete`, which need approval.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

Query Insights gives one page. When `more` is true, other query patterns or errors may exist. Narrow the period or filter with `q`.

- It is PlanetScale the platform, never the data in a database: it runs no SQL. Querying a PlanetScale database, its tables and its rows is iii's `database` worker, where the database is a connection like any Postgres or MySQL server (`database::query` with that connection's name as `db`).
- It never returns a password or a connection string. It cannot create roles or passwords, because their secret would pass through the call.
- Connect tries public client registration unless an operator app is configured. If registration fails, have the operator check whether Connections offers optional app setup before creating an app. Never ask for a client secret or token.
- Check the account's permissions for the target resource if branches, roles or deploy requests return `ServiceRefused` with status 403. The registration method alone does not tell you which permissions were granted.
- Deploying, approving or closing deploy requests, changing parameters, resizing, and everything else PlanetScale's API offers are not here.

## Functions

- `planetscale::organizations::list` — the organizations the account can see.
- `planetscale::databases::list`, `planetscale::databases::get` — an organization's databases, and one database.
- `planetscale::branches::list`, `planetscale::branches::get` — a database's branches, and one branch with its state, size and region.
- `planetscale::branches::create`, `planetscale::branches::delete` — make a development branch, or delete one for good, with access to its backups.
- `planetscale::metrics::get` — a branch's metrics over a period, as time series.
- `planetscale::metrics::instant` — a branch's current values, such as disk use and connections, per pod.
- `planetscale::metrics::queries` — time series for one query pattern, or the top patterns.
- `planetscale::insights::queries` — a branch's query patterns with counts, rows and latency, ranked.
- `planetscale::insights::errors` — the query errors a branch saw.
- `planetscale::changes::list`, `planetscale::changes::get` — a branch's change requests (resizes, replicas, versions, parameters), and one of them before and after.
- `planetscale::parameters::list` — a Postgres branch's cluster parameters and their values.
- `planetscale::roles::list`, `planetscale::roles::get` — a Postgres branch's roles, without passwords.
- `planetscale::backups::list` — a branch's backups.
- `planetscale::deploy-requests::list`, `planetscale::deploy-requests::get` — a database's deploy requests, and one by its number.
- `planetscale::cluster-sizes::list` — the cluster sizes an organization can use, with prices when asked.
