# vercel

Vercel's teams, projects, deployments, build logs and environment variable names as functions on the engine, for any Vercel access token linked through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), and an [event](#events) when a deployment is created, ready, failed, canceled or promoted. Every function only reads.

The worker holds no token. It tells connect how Vercel is reached, and sends every request through `connect::request`, which adds the account's token.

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

Settings, for the [event](#events) alone; edits apply without a restart:

| Setting | Default | What it does |
| --- | --- | --- |
| `pollSeconds` | `60` | Seconds between two looks at an account while something observes the event (30 to 3600) |
| `eventAccounts` | empty | The accounts that are looked at, by their names on the Connections page; empty for every connected Vercel account |
| `dueLimit` | `1000` | Changes that may wait to go out before a look is held |
| `eventAttempts` | `5` | Tries at a change whose delivery may have landed, before it is passed over |

Vercel access tokens are linked through `connect`.

Create an access token at Vercel (Account Settings, Tokens) with the scope **Full Account** and no expiration. Its scope decides what it reaches:

| Scope | Reaches | Linkable here |
| --- | --- | --- |
| Full Account | the personal account and every team the user belongs to | yes |
| A team | that team's projects | yes, as far as is known (see below) |
| A project | that one project | no: Vercel refuses it the user lookup connect checks a token with |

Open **Connections** in iii's console. Select **Vercel**, paste the token in the key field and press **Connect Vercel**. Connect checks the token with Vercel (`GET /v2/user`) before saving the account. Keep the token out of chat and commands.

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

## Events

`vercel::on-deployment-changed` is called once for each step a deployment takes, in every team of a connected account:

| `kind` | When | `at` |
| --- | --- | --- |
| `created` | Vercel took it in | when it was created |
| `ready` | It is built. That [does not say that production serves it](https://vercel.com/docs/rest-api/deployments/list-deployments) | when it got ready |
| `failed` | It ended in an error | left out: Vercel's list gives no time |
| `canceled` | Somebody stopped it, or Vercel skipped the build ([Ignored Build Step](https://vercel.com/docs/project-configuration/project-settings#ignored-build-step)) | left out |
| `promoted` | Production is served by it: by itself after its build, once somebody promoted a staged one, or at the end of a [rolling release](https://vercel.com/docs/rolling-releases) | left out |

Each carries `account`, `team` (its id), `project_id`, `deployment_id`, `target` (`production`, `preview`, or `custom` for an environment of the project's own) and `event_id`. `by_account` says whether the account's own user created the deployment; it is left out for `promoted`, since Vercel does not say who did that. No address, project name, branch, commit or person: read those with `vercel::deployments::get`, which takes the event's own fields.

```ts
worker.registerFunction("triage::on-failed", async ({ input }) => {
  await triage(input.account, input.team, input.deployment_id);
  return null;
});
worker.observe(
  {
    function_id: "vercel::on-deployment-changed",
    filters: { "input.kind": { $eq: "failed" } },
    capture: ["input"],
  },
  "triage::on-failed"
);
```

Vercel's webhooks need an address Vercel can reach, so the worker asks every `pollSeconds`, only while something observes. `vercel::on-deployment-changed::poll` is that look; call it to look now, unless Vercel asked for a wait.

| Request | How many |
| --- | --- |
| A team's list, 50 at a time | 1 for each team at each look |
| Those not over yet, or staged, that the list no longer shows, 10 at a time by id | none when there are none, at most 6 for each team at each look, and 5 more for those whose request failed |
| The teams, and which is the default one | 2 every ten minutes |

With three teams and nothing under way that is about 190 requests an hour, 3 a minute. Vercel allows a user [1,000 lists of deployments a minute](https://vercel.com/docs/limits#rate-limits). Requests of one look go one after another with a pause. When Vercel refuses for its limit (429), the account waits as long as `Retry-After` asks, and longer after each refusal in a row, up to 30 minutes. In the middle of a look, what was read is kept (`stopped_early`), and the account is asked nothing (`still_waiting`) until the wait is over, a minute where Vercel names none and an hour at most.

What a subscriber may rely on:

- **At least once.** The cursor in `state` moves only after every change behind it was sent: act once per `event_id`. It is the account, the deployment and how far it had come (1 created, 2 over, 3 promoted), the same in every copy of the worker.
- **Every step has an event of its own,** also when several happened between two looks. A deployment's end is told once: should one that is over ever end again in another way, that is not reported. A redeploy, and a preview that is [promoted to production](https://vercel.com/docs/deployments/promoting-a-deployment), is a new deployment with an id of its own.
- **A long build is followed.** Vercel lists deployments by when they were created, so one that is not over is asked for by its id until it is, and a production build that is ready but staged until it is promoted. That lasts 30 days, as long as Vercel [keeps deployments by default](https://vercel.com/docs/deployment-retention) on Hobby and Pro, for the newest 500 of a team. At one look up to 40 builds of a team are asked for, the newest 10 staged ones, and 10 other staged ones in turn: with 200 staged, the promotion of an old one is told up to 19 looks later. A request that fails costs only those in it (`follow_failed`): they go to the end of the line, and those of one such request a look are then asked for one by one, five at a look.
- **What is not reported.** A first look starts from now, and follows what is under way among a team's newest 100. A rollback, and a second promotion of the same deployment: Vercel leaves [`PROMOTED` on it](https://vercel.com/docs/rest-api/deployments/list-deployments) when another takes over. Aliases, domains and checks. A deployment that was deleted before it was over, or that Vercel leaves out of its answers for a day and more. One Vercel blocks, such as for a commit author without a seat, is `created` and nothing more while it stays blocked, never `failed`. While a rolling release sends only part of production's traffic to a deployment, nothing more than `ready` is told, and an abort is not reported. One that turns up in Vercel's list more than two minutes after it was created.
- **Every team gets its turn.** The one asked longest ago is first, and one that hangs or fails is asked ever less often, up to every 30 minutes, and goes on from where it stood; `team_failed` is on the look's wide event. A team the account joins is noticed within ten minutes and starts from now then.
- **While nothing observes, nothing is lost** that Vercel still lists: the first subscriber back gets what happened since, 50 deployments a request. While others observe, one that is away misses what they got.
- **An account is a person at Vercel.** When its name is given to another, the event starts from now there (`account_changed`). Renamed, it starts from now under its new name. Two accounts that reach one team each report its deployments.
- **Gone with the account.** The cursor and what is due behind it are deleted from `state` when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts). The cursor holds ids, times and steps.
- **Bounded.** A change the engine refused stays due until it goes out; one that may have been sent is tried `eventAttempts` times, then passed over with `gave_up`. While `dueLimit` changes wait, the look is held and says `due_full`. A deployment that cannot be read is named under `unreadable` and passed over.

`live/events.ts` proves it on a scratch engine against a Vercel in memory: two accounts with several teams, one slow and one that always fails, a build that began long before, and a restart of the worker, each step once, with no word of a deployment in an event, the engine's logs or what is kept. How Vercel's lists behave is from its documentation; no connected account was used.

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

Every function only reads and none returns a secret, so agents may call them all without approval. `vercel::on-config-change` re-reads the settings, `vercel::on-account-removed` deletes what is kept about a removed account, and the event's poll asks Vercel on the worker's own clock; agents may call none of them. See `iii-permissions.yaml`.

## Not here

Vercel's API has several hundred operations; these eight functions read what is deployed and why it failed. Deploying, cancelling, promoting, rolling back, domains, DNS, Edge Config, log drains, firewall, analytics and the rest come back with connect's importer for generated tools, or as functions written here when wanted; anything that changes Vercel then needs approval. A write that ships something ends in `::deploy` or `::promote`, as iii's own deploy does (`iii-cloud::deploy`), so iii's `opengantry`, which treats those endings as promote-class, gates it like any other deploy.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Vercel is reached, whose a token is, what is withheld |
| `src/contracts.ts` | The functions' contracts and the shapes they return |
| `src/functions.ts` | The handlers, and how Vercel's answers become those shapes |
| `src/event-contracts.ts`, `src/events.ts` | The event, and a look at an account: its teams in turn, its time, Vercel's limit |
| `src/account-teams.ts`, `src/team-deployments.ts`, `src/deployment-steps.ts` | Which teams an account has, how one is read on, and what a deployment says |
| `src/settings.ts` | The settings |
| `live/` | The proof of the event on a scratch engine |
| `tests/` | The handlers and the event against a stand-in for connect, with answers shaped as Vercel's reference shows |
