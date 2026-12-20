# vercel

Vercel's teams, projects, deployments, build logs and environment variable names as functions on the engine, for any Vercel access token linked through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). Every function only reads.

The worker holds no token and has no settings. It tells connect how Vercel is reached, and sends every request through `connect::request`, which adds the account's token.

## Install

```sh
iii call compose::add worker=vercel worker=connect
```

## Quickstart

With a token linked (below):

```sh
iii call vercel::deployments::list project=shop state=ERROR limit=5
# { "deployments": [ { "id": "dpl_…", "readyState": "ERROR", "url": "shop-abc123.vercel.app", "commit": { "ref": "main", … }, … } ], "next_cursor": "…" }

iii call vercel::deployments::events deployment=dpl_…
# { "events": [ { "type": "stderr", "text": "…", "created": 1765180800000 }, … ] }
```

## Configuration

No settings: Vercel access tokens are linked through `connect`.

Create an access token at Vercel (Account Settings, Tokens). Its scope decides what it reaches:

| Scope | Reaches | Linkable here |
| --- | --- | --- |
| Full Account | the personal account and every team the user belongs to | yes |
| A team | that team's projects | yes, as far as is known (see below) |
| A project | that one project | no: Vercel refuses it the user lookup connect checks a token with |

Put the token in the engine's secret store and allow `connect` to read it. Then open the Connections page in iii's console, give the account a name and the token's place, such as `secret://VERCEL_TOKEN`, and press **Link Vercel key**. Connect asks Vercel whose the token is (`GET /v2/user`) before it keeps the account, so a wrong or expired token is refused there. The token itself is never typed on the page or into a chat.

An agent can link one the same way:

On the Connections page in iii's console, under the service, give the key: the console keeps it in the secret store with connect as its only reader, the one kind of key connect links (`connect::accounts::link` is the page's alone).

One person is one account: connect refuses a second token of the same Vercel user under another name. For several teams, link one full-account token and name the team on each call.

## Which team a call is about

Team scope is a value of each call, `team`, not of the account. One full-account token reaches every team its user belongs to, and the team is what changes from one question to the next ("what failed in the shop", "what is live for the client"). Vercel takes it as a query value on each request, which is where the worker puts it: an id starting with `team_` as `teamId`, anything else as `slug`. Left out, the token's own scope applies: a team-scoped token's team, or a full-account token's default team (`defaultTeamId` from `vercel::user::get`, chosen in Vercel's settings).

A team per account would need connect to keep a query value per account, and to let one Vercel user be several accounts. It does neither, and a team-scoped token already gives the same thing on Vercel's side.

## Functions

Every function takes `account`, the name of a linked token, and uses the default account without it. All but `vercel::user::get` and `vercel::teams::list` take `team`.

| Function | Does | Vercel |
| --- | --- | --- |
| `vercel::user::get` | Whose the token is, and its default team | `GET /v2/user` |
| `vercel::teams::list` | The user's teams | `GET /v2/teams` |
| `vercel::projects::list` | A team's projects, optionally by name | `GET /v10/projects` |
| `vercel::projects::get` | One project: repository, latest deployments, the deployment serving each environment | `GET /v9/projects/{idOrName}` |
| `vercel::deployments::list` | A team's deployments, newest first, by project, environment, state or branch | `GET /v7/deployments` |
| `vercel::deployments::get` | One deployment by id or address: state, error, commit, addresses | `GET /v13/deployments/{idOrUrl}` |
| `vercel::deployments::events` | A deployment's build log; the last 200 lines unless asked otherwise, oldest first | `GET /v3/deployments/{idOrUrl}/events` |
| `vercel::env::list` | A project's environment variables: names, kinds, environments; never values | `GET /v10/projects/{idOrName}/env` |

Lists come in pages: `next_cursor` goes back as `cursor`. A deployment's commit (`ref`, `sha`, `message`) is gathered from Vercel's `meta`, whichever git host it names.

```sh
pnpm --filter connect dev
pnpm --filter vercel dev
pnpm call vercel::deployments::list '{"project":"shop","limit":5}'
```

## What never comes out

Vercel puts environment variable values in a project's `env` and in the env list, and deploy hook addresses, which deploy on a bare POST, in a project's `link`. Projects also carry their automation bypass secrets in `protectionBypass`. The service description asks connect to withhold `value`, `vsmValue`, `legacyValue`, `encryptedValue`, `deployHooks` and `protectionBypass` from every Vercel answer, so none of those fields reaches this worker, its wide events or its callers. Withholding is by field name across all of Vercel's answers: a later function that needs a field called `value` (a DNS record, an Edge Config item) needs that narrowed first.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | The requested account is missing or there is no default | Check `available` for the intended `account`. Add a missing account under **Connections** → **Vercel** |
| `SignInRequired` | Connect needs a working token for this account | In **Connections**, choose **Reconnect** on that Vercel account's row and enter a working token |
| `ServiceUnavailable` | Vercel or connect could not be reached | Try again later |
| `ServiceRefused` | Connect reports the HTTP `status` and its own `reason`. It omits Vercel's message | For a 403, check the intended `team` and the account's access. A 403 alone identifies neither the owning team nor an expired token |
| `UnexpectedAnswer` | Vercel answered with something this worker cannot read | Report it; Vercel may have changed a field |

## Permissions

Every function only reads and none returns a secret, so agents may call them all without approval. See `iii-permissions.yaml`.

## Not here

Vercel's API has several hundred operations; these eight read what is deployed and why it failed. Deploying, cancelling, promoting, rolling back, domains, DNS, Edge Config, log drains, firewall, analytics and the rest come back with connect's importer for generated tools, or as functions written here when wanted; anything that changes Vercel then needs approval. A write that ships something ends in `::deploy` or `::promote`, as iii's own deploy does (`iii-cloud::deploy`), so iii's `opengantry`, which treats those endings as promote-class, gates it like any other deploy.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Vercel is reached, whose a token is, what is withheld |
| `src/contracts.ts` | The functions' contracts and the shapes they return |
| `src/functions.ts` | The handlers, and how Vercel's answers become those shapes |
| `tests/` | The handlers against a stand-in for connect, with answers shaped as Vercel's reference shows |
