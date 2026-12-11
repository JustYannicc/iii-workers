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

Two settings, for the events (entry `simplelogin`, changed with `configuration::set`):

| Setting | Default | Means |
| --- | --- | --- |
| `poll_seconds` | `60` | Seconds between two questions to SimpleLogin for each event something observes (10 to 3600) |
| `events_account` | empty | The connected account the events report on; empty for the default account |

SimpleLogin accounts are connected through `connect`. Make an API key on SimpleLogin's **API Keys** page, put it in the engine's secret store and allow `connect` to read it. Then open `<public_url>/connect`, give the account a name and the key's place, such as `secret://SIMPLELOGIN_KEY`, and press **Link SimpleLogin key**. Connect checks the key against `/api/user_info` and names the account by its email address. The key itself is never typed on the page or into a chat.

An agent can link one the same way:

```sh
iii call connect::accounts::link service=simplelogin secret=secret://SIMPLELOGIN_KEY
```

The worker talks to `app.simplelogin.io`. A self-hosted SimpleLogin would need its address as a connect site; that is not built.

## Beside the mail layer, not behind it

SimpleLogin holds no mail, so nothing here sits behind iii's `email` worker. Mail to an alias arrives in the person's mailbox, where `email` (or `gmail`) reads it. To write from an alias, `simplelogin::contacts::create` gives the contact's reverse alias; mail sent to it from one of the alias's mailboxes, with `email::send` or `gmail`, reaches the contact from the alias.

## Functions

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

- **At least once:** the cursor in `state` moves only after every change of a poll was sent. Act once per `event_id`.
- **Oldest first** within one poll.
- **Two copies of the worker** may both poll and write the cursor, an older one last. That repeats changes, never loses one: a cursor is written only after everything before it was sent, and a change's `event_id` does not depend on where a poll started.
- **While nothing observes, nothing is lost:** the cursor waits, and the first subscriber back gets what changed. While others observe, one that is away misses what they got.
- **Across restarts** of the worker, a subscriber or the engine, it resumes from the cursor. The very first poll only marks where now is; so does a change of `events_account`.

**Not raised:** an alias turned on or off, or deleted. SimpleLogin's API shows neither short of reading every alias on every tick; read `simplelogin::aliases::get` when it matters.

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

Reads may be called by agents without approval. Everything that changes SimpleLogin needs approval, as do the functions that refuse. The events are observed, never called, and their polls run on the worker's own clock: both are denied. See `iii-permissions.yaml`.

## Observability

Each invocation is one wide event in the engine's logs with the account, SimpleLogin's status and ids (alias, contact, mailbox), never an address, note, site or search. A failure's message is on the event too: the worker takes every email address out of SimpleLogin's refusals and of a decoding failure (`alias <address> already exists`) before they reach the caller or the event. Each event's poll is an invocation of its own, whose wide event says which event and how many changes it sent. The worker also turns off the SDK's copying of every function's input and output into the engine's traces (`III_DISABLE_TRACE_PAYLOADS`): those are the person's addresses and who they write to.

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
