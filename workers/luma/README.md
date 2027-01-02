# luma

[Luma](https://luma.com) events from both sides, for automations: changes on Luma become iii events (`luma::on-change` and `luma::events::on-event`) an automation starts from. For example, a new event on a calendar someone follows, registration opening, a place freeing on a full event, a new time or place, or a guest registering for an event they host. The worker sits beside Luma's own MCP server, which iii's [`mcp-client`](https://github.com/iii-hq/workers/tree/main/mcp-client) brings in: that server reads and changes events and guests; this worker does what it lacks (the changes, public calendar and Discover feeds, cancelling an event, adding guests) and holds the contracts for what neither offers yet. It holds no key: Luma's API and the person's own feed are reached through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), public feeds through iii's [`web`](https://github.com/iii-hq/workers/tree/main/web) worker.

## Install

```sh
iii call compose::add worker=luma worker=connect worker=web-sessions
```

It also uses iii's stock `web`, `cron`, `state`, `browser` and `approval-gate` workers. Put `luma::registration::register`, `luma::registration::buy`, `luma::registration::cancel`, `luma::calendars::follow`, `luma::calendars::unfollow`, `luma::guests::check-in`, `luma::events::cancel` and `luma::guests::add` in approval-gate's `always_ask`, so an agent's call of each waits for the person in every mode.

## Quickstart

Read or watch a public calendar or a city or community Discover page without an account. Resolve a calendar link with Luma's MCP server for its `cal-…` id. For Discover, copy the `discplace-…` value of `id` from the page's public iCal subscription link.

```sh
iii call luma::calendars::events calendar_id=cal-…
# { "unreadable_events": { "missing_uid": 0, "unreadable_start": 0 }, "events": [ { "event_id": "evt-…", "name": "…", "start_at": "…", "location": "…", "url": "https://luma.com/…" } ] }

iii call luma::watch::add id=cal-…

iii call luma::calendars::events calendar_id=discplace-…
iii call luma::watch::add id=discplace-…
```

The calendar list counts events it skipped in `unreadable_events`, once each, across the whole feed. An event without a readable start may fall in any date range.

If nobody is listening, `luma::watch::add` returns a `notice` with instructions. Observe `luma::on-change` or turn on public event alerts with interests. A null `notice` means an observer exists. Its filters and the check interval still apply. The first look remembers each feed. Later looks raise `luma::on-change` when an event appears, changes or disappears before it starts. Both feeds use `source.kind` of `calendar`. Filter on `source.id` to pick one.

## Configuration

Entry `default-luma` in the default Compose namespace (`luma` when started directly). Change it with `configuration::set`; the next look uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `checkEveryMinutes` | `10` | Minutes between checks. At `0` scheduled checks pause and new event watches are refused. Existing watches still expire. `luma::watch::check` still checks feeds and hosted calendars on request. |
| `eventAttempts` | `5` | How many times a look raises a change whose raise may have landed (it timed out) before it gives up on it and says `gave_up`; one the engine refused is raised again without bound |
| `hostAccounts` | `[]` | Which connected Luma calendars to watch for guests and event changes; empty: the default account, when one is connected |
| `mostHostedEvents` | `20` | How many events of each hosted calendar, running or to come, a look reads the guests of, soonest first; at most 50 |
| `quoteMinutes` | `15` | How long a quote from `luma::prepare` holds before the action must be prepared again |

`LUMA_SITE_ORIGIN`, in the worker's environment, is for a proof against a stand-in site only: a loopback origin (`http://127.0.0.1:<port>` or `http://localhost:<port>`) takes the place of `https://luma.com` in the site web-sessions drives, which web-sessions accepts only with `WEB_SESSIONS_ALLOW_LOOPBACK=1`. Any other value is ignored, with a warning when the worker starts. It is never a setting.

### Public event alerts

Alerts are off by default. Install [notify](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) and configure the person's own chat, then add a public calendar or Discover watch with `luma::watch::add`. In the worker's settings, turn on `alerts.on` and enter one or more `alerts.interests`, for example `["AI", "data science"]`. The first look establishes a baseline. Enabling alerts does not replay that baseline.

| Setting | Default | What it changes |
| --- | --- | --- |
| `alerts.on` | `false` | Enables alerts. The worker reads settings before matching and again immediately before sending. |
| `alerts.interests` | `[]` | An empty list silences everything. Any whole word or consecutive phrase in the public name or place matches, ignoring case and treating punctuation as word breaks. “AI” misses “paid” and “Haiti”. |
| `alerts.sources` | `[]` | Empty includes every watched `cal-…` and `discplace-…`. Listing IDs narrows the watches without adding any. |
| `alerts.mostPerDay` | `10` | Maximum attempts, including updates and uncertain sends, in a rolling 24 hours. Excess alerts are dropped, counted as `alerts.dropped` on the wide event and never queued. |
| `alerts.updates` | `false` | After a confirmed alert, send one update per new time or place on `event.changed`, even if the place that matched has changed. |

Only `event.added` starts an alert. Hosted calendars, the personal feed, individual event watches, name-only edits, `event.left` and `event.canceled` never alert. The internal `luma::alert` observer checks that the feed is still watched. It calls `notify::send` with the public name, start, place and, when present, an HTTPS event link on `luma.com` or `lu.ma` (a slug or `/event/evt-…`, without query or fragment). No account or guest details are included. Interests stay local to this worker in its iii settings. Only their count goes on the wide event. A model matcher would send interests to a model. This worker uses no model.

**Delivery is at most once per retained key.** A change may be raised repeatedly or arrive from two feeds. The worker uses the `evt-…` ID (including a Luma iCal UID), then the canonical public link, then the feed ID and opaque event ID together.

An update must change the start, end or place from the last sent update or unresolved intent. A later move back to an earlier time counts. A capped or released alert was never told, but its look still counts. The worker drops updates whose `seen_at` predates any retained look for the event, including the addition's look. An update can share the addition's look. An unreadable update time (`seen_at`) is stale and writes nothing.

If feeds disagree in the same look, a calendar (`cal-…`) wins over a Discover listing (`discplace-…`). Between two of the same kind, the lexicographically smaller source ID wins. If the other value was already sent, the worker sends the winner as an update. If the winner arrived first, the other report is stale. A repeat from the same source in that look cannot send again. A feed whose own data lags can still report old values under a new `seen_at`. No rule here can tell that apart.

A single durable compare-and-set in the state worker reserves both the key and a slot before calling notify. Only a successful reply lets the worker mark it sent. Notify accepts no idempotency key. A crash or a lost reply can lose an alert. An unresolved intent is reported as `ambiguous` on redelivery and never retried. A settings change that stops the send or a definite refusal (`NowhereToTell`, notify not installed, or an engine that did not say who called) releases the reservation. A released receipt holds no slot and cannot mark a value as a duplicate. An addition can retry from the same look or a later one. Every failure puts its tag and code, never its message, on the wide event as `alerts.failure`. A state worker unable to confirm a flush cannot authorize a send.

The private `<worker>.alerts` state scope holds up to 4,096 receipts, with hashed event identifiers and revisions, status, expiry, look time, the public source ID for updates and a reservation time for the last 24 hours. When full, it evicts the oldest capped or released receipt. If neither exists, it drops new alerts. Capped receipts expire after a day. Other receipts expire seven days after the start, extended for postponements and kept at least 24 hours from reservation. Alert processing and the quarter-hour sweep prune them, even after alerts are switched off. Delivery depends on the state adapter retaining acknowledged writes.

### Sign in on luma.com

Public calendar and Discover alerts work without a Luma sign-in. To join an event or cancel your own registration, choose **Connect Luma** in **Connections**. Use the Browser panel to sign in. The row turns **Connected** by itself once you're in; if it doesn't, press **I'm signed in**.

If you closed the tab too soon, use **Sign in again** beside that account. Check that the account shows as connected. With several sign-ins, pass the same `account` to `luma::tickets::mine`, `luma::prepare` and the action it prepares.

The service is `luma`. Only web-sessions keeps the session. When it lapses, a call fails with `NeedsPerson` and its `fix` says how to sign in again.

### Connect a calendar you manage

For changes to hosted events and guests, watching individual events, adding guests or cancelling an event you host, open **Other ways** under Luma and choose **Luma Plus hosting calendar**. [Create a key for that calendar](https://luma.com/calendar/manage/api-keys) and give it there. The console keeps it with connect as its only reader.

Each calendar needs its own key and gets its own account. An organization key has no calendar of its own and cannot be used here. If you linked a key as `luma` before the website took that name, link it again as `luma-api`.

### Connect your personal feed

For changes to events you host or attend, open **Other ways** and choose **Luma personal calendar feed** (`luma-feed`). In Luma, **Settings → Calendar Syncing → Add iCal Subscription** gives you a private link. Give just the value of its `id` parameter as the key.

Connect tries the link as you give it by reading the feed, and keeps only one Luma knows. It reads it again every few hours, and with **Check now** on the account's row.

### Beside Luma's MCP server

Luma runs an MCP server, `https://mcp.luma.com`, for any Luma account, without Luma Plus. Bring it in through iii's `mcp-client` as [docs/mcp-servers.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/mcp-servers.md) says, one entry per account. Its sign-in takes only a Client ID Metadata Document, so the entry needs `auth.client_metadata_url`: an HTTPS address Luma can read, holding the client's name and its redirect address. Its tools become `mcp::<server>::<tool>`.

### Changes, and why not webhooks

Luma sends webhooks only to a public address. The engine calls `luma::watch::tick` every minute. It checks the following sources once `checkEveryMinutes` have passed and someone observes `luma::on-change`. The built-in alert observer counts only with alerts on and interests set. While nobody observes, scheduled checks make no requests to Luma and leave the last readings in iii's `state` worker (scope `luma-watch`) alone. When observation resumes, the next check compares with those readings. A manual `luma::watch::check` updates them even without observers.

| Source | Read through | Raises |
| --- | --- | --- |
| Calendars (`cal-…`) added with `luma::watch::add` | their public iCal feed | `event.added`, `event.changed` (name, time, place), `event.canceled` |
| Discover pages (`discplace-…`) added with `luma::watch::add` | their public iCal feed | `event.added`, `event.changed` (name, time, place), `event.left` (no longer listed there: cancelled, moved, taken off the page, or pushed out by newer events; never read as cancelled) |
| Hosted calendars (`hostAccounts`) | Luma's API | `event.added`, `event.changed`, `event.canceled`, `registration.opened`, `registration.closed` and `spot.freed` for its events, and `guest.registered`, `guest.updated` (status, check-in) for those running or to come, a new event's first guests included |
| The person's feed, when connected | connect | `event.added` (a new registration or hosted event), `event.changed`, `event.left` (gone from their list: cancelled, or they cancelled or were declined) |

- The first look at a source only remembers it. An event that leaves a feed or a list before it started counts as gone; a list longer than five pages of 100 only speaks for the events it reached.
- A look always keeps what it read, and raises each change on its own. One whose raise fails stays due and is raised again at the next look, listed under `skipped` in the look's report and under `not_raised` with the engine's code on its wide event. A refusal (`FORBIDDEN`, `function_not_found`) never landed and stays due until it lands; a failure that may have landed (`TIMEOUT`) counts a try, and after `eventAttempts` tries the change is given up once, said as `gave_up`. A source no longer looked at, its watch removed or ended, takes what it had due with it, said as `gave_up` too. A change found again while due is raised once, from where it started; one undone before it was raised is not raised.
- One look runs at a time across the engine (a lock in the same state scope), so `luma::watch::check` during a scheduled look waits for it rather than raising the same changes again.
- What a look no longer reads (a removed watch, an account dropped from `hostAccounts`, a feed disconnected) is forgotten by it; a source it tried and could not read is kept, so a feed that was down is compared with what was seen before. A record is written only when it changed.
- A hosted calendar's events are listed from a day back, so one that has started keeps its guests in view for check-ins. Between looks only each guest's status and check-in are kept, never who they are, and only for events still in view.
- Luma allows 200 requests a minute per calendar; event watches make one request per event and account, and a feed check makes one to five per hosted calendar and one or more per hosted event's guest list. Luma answering "too many requests" ends that calendar's look; the next look starts afresh.

## Functions

What a person does in Luma's own app, and where each is done here. A host function takes `account`, the connect name of a Luma calendar, and uses the default account without it.

| Through an API: 10 of this worker's, and Luma's MCP server | Through Luma's own pages: 11 | Not possible: 1 |
| --- | --- | --- |
| **Luma's MCP server, through `mcp-client`:** resolve a link; search public events by keyword, place and date; the person's own events; an event they manage with its settings, hosts, ticket types and counts; a managed calendar's events; guests (filter, search, one guest's registration and tickets); approve, decline, waitlist; invite; change tickets; create and update events; ticket types, coupons, questions, co-hosts; messages to guests (blasts); calendars, contacts, tags, memberships; the person's profile | `luma::registration::form`: an event's ticket types with their prices, the number without a readable name (`unreadable_ticket_types`) and its registration button; no sign-in needed | `luma::account::change`: the account's email, how it signs in, deleting it; only the person does that, in Luma's settings |
| `luma::events::cancel::preview`, `luma::events::cancel`: what cancelling an event would do; cancel it for good, with or without refunds (the server cancels only an event without guests) | `luma::prepare`: get an action ready and stop before the step that acts; returns a quote with what the page shows the person is to approve |  |
| `luma::guests::add`: put people on the list as Going with a free ticket, no invitation to accept (the server invites; it does not add) | `luma::registration::register`: a free ticket (its price must read as free), or asking to join, with answers to the host's questions by their label |  |
| `luma::calendars::events`: upcoming events from a public calendar or a city or community Discover feed, without an account | `luma::registration::buy`: a paid ticket, paid with the card or Link saved on Luma; checkout must show exactly the approved total right before the click that pays; a payment that waits for the person (3-D Secure) stops with `NeedsPerson` |  |
| `luma::watch::add`, `luma::watch::remove`, `luma::watch::list`, `luma::watch::check`: watch public feeds and check for changes now | `luma::registration::cancel`: not going any more |  |
| `luma::on-change`: each change, as an iii event (the server has no changes to observe) | `luma::tickets::mine`: what the event's page says of their registration, and where the ticket is shown; never its QR code or key |  |
| `luma::watch::tick`: the scheduled look; the engine's cron calls it | `luma::calendars::follow`, `luma::calendars::unfollow`: subscribe on Luma (`luma::watch::add` tells of new events without it) |  |
| `luma::events::watch`, `luma::events::watch-status`, `luma::events::unwatch` — follow one event, check its watch or stop it | `luma::invitations::list`: events they are invited to |  |
|  | `luma::guests::check-in`: a host checks a guest in, found by email, on the event's check-in page; Luma's API reads check-ins but cannot make one |  |

The middle column is the guest's side of someone else's event, which neither Luma's API nor its MCP server acts on, and check-in. It runs on luma.com's own pages, signed in as the person, through the [`web-sessions`](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) worker; Luma's private JSON is never called. Every action is two calls:

1. `luma::prepare` with the action (`register`, `buy`, `cancel`, `follow`, `unfollow`, `check-in`) and what it needs runs the action's steps up to the one step that acts and stops before it. It returns a quote; `shows`, what the page showed, by part and field for field (the event, the ticket and its price, the host or the calendar, the guest; for `buy`, checkout's total); `asked`, what the call asked for that the page does not show; and for `buy` the total in the currency's smallest unit. Nothing before the step that acts changes what anyone else sees: for `register` and `cancel` it is the first click (Luma's one-click RSVP registers at the event's button), and a `buy` first checks that the ticket still costs what its card said a moment before, so the clicks that open checkout never register for free.
2. The action's own function takes the quote, `shows`, `asked` and the total, unchanged, so approval-gate's card shows the person exactly them. It acts only on that person's recorded allow of that very call, used once ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval); `NeedsPersonApproval` otherwise, whether the call was held, let through by a grant or a rule, or in mode `full`). It then builds the write from those approved arguments with web-sessions' `approvedWrite` and runs the same steps again: right before the step that acts, the page is read again and must show exactly `shows`, field for field as the page writes it (`NotAsAgreed` otherwise, with nothing done). The preview right before that step names to whom it goes (the host, the calendar, the guest) or, for `buy`, checkout's total, and every element those match must read the same (`PageChanged` otherwise).
3. A run that fails once the step that acts has acted may have done it: the worker reads the event's or calendar's page back, answers `done` when it shows the action took, and `OutcomeUnknown` otherwise. It never runs the action again.

A check-in is answered as `done` only when the guest's panel says "Checked in", with a time or without, and nothing else behind their address. Anything else it says is `OutcomeUnknown`: look on the event's check-in page.

For a purchase, `done` requires the approved event's page to show “You're In”. A pending request or a waitlist entry leaves payment unconfirmed. Following requires “Follow” to change to “Following” on the approved calendar. Unfollowing requires the reverse. If `done` is false, check the ticket or calendar before preparing another action. The click may have taken effect.

A quote holds for `quoteMinutes` and is used once; words other than the quote's are refused (`QuoteRefused`). Where each step reads and clicks is in `src/pages.ts`, marked by how it is known: the event's page, its ticket card and a calendar's page were seen on Luma's public pages; the registration dialog, checkout, the home page and the check-in page are seen only signed in, so a step there that does not match fails with `PageChanged`, naming the step, and nothing after it runs.

The invitation list on the signed-in home page is inferred. `luma::invitations::list` returns an empty list only when it finds the expected container empty. A missing list or unreadable entry gives `UnexpectedPage`. Check the page directly in that case.

For a free registration or cancellation, check `page_says` alongside `done`. A pending request or a waitlist entry still needs a place. An unfamiliar response leaves the action unconfirmed. Read `luma::tickets::mine` before trying again.

## Events

### One event

To follow one event with a connected Luma Plus key, choose a `watch_id`, observe `luma::events::on-event` filtered on `input.watch_id`, then call `luma::events::watch` with that ID, `thing` containing `event_id` and optionally `account`, and `expires_at` up to 30 days ahead. The answer gives the initial state. Replace old `evt-…` entries this way. They drop out of the feed list because they have no chat or expiry.

Only a matching observer triggers a check. While it is away the watch keeps its news and compares again on return. A change that comes and goes between checks can be missed. Read `items` in order and deduplicate by each item's `event_id`. Kinds are `registration_opened`, `registration_closed`, `spot_freed`, `rescheduled`, `place_changed`, `ended` and `canceled`. The snapshot includes an event-specific place identifier so an address or meeting link never has to go out. Read the details through Luma's MCP server.

A first 404 starts nothing. A later 404 means canceled. The watch ends when the event ends, on cancellation, at expiry, after an hour without an observer or after repeated unreadable answers. Downtime and rate limits back off. `luma::events::watch-status` returns the last state and `untold` without asking Luma. Calling `watch` again counts its answer as told. `luma::events::unwatch` stops silently. The worker runs `luma::events::watch-look` itself, and forgets the account's watches once Connect confirms that it was removed.

### Feeds and hosted calendars

Public watches skip iCal entries marked `CANCELLED`. A previously active entry that leaves the watch produces `event.left` on Discover or `event.canceled` on a calendar, replacing any pending addition or update for that entry. The direct feed read preserves the reported status.

`luma::on-change` carries `kind`, `source` (`{ kind: calendar | hosted | mine, id }`), `account` (null for a public feed), `event` as seen now (id, name, start and end, place, registration open, places left, waitlist, link), `before` and `fields` for a change, `guest` and `guest_before` for a guest, and `seen_at`. The skill has an example observer.

## With Google Calendar

Luma emails an invitation file for each event a person registers for, and its feed can be added to Google Calendar, so their Luma events also show in [`google-calendar`](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-calendar). That worker answers when; Luma (its MCP server and this worker) answers what Luma knows: registration and its state, places, prices, guests and changes. The two meet on the event's Luma link, which Luma puts in the calendar entry's description, and its UID, `evt-…@events.lu.ma`.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Luma calendar is connected, or none has that name | A person links a key |
| `SignInRequired` | Luma refused the key, or it is gone from the secret store | A person links a working key |
| `ServiceUnavailable` | Luma or connect could not be reached | Try again later |
| `ServiceRefused` | Luma answered with an error, such as 404 for an event it does not know | Read its `status`; its `reason` says what the status means, never Luma's own words |
| `UnexpectedAnswer` | Luma answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `FeedUnavailable` | A feed could not be read: iii's web worker is away, or Luma answered with an error or something that is not a calendar | Try again later; check the id |
| `LookUnavailable` | iii's state worker, which keeps the watch list and what was seen, could not be reached, or another look held it for two minutes | Try again later |
| `NeedsPerson` | The luma.com sign-in lapsed or never happened, or a payment waits for the person (`payment_confirmation`) | Show its `fix`; never retry |
| `EventChanged` | Luma has the event (its name, start, guests going, payments or ticket type) otherwise than the call said; nothing was sent | Read it again and ask with what it says now |
| `NeedsPersonApproval` | No person allowed exactly this call | Ask in a way the person can approve; nothing was done |
| `QuoteRefused` | The quote is unknown, used, expired, or `shows`, `asked` or the total differ from it | Call `luma::prepare` again |
| `NotAsAgreed` | The page no longer shows what the person approved | Prepare again and show the person what it shows now |
| `PageChanged`, `UnexpectedPage` | A page is not as `src/pages.ts` expects | The steps need updating; nothing after it ran |
| `TooFast` | Going on now would be faster than a person | Wait `retry_after_ms` |
| `OutcomeUnknown` | An action acted (or was sent) and what happened could not be read back: it may have happened | Look with `luma::tickets::mine` (or on the calendar's or the check-in page) before preparing it again; never retry it blindly |
| `NotPossible` | Something only the person does to their own account | Tell the person where in Luma |

## Permissions

Public calendar and Discover events, the watch list, a registration form, the person's own ticket and invitations may be read by agents without approval, and so may `luma::prepare`, which stops before anything changes; watching changes only this worker's records. Cancelling an event and adding guests reach the guests: each runs only on the person's own allow of that very call, whose line names the event, and for a cancellation how many guests are going, whom Luma tells and whether those who paid are refunded. For adding guests it names every address, or how many they are where they do not fit; `luma::guests::add` runs only when the person was shown the whole call, which takes a gate that signs that and a worker with the deployment's [receipt key](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#signed-receipts). Luma tells the guests of an event that has ended only when it refunds them, and refunds what was paid by card, not crypto. Registering, buying, cancelling a registration, following, unfollowing and checking a guest in act on luma.com in the person's name: each needs the person's own allow of that very call, which approval-gate's `always_ask` asks for and `person-approval` checks; `luma::registration::buy` spends money. `luma::on-change`, `luma::watch::tick`, `luma::alert` and `luma::on-config-change` are the engine's to call. See `iii-permissions.yaml`.

## Observability

Each invocation is one wide event in the engine's logs, with the event id, counts and Luma's status on it; never a guest's email or answers. The worker turns off the SDK's copying of every function's input and output into the engine's traces (`III_DISABLE_TRACE_PAYLOADS`), since those hold guests and the person's own events.
