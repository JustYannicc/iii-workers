# luma

[Luma](https://luma.com) events from both sides, for automations: changes on Luma become iii events (`luma::on-change`) an automation starts from. For example, a new event on a calendar someone follows, registration opening, a place freeing on a full event, a new time or place, or a guest registering for an event they host. The worker sits beside Luma's own MCP server, which iii's [`mcp-client`](https://github.com/iii-hq/workers/tree/main/mcp-client) brings in: that server reads and changes events and guests; this worker does what it lacks (the changes, a public calendar's events, cancelling an event, adding guests) and holds the contracts for what neither offers yet. It holds no key: Luma's API and the person's own feed are reached through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), public feeds through iii's [`web`](https://github.com/iii-hq/workers/tree/main/web) worker.

## Install

```sh
iii call compose::add worker=luma worker=connect
```

It also uses iii's stock `web`, `cron` and `state` workers.

## Quickstart

No account needed for a public calendar (its id, `cal-…`, comes from Luma's MCP server resolving its link):

```sh
iii call luma::calendars::events calendar_id=cal-…
# { "events": [ { "event_id": "evt-…", "name": "…", "start_at": "…", "location": "…", "url": "https://luma.com/…" } ] }

iii call luma::watch::add id=cal-…
# from the next look, luma::on-change says when it adds, moves or cancels an event
```

## Configuration

Entry `luma` in iii's configuration worker. Change it with `configuration::set`; the next look uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `checkEveryMinutes` | `10` | Minutes between two looks for changes; `0` stops looking (`luma::watch::check` still looks when called) |
| `hostAccounts` | `[]` | Which connected Luma calendars to watch for guests and event changes; empty: the default account, when one is connected |
| `mostHostedEvents` | `20` | How many events of each hosted calendar, running or to come, a look reads the guests of, soonest first; at most 50 |

### Connect a calendar

For cancelling events, adding guests, and watching a hosted calendar or a single event. Luma gives API keys to calendars on Luma Plus: on the calendar's page, **Settings → Developer → API Keys**. Put the key in the engine's secret store with `connect` as its reader, then link it on connect's page or:

```sh
iii call connect::accounts::link service=luma account=my-calendar secret=secret://LUMA_MY_CALENDAR
```

A key belongs to one calendar, and the account is named after it; a second calendar is a second account. An organization's key, which has no calendar of its own, is not taken.

### Connect the person's feed

For changes to the person's own events. Luma's **Settings → Calendar Syncing → Add iCal Subscription** gives a private link, `https://api2.luma.com/ics/get?entity=user&id=icssk-…`. Its `id` is the key: put that part in the secret store and link it as `luma-feed`:

```sh
iii call connect::accounts::link service=luma-feed secret=secret://LUMA_FEED
```

The feed has no who-am-I, so a link is taken untested; a wrong one shows in the next look's `skipped`.

### Beside Luma's MCP server

Luma runs an MCP server, `https://mcp.luma.com`, for any Luma account, without Luma Plus. Bring it in through iii's `mcp-client` as [docs/mcp-servers.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/mcp-servers.md) says, one entry per account. Its sign-in takes only a Client ID Metadata Document, so the entry needs `auth.client_metadata_url`: an HTTPS address Luma can read, holding the client's name and its redirect address. Its tools become `mcp::<server>::<tool>`.

### Changes, and why not webhooks

Luma sends webhooks only to a public address. This worker looks instead: the engine's cron calls `luma::watch::tick` every minute, which looks when `checkEveryMinutes` have passed and compares with what it saw last, kept in iii's `state` worker (scope `luma-watch`):

| Source | Read through | Raises |
| --- | --- | --- |
| Calendars added with `luma::watch::add` (`cal-…`) | their public iCal feed | `event.added`, `event.changed` (name, time, place), `event.canceled` |
| Events added with `luma::watch::add` (`evt-…`) | Luma's API, with the default calendar's key | `registration.opened`, `registration.closed`, `spot.freed`, `event.changed`, `event.canceled`; the watch ends once the event has ended or is gone |
| Hosted calendars (`hostAccounts`) | Luma's API | `event.added`, `event.changed`, `event.canceled` for its events, and `guest.registered`, `guest.updated` (status, check-in) for those running or to come, a new event's first guests included |
| The person's feed, when connected | connect | `event.added` (a new registration or hosted event), `event.changed`, `event.left` (gone from their list: cancelled, or they cancelled or were declined) |

- The first look at a source only remembers it. An event that leaves a feed or a list before it started counts as gone; a list longer than five pages of 100 only speaks for the events it reached.
- A change is raised at least once: a source's record is replaced only when every change found in it was raised, so one the engine refused comes again with the next look, and the look's report lists it under `skipped`.
- One look runs at a time across the engine (a lock in the same state scope), so `luma::watch::check` during a scheduled look waits for it rather than raising the same changes again.
- What a look no longer reads (a removed watch, an account dropped from `hostAccounts`, a feed disconnected) is forgotten by it; a source it tried and could not read is kept, so a feed that was down is compared with what was seen before. A record is written only when it changed.
- A hosted calendar's events are listed from a day back, so one that has started keeps its guests in view for check-ins. Between looks only each guest's status and check-in are kept, never who they are, and only for events still in view.
- Luma allows 200 requests a minute per calendar; a look makes one per watched event, one to five per hosted calendar and one or more per hosted event's guest list. Luma answering "too many requests" ends that calendar's look; the next look starts afresh.

## Functions

What a person does in Luma's own app, and where each is done here. A host function takes `account`, the connect name of a Luma calendar, and uses the default account without it.

| Through an API: 9 of this worker's, and Luma's MCP server | Needs another route: 10 | Not possible: 1 |
| --- | --- | --- |
| **Luma's MCP server, through `mcp-client`:** resolve a link; search public events by keyword, place and date; the person's own events; an event they manage with its settings, hosts, ticket types and counts; a managed calendar's events; guests (filter, search, one guest's registration and tickets); approve, decline, waitlist; invite; change tickets; create and update events; ticket types, coupons, questions, co-hosts; messages to guests (blasts); calendars, contacts, tags, memberships; the person's profile | `luma::registration::form`: the ticket types and the host's questions | `luma::account::change`: the account's email, how it signs in, deleting it; only the person does that, in Luma's settings |
| `luma::events::cancel`: cancel an event for good, with or without refunds (the server cannot cancel) | `luma::registration::register`: register for a free event, answering the questions |  |
| `luma::guests::add`: put people on the list as Going with a free ticket, no invitation to accept (the server invites; it does not add) | `luma::registration::quote`: what a paid ticket costs as Luma's checkout shows it (the event, the ticket type, how many, each one's price, the total), under a quote id |  |
| `luma::calendars::events`: any public calendar's upcoming events, without an account or following it (the server lists only calendars the person manages) | `luma::registration::cancel`: say they are not going |  |
| `luma::watch::add`, `luma::watch::remove`, `luma::watch::list`, `luma::watch::check`: what is watched for changes; look now | `luma::tickets::mine`: their ticket's status and where to show it; its QR code and ticket key are an entry pass and never come back |  |
| `luma::on-change`: each change, as an iii event (the server has no changes to observe) | `luma::calendars::follow`, `luma::calendars::unfollow`: subscribe on Luma (`luma::watch::add` tells of new events without it) |  |
| `luma::watch::tick`: the scheduled look; the engine's cron calls it | `luma::invitations::list`: events they are invited to |  |
|  | `luma::registration::buy`: buy what a quote describes; it takes the whole quote, buys only once a person allowed that very call in approval-gate (a call held for approval never buys), and refuses with `Changed` if the price or anything else moved |  |
|  | `luma::guests::check-in`: a host checks a guest in; Luma's API reads check-ins but cannot make one |  |

The middle column is the guest's side of someone else's event, which neither Luma's API nor its MCP server acts on, and check-in. Each fails with `NeedsAnotherRoute`, naming the route planned (Luma's own pages, signed in as the person through the shared `web-sessions` worker), and sends nothing. The contracts are final, so callers can be written now.

## Events

`luma::on-change` carries `kind`, `source` (`{ kind: calendar | event | hosted | mine, id }`), `account` (null for a public feed), `event` as seen now (id, name, start and end, place, registration open, places left, waitlist, link), `before` and `fields` for a change, `guest` and `guest_before` for a guest, and `seen_at`. The skill has an example observer.

## With Google Calendar

Luma emails an invitation file for each event a person registers for, and its feed can be added to Google Calendar, so their Luma events also show in [`google-calendar`](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-calendar). That worker answers when; Luma (its MCP server and this worker) answers what Luma knows: registration and its state, places, prices, guests and changes. The two meet on the event's Luma link, which Luma puts in the calendar entry's description, and its UID, `evt-…@events.lu.ma`.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Luma calendar is connected, or none has that name | A person links a key |
| `SignInRequired` | Luma refused the key, or it is gone from the secret store | A person links a working key |
| `ServiceUnavailable` | Luma or connect could not be reached | Try again later |
| `ServiceRefused` | Luma answered with an error, such as `Event not found` | Read its `reason` |
| `UnexpectedAnswer` | Luma answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `FeedUnavailable` | A feed could not be read: iii's web worker is away, or Luma answered with an error or something that is not a calendar | Try again later; check the id |
| `LookUnavailable` | iii's state worker, which keeps the watch list and what was seen, could not be reached, or another look held it for two minutes | Try again later |
| `NeedsAnotherRoute` | Luma offers no way to do this through its API | Tell the person; the `route` says what is planned |
| `NotPossible` | Something only the person does to their own account | Tell the person where in Luma |

## Permissions

A public calendar's events and the watch list may be read by agents without approval, and watching changes only this worker's records. Cancelling an event and adding guests act in the person's name where guests see it and need approval, as do the guest's own actions once they work, `luma::registration::buy` above all, since it spends money; `luma::registration::quote` only prices a ticket. `luma::on-change`, `luma::watch::tick` and `luma::on-config-change` are the engine's to call. See `iii-permissions.yaml`.

## Observability

Each invocation is one wide event in the engine's logs, with the event id, counts and Luma's status on it; never a guest's email or answers. The worker turns off the SDK's copying of every function's input and output into the engine's traces (`III_DISABLE_TRACE_PAYLOADS`), since those hold guests and the person's own events.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Luma's API and the person's feed are reached through connect |
| `src/contracts.ts`, `src/contracts/` | The contracts, by area |
| `src/host.ts` | Cancelling, adding guests, and the reads the watcher compares |
| `src/feeds.ts`, `src/ics.ts` | The feeds, and reading iCal |
| `src/changes.ts`, `src/record.ts` | What counts as a change; what a look keeps, and comparing and raising one source |
| `src/look.ts`, `src/hosted.ts`, `src/watch.ts` | One look at every source; a hosted calendar's look; the watch list, the schedule and `luma::on-change` |
| `src/routes.ts` | What needs another route, and what is not possible |
| `src/settings.ts` | The settings |
| `tests/` | The handlers against stand-ins for connect, iii's web worker and state |
