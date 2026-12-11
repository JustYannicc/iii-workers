# simplelogin

[SimpleLogin](https://simplelogin.io)'s email aliases as functions on the engine, for any SimpleLogin account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): the alias for a website in one call, aliases, contacts and reverse aliases, mailboxes, custom domains, settings, the plan and its limits.

The worker holds no key and has no settings. It tells connect how SimpleLogin is reached, and sends every request through `connect::request`, which adds the account's API key.

## Install

```sh
iii call compose::add worker=simplelogin worker=connect
```

## Quickstart

With an account connected (below), sign up somewhere with an alias of its own:

```sh
iii call simplelogin::aliases::for-site site=https://www.example.com/signup note='Signed up 11 Dec'
# { "alias": { "id": 412, "email": "brave_otter412@example.net", "enabled": true, "mailboxes": [ … ], … }, "created": true }

iii call simplelogin::aliases::for-site site=www.example.com
# the same alias, "created": false
```

## Configuration

No settings: SimpleLogin accounts are connected through `connect`. Make an API key on SimpleLogin's **API Keys** page, put it in the engine's secret store and allow `connect` to read it. Then open `<public_url>/connect`, give the account a name and the key's place, such as `secret://SIMPLELOGIN_KEY`, and press **Link SimpleLogin key**. Connect checks the key against `/api/user_info` and names the account by its email address. The key itself is never typed on the page or into a chat.

An agent can link one the same way:

```sh
iii call connect::accounts::link service=simplelogin secret=secret://SIMPLELOGIN_KEY
```

The worker talks to `app.simplelogin.io`. A self-hosted SimpleLogin would need its address as a connect site; that is not built.

## Beside the mail layer, not behind it

SimpleLogin holds no mail, so nothing here sits behind iii's `email` worker. Mail to an alias arrives in the person's mailbox, where `email` (or `gmail`) reads it. To write from an alias, `simplelogin::contacts::create` gives the contact's reverse alias; mail sent to it from one of the alias's mailboxes, with `email::send` or `gmail`, reaches the contact from the alias.

## Functions

Every function takes `account`, the name of a connected SimpleLogin account, and uses the default account without it. Ids are SimpleLogin's numbers; lists come 20 at a time, with `next_page` to pass back as `page`.

What SimpleLogin's own app does, and where it is here: 36 functions, 26 through its API, 5 that need another route, 5 not possible for an agent.

| In SimpleLogin's app | Through its API (26) | Needs another route (5) | Not possible for an agent (5) |
| --- | --- | --- | --- |
| An alias for the site you are on (the extension's button) | `simplelogin::aliases::for-site` |  |  |
| List, search, filter aliases | `simplelogin::aliases::list`, `simplelogin::aliases::get` |  |  |
| New random or custom alias | `simplelogin::aliases::create-random`, `simplelogin::aliases::create-custom`, `simplelogin::aliases::options` |  |  |
| Note, display name, pin, PGP, which mailboxes receive it | `simplelogin::aliases::update` |  |  |
| Turn an alias on or off; delete it | `simplelogin::aliases::set-enabled`, `simplelogin::aliases::delete` |  |  |
| An alias's activity: forwarded, replied, blocked, bounced | `simplelogin::aliases::activity` |  |  |
| Contacts and reverse aliases; block a sender | `simplelogin::contacts::list`, `simplelogin::contacts::create`, `simplelogin::contacts::set-blocked`, `simplelogin::contacts::delete` |  |  |
| Mailboxes: add, verify, make default, change address, delete | `simplelogin::mailboxes::list`, `simplelogin::mailboxes::create`, `simplelogin::mailboxes::update`, `simplelogin::mailboxes::delete` |  |  |
| A mailbox's PGP key |  | `simplelogin::mailboxes::set-pgp` |  |
| Custom domains: catch-all, random prefixes, mailboxes, deleted aliases | `simplelogin::domains::list`, `simplelogin::domains::update`, `simplelogin::domains::trash` |  |  |
| Add a custom domain or subdomain, check its DNS |  | `simplelogin::domains::create` |  |
| Directories |  | `simplelogin::directories::create` |  |
| Import aliases from CSV |  | `simplelogin::aliases::import` |  |
| Settings: random alias style and domain, sender format, newsletters | `simplelogin::settings::get`, `simplelogin::settings::update` |  |  |
| Notifications | `simplelogin::notifications::list`, `simplelogin::notifications::read` |  |  |
| Hear about changes as they happen (see [Events](#events)) |  | `simplelogin::events::watch` |  |
| Plan, trial, limits, totals | `simplelogin::account::get` |  |  |
| Password; two-factor; API keys; delete the account; pay for a plan |  |  | `simplelogin::account::password`, `simplelogin::account::two-factor`, `simplelogin::account::api-key`, `simplelogin::account::delete`, `simplelogin::account::upgrade` |

Exporting aliases and data is covered by `simplelogin::aliases::list`, page by page.

**Needs another route.** Each of these fails with `NotOffered`, naming the route, and sends nothing. `simplelogin::events::watch` waits on polling ([Events](#events)). The other four SimpleLogin does only on its web pages; their route is iii's `browser` worker on SimpleLogin's pages, signed in through connect's signed-in web sessions once those exist.

**Not possible.** These hand over, change or end the account, or spend money: only the person does them, in SimpleLogin. They fail with `NotPossible`. A key is linked to the engine once, on connect's page.

**Turning on and off is said, not flipped.** SimpleLogin's API only flips an alias or a contact. `set-enabled` reads the alias first and flips only if needed. A contact cannot be read alone, so `set-blocked` flips it and, if it was already as asked, flips it back; for that moment the contact is the other way round.

**`for-site`.** SimpleLogin remembers which alias was made for which host name and names it in its alias options; that is what the browser extension uses. `for-site` asks for it, finds the alias by its address, and otherwise makes a random alias with the host name, so the next call finds it. An alias the person turned off is handed back as it is, with `enabled: false`: turning it on again is theirs to say. When the account names one-click aliases after the site (a SimpleLogin setting), SimpleLogin may hand back an alias it already had; `created` is then false. Two calls for a new site at the same moment can make two aliases.

## Events

What a person would start an automation from. SimpleLogin sends no webhooks, so these are found by polling its API at a set pace, a setting, behind iii events other workers observe. **None is raised yet**: the shared polling helper they will run on is being built, and until then `simplelogin::events::watch` fails with `NotOffered`. The names below are the ones they will have; none is registered yet.

| Event (planned, each under `simplelogin::`) | Raised when | Found by polling |
| --- | --- | --- |
| `aliases::on-activity` | Mail is forwarded to, replied from, blocked or bounced at an alias | The first page of aliases, which SimpleLogin orders by latest activity, then that alias's activity |
| `aliases::on-changed` | An alias is made, turned on or off, or deleted | The account's totals, then the aliases |
| `contacts::on-created` | Someone writes to an alias for the first time | The contact on a new activity |
| `notifications::on-created` | SimpleLogin posts a notification to the account | The first page of notifications |

Each will carry ids and the action, never the mail's content; an observer reads the rest with the functions above.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No SimpleLogin account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | SimpleLogin refused the key, or the key is gone from the secret store | A person links a working key |
| `ServiceUnavailable` | SimpleLogin or connect could not be reached | Try again later |
| `ServiceRefused` | SimpleLogin answered with an error, such as the free plan's alias limit, or a suffix the account does not have | Read its `reason`; SimpleLogin's are meant for people |
| `UnexpectedAnswer` | SimpleLogin answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `NotOffered` | SimpleLogin's API cannot do it | Tell the person; `route` says what will |
| `NotPossible` | Only the person does it | Tell the person where in SimpleLogin |

## Permissions

Reads may be called by agents without approval. Everything that changes SimpleLogin needs approval, as do the functions that refuse. See `iii-permissions.yaml`.

## Observability

Each invocation is one wide event in the engine's logs with the account, SimpleLogin's status and ids (alias, contact, mailbox), never an address, note, site or search. A failure's message is on the event too: the worker takes every email address out of SimpleLogin's refusals and of a decoding failure (`alias <address> already exists`) before they reach the caller or the event. The worker also turns off the SDK's copying of every function's input and output into the engine's traces (`III_DISABLE_TRACE_PAYLOADS`): those are the person's addresses and who they write to.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How SimpleLogin is reached and whose a key is |
| `src/shapes.ts` | What SimpleLogin answers: an alias, a contact, a mailbox, a domain, settings |
| `src/contracts.ts`, `src/contracts/` | The contracts: aliases and contacts; the account around them; what refuses |
| `src/requests.ts` | The reads several handlers share: alias options, a page of aliases, mailboxes, domains |
| `src/aliases.ts`, `src/contacts.ts`, `src/account.ts`, `src/refused.ts` | The handlers |
| `tests/fake.ts` | A small SimpleLogin in memory, written from its documented API and its code |
| `tests/support.ts`, `tests/*.test.ts` | The handlers against connect's stand-in with that SimpleLogin behind it |
