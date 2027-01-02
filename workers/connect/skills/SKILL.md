---
name: connect
description: >-
  Holds the accounts of outside services such as Todoist: a person connects one by signing in through a link, it renews itself, and other workers send requests as it. Use it to see which accounts exist, to hand a person the sign-in link a failure or the service list carries, and to react when an account needs a person again.
---

# connect

Every outside service a person uses (a task list, a mailbox, a calendar) needs a sign-in before a worker can act there. This worker owns those sign-ins. A person opens a link, signs in at the service, and is sent back; from then on the account has a name, such as `personal` or `work`, and the functions of that service's worker take the name as their `account` argument. A person can rename an account: `account` stays, `title` is what they call it, and a call may give either. Nobody types or pastes a token, and no function here ever returns one.

Accounts renew themselves. A token that is about to run out is replaced before the next request, and each account is checked against its service on a schedule. When a sign-in can no longer be renewed, because the person removed the app at the service or changed their password, the account's status becomes `needs_sign_in`, the reason is recorded, and `connect::accounts::on-changed` is called once with a sentence and a link a person can act on. Calls for that account fail with `SignInRequired`, which carries the same link. Only the person can fix that, by opening the link; calling again does not. The account also recovers by itself if a working sign-in is put back into the store.

It needs iii's `state`, `secrets`, `http` and `cron` workers, and its `public_url` setting must be the address a person's browser reaches the engine's http worker at.

## When to Use

- A public MCP server would help and the service has no Connect button of its own. Suggest it once with `connect::mcp-servers::propose`. Leave the decision to the person on Connections.

- A function of a service worker failed with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` from the failure.
- When a person asks to connect a service or add an account, give them the `sign_in_url` from its entry in the `services` array of `connect::services::list`. Entries in `unserved` have no sign-in link. Explain that the service is unavailable until its worker runs again.
- A person says a service's key is in their password vault ("check 1Password"): `connect::vault-keys::find`, then `connect::vault-keys::use`. Never ask them to paste a key into the chat.
- You need to know which accounts exist before choosing an `account` argument, or whether a service has one at all: `connect::accounts::list` with its `service`. That answers every account its functions can use, one kept for another service among them: an Atlassian API token is an account of `atlassian-token`, and `also_for` says it is for `jira`, `confluence` and `jira-service-management` too. Leave `account` out to use the service's default; with several accounts and no default the failure lists the names.
- You want to tell a person what is waiting for them: `connect::accounts::list` with `needs_person: true`.
- You are writing a worker for a new service and need its requests signed: register the service once and send requests through `connect::request`.

## Boundaries

- When `connect::services::list` reports `takes: "mcp_client"`, direct the person to **Connections** and that service's **Connect** button. The person signs in at the service and may rename the account after. Only mcp-client keeps the OAuth session. Leave entries set up by hand to the operator.

- It does not know any service's operations. Tasks, mail and events are functions of each service's own worker, such as `todoist::tasks::list`.
- It cannot finish a sign-in for a person. A link is all it can give; the account appears only after the person completes it in their browser.
- It never returns a sign-in it holds, and `connect::request` sends a service's token only to the origin the account signed in for.
- One person at a service is one account. Connecting the same person under a second name is refused; a different account needs the browser signed out of the first.
- Removing an account here does not remove the app at the service; the person does that in the service's settings.
- Secrets that are not sign-ins (an API key for a model provider, a database password) belong in iii's `secrets` worker directly.

## Functions

- `connect::mcp-servers::propose` — Give the public HTTPS address without a username, key, query or fragment, a short name and why it helps. Stop on a duplicate, dismissal or full list. For `known_service`, direct the person to that service on Connections.
- `connect::mcp-servers::add` — Connections page only. The person adds an address or accepts a suggestion and signs in if needed.
- `connect::mcp-servers::dismiss` — Connections page only. Keeps a dismissed address off the suggestions for 30 days.
- `connect::mcp-servers::remove` — Connections page only. Signs out and removes a server added here.

- `connect::mcp-accounts::list` — Connections page only. Shows authenticated HTTP entries from mcp-client and accounts of declared MCP services.
- `connect::mcp-accounts::check` — Connections page only. Asks an MCP account's server for its list of tools now; no tool is called.
- `connect::mcp-accounts::manage` — Connections page only. Direct the person there to sign in, retry or sign out. Server approval and credential settings stay in mcp-client.
- `connect::mcp-accounts::add` — Connections page only. Takes `service` and `label`. If the guard rule or managed functions are missing, the operator must enable them.
- `connect::mcp-accounts::sign-in-again` — Connections page only. Starts OAuth for the selected `service` and `label`.
- `connect::mcp-accounts::sign-out` — Connections page only. Ends that account’s session in mcp-client.
- `connect::mcp-accounts::rename` — Connections page only. Changes the name the page shows for an account, not its label or sign-in.
- `connect::mcp-accounts::remove` — Connections page only. Signs out and removes a managed account after the person confirms.

- `auth::get_token` — not for agents (denied to them): iii's credential slot, which stock workers such as `email` ask for a sign-in; it answers only a worker a person allowed an account to on the delivery page, and `null` to anyone else.
- `connect::services::list` — the `services` array with sign-in links and an optional `unserved` array of stored descriptions.
- `connect::accounts::list` — includes accounts signed in through a worker's own steps. Show `display_name` and, for those accounts, `reason.text` when present. Use `needs_person: true` for accounts waiting for someone.
- `connect::accounts::get` — returns the named account or the default. A worker-driven sign-in has the same row as in the list, without labels or `account_id`. Name the account when there are several and no default. Other accounts keep their `account_id` through renames.
- `connect::accounts::sign-in-tab` — Connections page only. Confirms an OAuth destination and opens the provider in the person's browser.
- `connect::accounts::code-sign-in` — Connections page only. Starts a sign-in by code (AWS, Plex, Audible) and shows the code on its row.
- `connect::accounts::sign-in` — not for agents (denied to them): the sign-in link for a service worker or the Connections page. A new account uses the default OAuth client unless the caller supplies `client_ref`.
- `connect::vault-keys::find` — names of keys the person put in the vault this server opens, by words of the name or website, with the `services` each is for. Never a value. Nothing found does not mean there is none: their other vaults are not searched.
- `connect::vault-keys::use` — connect `service` with the key called exactly `name`. Refused unless the item names that service; pass on what the refusal says to do. Answers the new `account`, for the service's own functions.
- `connect::vault-keys::copy-for` — copy the key called exactly `name` for `github::actions-secret::set` (`worker: "github"`). Only while the person allowed copies, and refused while that function is not there: then don't try another way. Answers `value_from`, which the function takes in place of a value; the copy is gone once used, or after a day.
- `connect::accounts::link` — not for agents (only the Connections page may call it): connect an account of a service that uses an API key, from a key given to connect alone.
- `connect::accounts::import` — only connect's own page may call it, which has no form for it now, never an agent: bring in an account signed in elsewhere without signing in again: the refresh token exported into the secret store, named by `secret://` reference, and the OAuth client id it was issued to, which must be the app set for the suite. The exported copy is deleted once connect has its own.
- `connect::accounts::import-check` — not for agents (denied to them): the dry run of an import: what it needs and would do, checked without renewing the token or sending anything; shows no value.
- `connect::accounts::check` — ask the service whether one account still works; renews on the way. `proof` says what came of it.
- `connect::accounts::check-all` — not for agents (connect's own schedule): the same for every account that is due.
- `connect::accounts::report` — not for agents (refuses every caller but the service's own worker): that worker says whether one of its accounts works, for a key only it can test.
- `connect::accounts::device-start` — only the registering worker can start an IAM Identity Center sign-in on its page
- `connect::accounts::device-state` — only the registering worker can follow its service's device sign-in
- `connect::accounts::device` — not for agents (refuses every caller but the service's own worker): the device an Amazon sign-in registered as (customer id, device type, serial), which an Audible download's voucher is sealed for. Never a token or key.
- `connect::accounts::set-default` — only the Connections page may call it: choose the account calls use when they name none. It is the first one connected until this is called.
- `connect::accounts::rename` — only the Connections page may call it: change the name an account is shown by (`title`). Its `account` stays, so nothing set to use it breaks. Calls may use the title too, except for an account signed in on a website, or a title that was another account's before: `AccountNotFound` lists a name that works for each.
- `connect::accounts::label` — only the Connections page may call it: set an account's labels, such as personal or work, replacing the ones it had.
- `connect::accounts::leave-out` — only the Connections page may call it: keep which of a suite's services the person leaves out for an account; one that is on goes off.
- `connect::accounts::agents-way` — save whether agents use the API or the service's own tools for this account and see how many copies and deliveries still need removing.
- `connect::accounts::agents-way-seen` — mark a change towards the API and all earlier ones for that account as seen. Read the list again on `NotInList`.
- `connect::inputs::set` and `connect::inputs::remove` — only the Connections page may call them: give, replace or forget one of an account's inputs, the secrets a service's requests may carry ({"$input": name} in a request's body). A `RequestRefused` that says something only the person can give is missing means one of these: tell the person to open Connections, where the account now asks for it, then call the function again. An input that is for one person, such as another user's new password, is not asked for that way: `InputNotGiven` means calling the service's own function that asks for it first; while one given for somebody else waits, its reason says so, and that one is finished or deleted first.
- `connect::inputs::ask` — only the worker that registered the service: asks the person on the Connections page for an input before a request needs it, and for whom when it is for one person. It takes and answers no value; an id or name it cannot take is refused with why.
- `connect::inputs::on-changed` — an input was asked for, given or let go (`status`: `asked`, `given`, `not_given`); observe it, never call it (only connect can).
- `connect::accounts::remove` — only the Connections page may call it: forget an account and delete its saved sign-in.
- `connect::request` — send one HTTP request to a service's API as one of its accounts. Only for the service's own worker, or one the operator listed beside it (`NotOwner` otherwise): from anywhere else, call the service worker's functions.
- `connect::request-exact` — not for agents (denied to them): one GET as one account named by its id, to one named host, or a refusal. The kit calls it for a service worker.
- `connect::accounts::get-by-id` — the account with this id, whatever it is called now; refused when none has it, and `AccountsUnreadable` when connect cannot tell.
- `connect::request-secret` — not for agents (denied to them; refuses every caller but the service's own worker): `connect::request` for answers that hold key material, at the paths a service's `api.secret_answers` names; no observer sees it. The kit picks it.
- `connect::git-relay::open` and `connect::git-relay::close` — not for agents (denied to them): a port through which Git fetches one repository as an account, for the service's own worker once the person asked for that repository.
- `connect::call-tool` — not for agents (denied to them): one call of a tool of the service's own MCP server, for the service's own worker. An agent uses that worker's functions.
- `connect::services::register` — declare how a service signs people in and where its API lives. Service workers call it when they start.
- `connect::services::remove` — forget the description of a service no worker serves; its id stays its worker's. Only connect's page and the service's own worker may (`NotOwner` otherwise); never for agents.
- `connect::web-sessions::claim` — reserve a waiting account before sign-in. Only the keeper may call it.
- `connect::web-sessions::session` — where a web account's session is kept, as a secret only connect and web-sessions read. For web-sessions; never for agents.
- `connect::clients::list` — find a named OAuth client by `client_ref`, see its default status and the account labels in `accounts_bound`. Only `secret_set` indicates whether it has a secret.
- `connect::clients::add`, `connect::clients::update`, `connect::clients::set` — only the Connections page can register an app, change its secret or choose a default. Existing accounts keep their client.
- `connect::clients::remove` — only the Connections page can remove an unused app. If `ServiceRejected` reports bound accounts, the person must reconnect them with another client or remove them first.
- `connect::pages::start`, `connect::pages::link`, `connect::pages::callback` — the pages a person clicks through in a sign-in, served by iii's `http` worker under `/connect/`; nothing answers at `/connect` itself. Not for agents.
- `connect::tokens::on-store-changed` — reads a sign-in again when the token store reports a change; an observer of `secrets::on-changed` calls it. Not for agents.
- `connect::accounts::on-changed` — the account event: observe it, never call it (only connect can).
- `connect::clients::on-changed` — an OAuth client was added or changed (`suite`): observe it, never call it (only connect can).
- `connect::accounts::on-attempt-ended` — a sign-in's tab came back; for the Connections page, never call it (only connect can).
- `connect::accounts::on-sign-in-ended` — a sign-in in iii's browser ended without connecting (`declined` or `failed`); for the Connections page, never call it (only connect can).

## Observing events

`connect::accounts::on-changed` is called by this worker whenever an account is connected, starts needing a person, or is removed. Observe it to tell a person as soon as something needs them, instead of finding out when a call fails or by polling `connect::accounts::list`. Do not observe it to learn the result of a call you just made: `connect::accounts::check` and every failure already return the account's state.

An account that needs a person produces one event, not one per failed call. A status may be announced again, such as connected after a sign-in again, or `needs_sign_in` with another reason. Its `event_id` is then the same, and a new one comes only when the status changes: act once per `event_id`. Only connect can raise the event, so what it says can be shown to a person as it is. It carries the service, the account's name, the new status, one sentence written for a person and the sign-in link, and never who signed in; `get function info` on `connect::accounts::on-changed` has the full shape. Filter on `input.status` to receive only what you act on, and on `input.service` for one service.

```ts
worker.registerFunction("inbox::account-needs-you", async ({ input }) => {
  await tell(input.message, input.sign_in_url);
  return null;
});
worker.observe(
  {
    function_id: "connect::accounts::on-changed",
    filters: { "input.status": { $eq: "needs_sign_in" } },
  },
  "inbox::account-needs-you"
);
```
