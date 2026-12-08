# jira

Jira issues as functions on the engine: find them by JQL, read one, create, change, move along the workflow, comment and delete, for any Atlassian account connected through [`signalbox-connect`](../connect).

Jira is a service of the Atlassian suite. One Atlassian sign-in serves Jira, Confluence and Jira Service Management, each turned on by itself; turning one on later asks Atlassian only for what it adds. The worker holds no token. It sends every request through `connect::request`, which adds the account's token and renews it.

## Sites

One Atlassian account can reach several sites (`example.atlassian.net`). Every Jira address is `https://api.atlassian.com/ex/jira/<cloud id>/rest/api/3/…`, so the site is part of each call, not of the account: every function takes `site`, a site's name, address or cloud id, and without it uses

1. the `default_site` setting, when the account reaches that site;
2. else the account's only site;
3. else fails with `SiteNotFound`, which lists the sites to choose from.

`jira::sites::list` answers the sites an account reaches.

## Connect an account

Atlassian lets no app register itself for its REST APIs, so whoever runs the engine registers one OAuth 2.0 (3LO) app once at [developer.atlassian.com](https://developer.atlassian.com/console/myapps/):

1. **Create → OAuth 2.0 integration.** Under **Permissions** add the **User identity API** (scope `read:me`) and the **Jira API** with the classic scopes `read:jira-work`, `write:jira-work` and `read:jira-user`. Add the scopes of Confluence and Service Management too when those workers are used; each product's sign-in asks only for its own.
2. **Authorization → Callback URL**: the address `connect::clients::list` shows, `<public_url>/connect/callback`. Atlassian takes HTTPS only.
3. **Distribution**: turn sharing on, or only the app's owner can sign in.
4. Put the app's secret in the token store with `signalbox-connect` as its reader, then `pnpm call connect::clients::set '{"service":"atlassian","client_id":"…","client_secret":"secret://ATLASSIAN_CLIENT_SECRET"}'`.

Then a person opens `<public_url>/connect`, ticks Jira under **Atlassian**, presses **Connect Atlassian** and agrees at Atlassian. An account that already has Confluence shows **Turn on Jira** instead.

```sh
pnpm call connect::accounts::sign-in '{"service":"jira","account":"work"}'   # the link to open
```

A site whose administrator blocks user-installed apps shows "App is blocked by an admin" at consent; the administrator allows user apps or this app under **Admin → Apps → Connected apps**.

### An API token instead of a sign-in

Every function works the same with an account that is a scoped Atlassian API token rather than a sign-in: the addresses are the same, only the credential differs. Such an account cannot list its sites, so its calls name the site (`site: "example"`) or the `default_site` setting does, and the worker reads the site's cloud id from its public `https://<site>.atlassian.net/_edge/tenant_info`, with no credential. Linking a token needs connect to send it as Atlassian's `Basic` email-and-token header within the Atlassian suite; until connect does, accounts are connected by sign-in.

## Functions

Every function takes `account`, the name of a connected Atlassian account (the default without it), and `site` (above).

| Function | Does | Writes |
| --- | --- | --- |
| `jira::sites::list` | The Jira sites the account reaches |  |
| `jira::issues::search` | Issues by JQL, a page at a time |  |
| `jira::issues::get` | One issue, its description as text |  |
| `jira::issues::create` | Create an issue | yes |
| `jira::issues::update` | Change an issue's fields | yes |
| `jira::issues::delete` | Delete an issue for good | yes |
| `jira::transitions::list` | The transitions an issue can take now |  |
| `jira::issues::transition` | Move an issue, by transition or target status, with a comment | yes |
| `jira::comments::list` | Comments, newest first, as text |  |
| `jira::comments::create`, `jira::comments::update`, `jira::comments::delete` | Add, change, remove a comment | yes |
| `jira::projects::list` | Projects the account can see |  |
| `jira::issue-types::list` | The issue types a project can create |  |
| `jira::create-fields::list` | The fields of a type when creating: required, kind, allowed values |  |
| `jira::users::search` | People by name or email, for an account id to assign |  |

Functions that change nothing are marked `readOnly`. Descriptions and comments are written as plain text (blank lines part paragraphs) and read back as text; Jira's rich formatting is not kept. Custom fields go through `fields`, by id, in Jira's own shape; `jira::create-fields::list` says which exist.

```sh
pnpm --filter signalbox-connect dev
pnpm --filter jira dev
pnpm call jira::issues::search '{"jql":"assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC"}'
pnpm call jira::issues::transition '{"key":"PROJ-12","to":"Done","comment":"Shipped."}'
```

## Prove it without an Atlassian account

`tests/stand-in.ts` is Atlassian on this machine: a consent page that agrees at once, a token endpoint whose refresh tokens rotate, `/me`, the site list and the fake Jira. `ATLASSIAN_STAND_IN` points the suite's description at it, for connect and this worker alike; it is for proofs only, and an account connected to it never reaches Atlassian.

```sh
node workers/jira/tests/stand-in.ts 4610
ATLASSIAN_STAND_IN=http://127.0.0.1:4610 pnpm --filter signalbox-connect dev
ATLASSIAN_STAND_IN=http://127.0.0.1:4610 pnpm --filter jira dev
pnpm call connect::clients::set '{"service":"atlassian","client_id":"stand-in","client_secret":"secret://STAND_IN_SECRET"}'
pnpm call connect::pages::start '{"headers":{},"query_params":{"service":"jira","account":"proof"}}'
# open the location it answers; the stand-in sends it back to connect's callback
pnpm call jira::issues::search '{"account":"proof","jql":"project = PROJ"}'
```

## Settings

| Setting | Default | What it changes |
| --- | --- | --- |
| `default_site` | empty | The site a call uses when it names none and the account reaches several, or always for an API token account |
| `page_size` | `25` | How many a list answers when the call does not say (1 to 100) |

`pnpm call configuration::set '{"id":"jira","value":{"default_site":"example","page_size":25}}'`

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Atlassian account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Jira is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Atlassian or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Jira answered with an error, such as 404 for an unknown issue or 400 for a field it refuses | Read its `reason` |
| `UnexpectedAnswer` | Jira answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `SiteNotFound` | The site named is not one the account reaches, or it reaches several and none was named | Pass `site`, or set `default_site` |
| `ChoiceNotFound` | A transition or issue type named that the issue or project does not offer | Its message lists the ones there are |

## Permissions

Reads may run without approval. Everything marked "yes" above writes in the person's name, where colleagues see it, and needs approval: `iii-permissions.yaml` lists only the reads.

## What it does not do yet

Attachments (uploads need a binary body and the `X-Atlassian-Token` header, which `connect::request` does not carry yet), worklogs, watchers, links between issues, sprints and boards (Jira Software's own API), and Jira's administration. Signalbox's generated tools covered Jira's whole REST API; those come back through an importer of Atlassian's OpenAPI documents, not by hand.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Jira in the Atlassian suite: its scopes, through `atlassian` |
| `src/contracts.ts` | The functions' contracts and the shapes of an issue, a comment and a transition |
| `src/site.ts`, `src/settings.ts` | Which site a call goes to; the settings |
| `src/issues.ts`, `src/comments.ts`, `src/meta.ts` | The handlers |
| `src/functions.ts`, `src/index.ts` | Everything served, and the worker |
| `tests/fake-jira.ts` | A stand-in for Jira's REST API, from Atlassian's published shapes |
| `tests/functions.test.ts` | The handlers against a stand-in for connect and the fake Jira |
| `tests/stand-in.ts` | The fake Jira and an OAuth server over HTTP, for a proof on an engine |
