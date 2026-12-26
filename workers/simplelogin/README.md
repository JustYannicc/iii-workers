# simplelogin

[SimpleLogin](https://simplelogin.io)'s email aliases as functions on the engine, for any SimpleLogin account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): the alias for a website in one call, aliases, contacts and reverse aliases, mailboxes, custom domains, settings, the plan and its limits. Mail at an alias, a new alias, someone new writing and SimpleLogin's notifications are events an automation can start from.

The worker holds no key. It tells connect how SimpleLogin is reached, and sends every request through `connect::request`, which adds the account's API key.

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

Four settings, for the events (entry `default-simplelogin` in the default Compose namespace (`simplelogin` when started directly), changed with `configuration::set`):

| Setting | Default | Means |
| --- | --- | --- |
| `poll_seconds` | `60` | Seconds between two questions to SimpleLogin for each event something observes (10 to 3600) |
| `events_account` | empty | The connected account the events report on; empty for the default account |
| `event_attempts` | `5` | Tries a change may have (its raise timed out, or it was raised and its record not saved) before it is passed over, said as `gave_up` with its `event_id` on the poll's wide event; a raise the engine refused does not count (1 to 100) |
| `due_limit` | `1000` | Changes of one event that may wait to be raised before its look is held: the cursor stays and each look says `due_full` until they go out (1 to 100,000) |

Create a key on SimpleLogin's **API Keys** page. Open **Connections** in iii's console. Select **SimpleLogin**, paste the API key in the key field and press **Connect SimpleLogin**. Connect checks the key against `/api/user_info` and uses the email address to identify the account. Keep the API key out of chat and commands.

The worker talks to `app.simplelogin.io`. A self-hosted SimpleLogin would need its address as a connect site; that is not built.

## Beside the mail layer, not behind it

SimpleLogin holds no mail, so nothing here sits behind iii's `email` worker. Mail to an alias arrives in the person's mailbox, where `email` (or `gmail`) reads it. To write from an alias, `simplelogin::contacts::create` gives the contact's reverse alias; mail sent to it from one of the alias's mailboxes, with `email::send` or `gmail`, reaches the contact from the alias.

## Functions

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing.

Every function takes `account`, the name of a connected SimpleLogin account, and uses the default account without it. Ids are SimpleLogin's numbers; lists come 20 at a time, with `next_page` to pass back as `page`.

What SimpleLogin's own app does, and where it is here: 35 functions and 4 events. 26 functions and the 4 events work through its API, 4 functions need another route, and 5 are not possible for an agent.

| In SimpleLogin's app | Through its API (26, and 4 events) | Needs another route (4) | Not possible for an agent (5) |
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
| Hear about changes as they happen (see [Events](#events)) | `simplelogin::on-alias-activity`, `simplelogin::on-alias-created`, `simplelogin::on-contact-created`, `simplelogin::on-notification` |  |  |
| Plan, trial, limits, totals | `simplelogin::account::get` |  |  |
| Password; two-factor; API keys; delete the account; pay for a plan |  |  | `simplelogin::account::password`, `simplelogin::account::two-factor`, `simplelogin::account::api-key`, `simplelogin::account::delete`, `simplelogin::account::upgrade` |

Exporting aliases and data is covered by `simplelogin::aliases::list`, page by page.

**Needs another route.** Each of these fails with `NotOffered`, naming the route, and sends nothing. SimpleLogin does them only on its web pages; their route is iii's `browser` worker on SimpleLogin's pages, signed in through connect's signed-in web sessions once those exist.

**Not possible.** These hand over, change or end the account, or spend money: only the person does them, in SimpleLogin. They fail with `NotPossible`. A key is linked to the engine once, on connect's page.

**Turning on and off is said, not flipped.** SimpleLogin's API only flips an alias or a contact. `set-enabled` reads the alias first and flips only if needed. A contact cannot be read alone, so `set-blocked` flips it and, if it was already as asked, flips it back; for that moment the contact is the other way round.

**`for-site`.** SimpleLogin remembers which alias was made for which host name and names it in its alias options; that is what the browser extension uses. `for-site` asks for it, finds the alias by its address, and otherwise makes a random alias with the host name, so the next call finds it. An alias the person turned off is handed back as it is, with `enabled: false`: turning it on again is theirs to say. When the account names one-click aliases after the site (a SimpleLogin setting), SimpleLogin may hand back an alias it already had; `created` is then false. Two calls for a new site at the same moment can make two aliases.

## Events

What a person would start an automation from. Each carries ids and what happened, never an address, a note or a mail's words: read the rest with the functions above.

| Event | Reports |
| --- | --- |
| `simplelogin::on-alias-activity` | Mail forwarded to, replied from, blocked or bounced at an alias: `kind` (`forwarded`, `replied`, `blocked`, `bounced`), `alias_id`, `at`, `account`, `event_id`. Read it with `simplelogin::aliases::activity`. |
| `simplelogin::on-alias-created` | An alias made, by anyone (SimpleLogin's app, its browser extension, a function here): `alias_id`, `at`, `account`, `event_id`. |
| `simplelogin::on-contact-created` | Someone writing to an alias for the first time, which makes them its contact: `alias_id`, `contact_id`, `at`, `account`, `event_id`. Read it with `simplelogin::contacts::list`. |
| `simplelogin::on-notification` | A notification SimpleLogin posted to the account: `notification_id`, `account`, `event_id`. No `at`: SimpleLogin words its times only as "2 minutes ago". Read it with `simplelogin::notifications::list`. |

```ts
worker.registerFunction("inbox::on-alias-blocked", async ({ input }) => {
  await note(input.alias_id);
  return null;
});
worker.observe(
  {
    function_id: "simplelogin::on-alias-activity",
    filters: { "input.kind": { $eq: "blocked" } },
    capture: ["input"],
  },
  "inbox::on-alias-blocked"
);
```

SimpleLogin sends no webhooks, so each event asks SimpleLogin's API what changed every `poll_seconds`, only while something observes it, through `changes()` in [`iii-effect-adapters`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-adapters#changes). `<event>::poll` (such as `simplelogin::on-alias-activity::poll`) is that tick; call it to look now. A refusal doubles the wait, up to 30 minutes. SimpleLogin's own times, not the worker's clock, decide what is new.

- **Mail, new aliases and new contacts** come from the alias list, which SimpleLogin orders pinned first, then by an alias's creation or latest mail. A poll reads it back to where the last one stopped, then each alias's activity or contacts where there was mail. Notifications come from the notification list, newest unread first, by id.
- **One tick reads back at most 100** aliases, activities or contacts per alias: past that, the oldest of a tick are missed.

What a subscriber may rely on:

- **At least once while observed, except a change given up on:** each change is claimed in the due list immediately before it is raised through the engine, and the cursor moves only once nothing behind it is due. A crash in between raises it again under the same `event_id`: act once per `event_id`. A change whose raise may have landed but was not recorded is tried up to `event_attempts` times, then passed over for good and reported as `gave_up` with its id; a raise the engine refused stays due.
- **Ids that do not depend on the look:** an alias's, contact's or notification's own id, and for mail the alias, SimpleLogin's second, the action and its place among the same action in that second (counted oldest first, by SimpleLogin's own log order). Two copies, or a held look asked again from the same cursor, raise a change under the same id.
- **Raised in the order a poll found them**, oldest first; not promised across changes when a raise fails and later ones go first.
- **While nothing observes, nothing is polled:** the cursor waits, and the first subscriber back gets what changed. While others observe, one that is away misses what they got.
- **Across restarts** of the worker, a subscriber or the engine, it resumes from the cursor. The very first look only marks where now is; so does a change of `events_account` (`account_changed`) or a cursor this version cannot read (`token_dropped`), each said as `restarted` on the poll's wide event.
- **A full due list holds the look** (`due_limit`), and a record `changes()` cannot read stops it until `<event>::poll::reset` clears it (a write agents are denied); the [`changes()` section](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-adapters#changes) says the rest.
- **Gone with the account.** The cursor and what is due behind it name the account they were read from, and are deleted from `state` when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts); a rename or a new sign-in deletes nothing, though a look after a rename starts again from now (`account_changed`).

**Not raised:** an alias turned on or off, or deleted. SimpleLogin's API shows neither short of reading every alias on every tick; read `simplelogin::aliases::get` when it matters.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No SimpleLogin account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | SimpleLogin refused the key, or the key is gone from the secret store | A person links a working key |
| `ServiceUnavailable` | SimpleLogin or connect could not be reached | Try again later |
| `ServiceRefused` | SimpleLogin answered with an error, such as the free plan's alias limit, or a suffix the account does not have | Read its `status`; its `reason` says what the status means, never SimpleLogin's own words, which name addresses |
| `UnexpectedAnswer` | SimpleLogin answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `NotOffered` | SimpleLogin's API cannot do it | Tell the person; `route` says what will |
| `NotPossible` | Only the person does it | Tell the person where in SimpleLogin |
| `NotWhatWasApproved` | An approved deletion's id, or that of a mailbox's change, is not the alias, contact or mailbox the person read about, or it is gone | Nothing was changed: read it again and ask again |
| `NeedsPersonApproval` | A mailbox added or changed, or something deleted, without the person's approval of exactly that call, or on an engine without a receipt-issuing approval-gate | The person approves the held call; its `reason` says which |

## Permissions

Reads may be called by agents without approval. Everything that changes SimpleLogin needs approval, as do the functions that refuse. Every write says in whose name (`onBehalf`): the person's own aliases, contacts, domains, settings and notifications are `nobody_else`. Deleting an alias, a contact or a mailbox is for good (`deletes_for_good`) and asks the same way as the sends below, showing the addresses whole or refusing the call: SimpleLogin keeps a deleted alias for 30 days unless the person set it to delete at once, which its API does not say, and one on a domain or subdomain of their own always goes at once; a contact added again gets another reverse alias; a mailbox goes with its settings. Each takes the address the person reads (`email_now`, or `contact_now` and `alias_now`) and checks it first. Adding a mailbox or changing its address makes SimpleLogin mail that address a link naming the account, and the address may be someone else's: `simplelogin::mailboxes::create` and `simplelogin::mailboxes::update` are sends, run only on the person's approval of exactly that call through approval-gate (put them and the three deletions in its `always_ask`), and fail with `NeedsPersonApproval` otherwise. Paying for a plan is a spend and deleting the account a deletion for good; both refuse. The events' polls run on the worker's own clock and are denied. The events are private: they can be observed, never called. See `iii-permissions.yaml`.

## Observability

Each invocation is one wide event in the engine's logs with the account, SimpleLogin's status and ids (alias, contact, mailbox), never an address, note, site or search. A failure's message is on the event too: a refusal carries SimpleLogin's status and connect's words for it, never SimpleLogin's own (`alias … already exists`), and the worker takes every email address out of a decoding failure before it reaches the caller or the event. Each event's poll is an invocation of its own, whose wide event says which event and how many changes it sent. The worker keeps function payloads out of the engine's traces (`import "iii-effect/private"`): they are the person's addresses and who they write to. An id in a request path goes to connect as a param, so its span names only the template.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How SimpleLogin is reached and whose a key is |
| `src/shapes.ts` | What SimpleLogin answers: an alias, a contact, a mailbox, a domain, settings |
| `src/contracts.ts`, `src/contracts/` | The contracts: aliases and contacts; the account around them; the events; what refuses |
| `src/requests.ts` | The reads several handlers share: alias options, a page of aliases, mailboxes, domains |
| `src/aliases.ts`, `src/contacts.ts`, `src/account.ts`, `src/refused.ts` | The handlers |
| `src/events.ts`, `src/polling.ts`, `src/settings.ts` | The events, the polls behind them and their cursor, and how often they run |
| `tests/fake.ts` | A small SimpleLogin in memory, written from its documented API and its code |
| `tests/support.ts`, `tests/*.test.ts` | The handlers against connect's stand-in with that SimpleLogin behind it; `tests/events.test.ts` the polls, against a SimpleLogin that changes between them |
| `live/alias-events.ts` | The proof on a scratch engine (`pnpm engine`), against a stand-in for connect and SimpleLogin: an alias made, listed and turned off; a first look raises nothing; one alias made raises one event |
