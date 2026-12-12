# patreon

A patron's Patreon memberships, tiers and the creators they support, as functions on the engine, for any Patreon account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). It is also one service behind [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching): `watching::subscriptions::list` includes the person's Patreon memberships.

The worker holds no token. It tells connect how Patreon signs people in, and sends every request through `connect::request`, which adds the account's token.

## Install

```sh
iii call compose::add worker=patreon worker=connect worker=watching
```

`watching` is needed only for the layer's functions; the worker's own functions work without it. Following memberships keeps its record in iii's `state` worker.

## Quickstart

With an account connected (below):

```sh
iii call patreon::memberships::list status='["active_patron"]'
# { "memberships": [ { "id": "…", "patron_status": "active_patron",
#   "campaign": { "id": "…", "name": "…", "url": "https://www.patreon.com/…", "currency": "USD" },
#   "tiers": [ { "id": "…", "title": "Supporter", "amount_cents": 500 } ],
#   "currently_entitled_amount_cents": 500, "next_charge_date": "…" } ] }

iii call watching::subscriptions::list services='["patreon"]'
```

## Configuration

Patreon accounts are connected through `connect`, which needs an OAuth client for Patreon once, set up by whoever runs the engine:

1. At [patreon.com/portal/registration/register-clients](https://www.patreon.com/portal/registration/register-clients), create a client for API version 2 with `<public_url>/connect/callback` as its redirect URI (`connect::clients::list` shows the exact address).
2. Put its client secret in the secret store with `connect` as its reader, and give connect the client: `connect::clients::set` with `service=patreon`, the client id and `client_secret=secret://<NAME>`.
3. A person opens `<public_url>/connect` and presses **Connect Patreon**. Patreon asks them to allow `identity`, `identity.memberships` and `campaigns`: who they are, their memberships, and the campaigns of those memberships.

Settings, in the entry `patreon`, changed with `configuration::set` while the worker runs:

| Setting | Default | What it changes |
| --- | --- | --- |
| `tiers` | `true` | Whether Patreon is asked for each membership's tiers. Patreon has timed out on that question for accounts with hundreds of memberships; the worker then asks again without tiers. Off skips the first try |
| `tiers_seconds` | `8` | How long the question with tiers may take before the worker asks again without them. At most 15: the question without tiers needs the rest of `watching`'s `service_timeout_seconds` (20 unless set) |
| `former_are_subscriptions` | `false` | Whether `watching::subscriptions::list` counts memberships the person has ended. `patreon::memberships::list` always has them |
| `poll_minutes` | `60` | How often the memberships are looked at for `patreon::on-membership`; `0` turns following off, and nothing looks without a connected account. Each look is one request to Patreon, two when the request with tiers is given up |
| `raise_attempts` | `5` | How many times the same event is raised in a way that may have landed (timed out, interrupted, or answered and could not be recorded), counted in its record across every copy and restart, before it gives the event up: takes it off the due list for good and reports its id (`given_up`) |
| `raises_per_look` | `25` | How many due events one look raises, oldest first; the rest stay due, unclaimed, for the next look (`more_due`) |
| `max_due` | `1000` | How many events may wait to be raised for one account. A look that would take more is held (`due_full`) until what is due is taken |
| `lapse_days` | `3` | How many days before a cancelled or declined membership ends `patreon::on-membership` says it is lapsing; `0` says nothing ahead |
| `account` | empty | The connected account whose memberships are followed; the default account when empty |

## What a patron can do in Patreon, and how it is reached here

Every function takes `account`, the name of a connected Patreon account, and uses the default account without it. The `patreon::watching::…` operations are internal: callers reach them through `watching::…`, and every read among them answers with `account`, the account it read through (the one named, or the default's name). The worker also serves `patreon::watching::version`, the version of the layer's contract it speaks.

| In Patreon's own app | Through the API | Needs another route | Not possible |
| --- | --- | --- | --- |
| See every membership: creator, tier, status, what they pay, have paid, next charge | `patreon::memberships::list` |  |  |
| See the creators' campaigns: page, what they make, how they charge, podcast feed on/off | `patreon::campaigns::list` |  |  |
| See whom they support, beside every other watching service | `patreon::watching::subscriptions::list` |  |  |
| Hear when a membership starts, ends, changes or is about to lapse | `patreon::on-membership`, raised by `patreon::memberships::check` every `poll_minutes` |  |  |
| Read a creator's posts |  | `patreon::posts::list` |  |
| See what is new from everyone they support |  | `patreon::watching::releases::list` |  |
| Hear when a creator posts |  | `patreon::posts::list`; posts are not raised as events |  |
| See the Library: Saved posts, Recently played |  | `patreon::watching::lists::list` |  |
| See the posts on a Library list |  | `patreon::watching::list-items::list` |  |
| Save a post for later |  | `patreon::watching::list-items::add` |  |
| Take a post off Saved posts |  | `patreon::watching::list-items::remove` |  |
| Pick up where they stopped in a video or audio post |  | `patreon::watching::progress::get` |  |
| Move where they stand in a post |  | `patreon::watching::progress::set` |  |
| See what they played (Library, Recently played) |  | `patreon::watching::history::list` |  |
| Read the comments under a post |  | `patreon::comments::list` |  |
| Read direct messages with creators |  | `patreon::messages::list` |  |
| Read a creator's community chats |  | `patreon::chats::list` |  |
| See what they bought in creators' shops |  | `patreon::purchases::list` |  |
| Read their notifications |  | `patreon::notifications::list` |  |
| Find creators |  | `patreon::creators::search` |  |
| See whom they blocked |  | `patreon::blocks::list` |  |
| See their notification settings |  | `patreon::notification-settings::get` |  |
| See their saved payment methods |  | `patreon::payment-methods::list` |  |
| Change their notification settings |  | `patreon::notification-settings::update` |  |
| Join a creator at a tier (spends money) |  | `patreon::memberships::create` |  |
| Change tier or amount (spends money) |  | `patreon::memberships::update` |  |
| End a membership: cancel a paid one, or leave a free one |  | `patreon::memberships::delete` |  |
| Pay what a membership owes, such as a declined charge (spends money) |  | `patreon::payments::create`; its arguments carry no amount, so a person approving it does not see what it spends |  |
| Buy from a creator's shop (spends money) |  | `patreon::purchases::create`; its arguments carry no amount, so a person approving it does not see what it spends |  |
| Give someone a membership (spends money) |  | `patreon::gifts::create`; its arguments carry no amount, so a person approving it does not see what it spends |  |
| Choose which saved payment method pays (money) |  | `patreon::payment-methods::update` |  |
| Comment, or answer a comment |  | `patreon::comments::create` |  |
| Edit their own comment |  | `patreon::comments::update` |  |
| Delete their own comment |  | `patreon::comments::delete` |  |
| Like a post or a comment, or take the like back |  | `patreon::likes::set` |  |
| Send a creator a direct message |  | `patreon::messages::send` |  |
| Post in a creator's community chat |  | `patreon::chats::send` |  |
| Block someone |  | `patreon::blocks::create` |  |
| Unblock someone |  | `patreon::blocks::delete` |  |
| Mark a post watched |  |  | `patreon::watching::watched::set` (`NotPossible`: Patreon has no watched mark, only a resume position) |
| **Count** | **4** | **35** | **1** |

Patreon's API gives a patron's sign-in their identity and memberships, nothing more. Every function in the middle column has its input and output, and fails with `NotOffered` naming the route that reads patreon.com's own pages as the person (the signed-in web sessions route).

**Writes in the person's name are one class.** Joining, changing tier, ending a membership, paying, buying, giving a membership, choosing a payment method, commenting, editing or deleting a comment, liking, messaging, posting in a chat, blocking and unblocking each spend the person's money, end what they paid for, or reach another person. Each is marked `onBehalf` (`spends` or `sends`), has `NeedsPersonApproval` among its failures and a `<id>::describe` saying what it would do and for which account ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), and is kept in approval-gate's `always_ask`. Patreon's API offers none of them, so each contract says why (`refuses`), and its handler, `person-approval`'s `refusing`, answers `NotOffered` and its route without asking approval-gate for anything: it spends no allow. A deployment that has them in `always_ask` still has approval-gate hold an agent's call and ask the person before the worker sees it; the allowed call then refuses the same way. `tests/approval.test.ts` calls each under approval-gate's hold, a standing rule, the rules' permissive mode, no guard at all and a person's exact allow, on approval-gate's stand-in: each refuses, the gate is asked nothing, and nothing reaches Patreon. Changing notification settings is a write the rules hold too, outside that class: it is marked `onBehalf: "nobody_else"`, since it reaches no one else, and so is `patreon::memberships::check`, which writes only the worker's own record and raises the worker's own event.

**Events.** `patreon::on-membership` is raised when a membership started (new, rejoined, or on a new run of pledging), ended, changed status, tier or next amount, or is about to lapse (cancelled, or a payment declined, within `lapse_days` of its end), from a look every `poll_minutes`; without a connected Patreon account nothing looks. It carries what identifies the membership and its change: `change`, `changed` (the facets that moved, `status`, `tier`, `amount`, never their values), `membership_id`, and, while Patreon lists the membership, its `patron_status` (one of the three Patreon documents, or null: one it does not document comes as null, and the look reports `unknown_status`). It carries nothing the membership costs or has paid, no creator, no tier, no name and no email: an observer reads those with `patreon::memberships::list`. Posts are not raised as events: a creator's posts are read with `patreon::posts::list`, and what is new from everyone the person supports with `watching::releases::list`; both need the web sessions route and fail with `NotOffered`.

**Delivery.** `patreon::on-membership` events are raised at least once, except an event the worker gave up on, which is reported with its id (`given_up`); each carries an `event_id` that is stable for that thing, such as `patreon:<account>:membership:<membership id>:<change>:<epoch>.<counter>`. Subscribers deduplicate on it. The epoch is chosen when the starting point is recorded, so a record that was lost and started again never gives an id already used. The counter only grows: it is kept with the membership's record in iii's `state` and advanced by the compare-and-set that records the change (one counter for starts, ends and changes, one for lapses), never built from the states themselves, so a payment declined, fixed and declined again is three ids, and copies of the worker give one change one id.

- **A starting point, then only what was raised.** The first look for an account records what is there and raises nothing, an open lapse included. After that a look reserves each new event in the record as pending by compare-and-set, then raises up to `raises_per_look` pending events one at a time, each write recording how the raise before it went and claiming the next. A crash, a raise that did not land or a lost record leaves the event pending, and the next look raises it again with the same id, carrying the status as that look sees it. A change that happens and is undone between two looks is never seen, so it is not raised.
- **Nothing lost silently.** A look that did not end with everything raised and recorded, or that recorded a starting point, says why in its `code`, on its output and its wide event (a request to Patreon that fails fails the check itself, with connect's failure): `read_failed` (the record could not be read, or Patreon answered without a memberships list, which counts as unread, never as none, so nothing is ended); `record_unreadable` (a record this worker did not write, left as it is and reported on every look, nothing raised, until the key `followed/<account>` in the scope `patreon` is deleted, as with `iii call state::delete scope=patreon key=followed/<account>`); `raise_failed`; `record_failed`; `record_conflict`; `gave_up` with `given_up`, the ids of the events it gave up on (`given_up` comes with `gave_up`, `raise_failed`, `more_due`, `due_full`, `unknown_status`, `record_failed` or `record_conflict`, so read the field, not only the code); `due_full`, while the due list is full (below); `more_due`, when it raised `raises_per_look` events and left the rest due for the next look; `unknown_status`, when an event it raised carries null for a status Patreon gave that this worker does not know; or `skipped` with `skipped`, the memberships Patreon listed but this look could not read (no campaign to name them by, or missing from the answer), kept as recorded rather than ended; or `starting_point`, on the first look for an account and on the first after its record was deleted, so a reset shows.
- **Raising again is bounded by what a failure proves.** A raise the engine refused before it reached anyone (`function_not_found` or `FORBIDDEN`) never landed: the event stays due and is raised again at every look, under the same id, with no limit on attempts; the due list it waits in is capped by `max_due` (below). Any other failed raise counts as one that may have landed (it timed out, as `TIMEOUT`, was interrupted, or its answer was lost), and so does one that landed and could not be recorded; after 5 (`raise_attempts`), counted for the event in its record, the event is given up: the next look takes it off the due list for good, its change recorded as seen, and reports its id in `given_up`. A restart or another copy never brings it back. When that look's write fails, the write may have landed without an answer, so the ids are reported then as well (with `record_failed`): an id can be reported twice, never not at all, except by a worker that stops in the middle of the look, whose wide event is lost with it. If such a write did not land, the event stays due with its count as stored, and the next look of any copy acts on that count. Each of those raises may have reached a subscriber, so one event can arrive more than once. As `watching`'s rule says, a raise made while the worker had no connection to the engine counts too: iii-sdk 0.27.1 holds such a call, sends it if the connection is back in time and fails it as `TIMEOUT` if not, and the failure does not say which happened. A try is claimed in the record by compare-and-set immediately before that event's raise: every copy and every restart reads the same total, and two copies never raise past the bound together, since the second one's write conflicts and it raises nothing. A refused raise gives its claim back in the next write; when that write does not land, the claim stays counted. So a count runs high, never low: a refused raise whose give-back did not land, a claim whose answer is lost, a raise the worker stops in the middle of, and a refused raise another copy counts while it is still on its way each cost one try of that one event. The event is then given up early, the safe direction. A look whose write fails stops there, so while `state` loses every answer each look costs the oldest due event one try, raises nothing, and reports `record_failed`: after `raise_attempts` such looks that event is given up without ever having been raised, and is reported with its id in `given_up`. The counts hold only while every copy of the worker keeps them: a copy of a version without them drops them when it writes the record.
- **A full due list holds the look.** At most 1,000 events (`max_due`) wait to be raised for one account. A look that would take more records nothing new and leaves its record where it was, raises again what is due, and reports `due_full` on every look (or `record_failed` or `record_conflict` when it could not record what it raised). Once the engine takes events again the list drains, and the next look finds the net change since the record stopped, from where it stopped: a membership that changed twice meanwhile arrives as one change. Only events still raised wait in it: a refused raise stays, one given up leaves. A look while nothing is due goes ahead, so one look's changes never hold the account for good: each time the list is empty, one look's changes may take it past `max_due`.
- **A look raises a bounded number.** A look raises at most 25 due events (`raises_per_look`), the oldest, one at a time, claiming each try just before its raise; the rest stay due and unclaimed, the look reports `more_due`, and the next look goes on with them. Each raise can take up to 30 seconds, so a look with a long due list can outlast the poll's own call of `patreon::memberships::check`, which gives up after 30 seconds: the poll logs that, the look runs on to its end, and the next look waits for it. A look stopped in its middle, as when the worker stops, keeps everything it recorded: its new events stay reserved, what it raised and did not record is raised again, and the one raise or claim in flight when it stopped counts as a try.
- **What raising again costs.** It reads nothing more from Patreon: a look makes the same request whatever is due (two when the request with tiers is given up), and an event raised again carries the status as that request saw it. Each due event a look raises costs one call of `patreon::on-membership`, at most `raises_per_look` (25) per look, so a full list of 1,000 takes 40 looks to go round once. Each entry, about 255 bytes, is part of the whole record, which a look reads once and writes once per raise and once more after the last, so at most `raises_per_look` + 1 times: at the default `max_due`, a full list is about 255 KB of record, or one look's changes more when they came onto an empty list. Nothing starts again from a new starting point: a first look raises nothing for what exists, so that would lose what was not yet recorded.
- **What `state` holds.** One record per account: its epoch; per membership, SHA-256 fingerprints of its status, tiers, next amount, run of pledging and open lapse, salted with the account and membership id, and the two counters; the due list, at most `max_due` (1,000) pending events, or one look's changes when they alone are more, of about 255 bytes each (id, kind, which facets changed, when seen, and about 13 bytes of attempt count); and the ids of memberships no look could read yet. No name, amount or status is stored as such, but the fingerprints are not keyed: a reader of `state` who knows the ids could guess a small value, such as a status, by trying each.

**Why posts need another route.** Patreon's API serves a campaign's posts (`/api/oauth2/v2/campaigns/{id}/posts`) only to a token its owner authorized; a patron's token gets none. patreon.com's own pages read them, as the person, from `/api/posts?filter[campaign_id]=…`. A creator who turns on podcast feeds gives each member a private RSS address for audio and video posts; it carries a token of the person's own, and connect does not put a `secret://` value into a request's query, so this worker does not read it.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Patreon account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Patreon ended the sign-in, or the person removed the app | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Patreon or connect could not be reached | Try again later |
| `ServiceRefused` | Patreon answered with an error, such as 429 when its limit of 100 requests a minute per sign-in is reached | Its `status`. Patreon puts its reason in a JSON:API `errors` list, and connect reads a reason only from `error_description`, `message` or `error`, so `reason` says none was given |
| `UnexpectedAnswer` | Patreon answered with something this worker cannot read | Try again; if it stays, Patreon changed its answer |
| `AnswerTooLarge` | Patreon's answer is larger than connect hands on | With `tiers` on, the worker already asked again without tiers; raise connect's `most_answer_megabytes` |
| `NeedsPersonApproval` | Declared by every write in the person's name (no allow of exactly this call, with its `reason`). None of them raises it: each refuses with `NotOffered` first | Nothing to do: give the person the campaign's `url` or `pledge_url` |
| `NotOffered` | The function needs the web sessions route: Patreon's API does not give a patron's sign-in what it asks | The campaign's `url` or `pledge_url` opens it on patreon.com |
| `NotPossible` | Behind the layer, `watched::set`: Patreon has no watched mark | Nothing to do: Patreon keeps only where playback stopped |

Behind the layer, the same failures arrive as the layer's `ServiceFailed`, with the `sign_in_url` where a person must act.

## Permissions

The functions that read are open to agents. Every write is left out, so it needs approval: `patreon::memberships::create`, `patreon::memberships::update`, `patreon::memberships::delete`, `patreon::payments::create`, `patreon::purchases::create`, `patreon::gifts::create`, `patreon::payment-methods::update`, `patreon::comments::create`, `patreon::comments::update`, `patreon::comments::delete`, `patreon::likes::set`, `patreon::messages::send`, `patreon::chats::send`, `patreon::blocks::create`, `patreon::blocks::delete` and `patreon::notification-settings::update`. So is `patreon::memberships::check`, which raises the event others act on. `patreon::on-config-change` and the event are the worker's own. The describe functions (`<id>::describe`) change nothing and are open.

Put the fifteen writes in the deployment's approval-gate `always_ask`, so an agent's call of one waits for the person in every mode. Each refuses with `NotOffered` whatever the person decides. Spending the person's money (`onBehalf: "spends"`): `patreon::memberships::create`, `patreon::memberships::update`, `patreon::memberships::delete`, `patreon::payments::create`, `patreon::purchases::create`, `patreon::gifts::create`, `patreon::payment-methods::update`. Reaching someone else as them (`onBehalf: "sends"`): `patreon::comments::create`, `patreon::comments::update`, `patreon::comments::delete`, `patreon::likes::set`, `patreon::messages::send`, `patreon::chats::send`, `patreon::blocks::create`, `patreon::blocks::delete`. Changing notification settings is not in the class: it reaches no one else.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Patreon signs people in and whose the sign-in is |
| `src/contracts.ts` | The worker's own functions, and everything a caller imports (`patreon/contracts`) |
| `src/shapes.ts` | A membership, campaign, tier and post, and the failures |
| `src/reads.ts` | Comments, messages, chats, purchases, notifications, finding creators and the posts check: the reads that refuse |
| `src/writes.ts` | Joining, changing tier, ending, paying, buying and giving: the contracts that refuse, and the list of every write a person approves |
| `src/social.ts` | Comments, likes, messages, chats and blocking: what reaches other people |
| `src/account.ts` | Notification settings and payment methods |
| `src/events.ts` | The event and the check that raises it |
| `src/follow.ts` | Following the memberships: the record in `state` and the look |
| `src/poll.ts` | When to look: every `poll_minutes`, with a connected account |
| `src/changes.ts` | What changed between two looks, as events with their `event_id` |
| `src/refusals.ts` | Why each function refuses, the route it names, and the handlers that refuse |
| `src/identity.ts` | The one request everything comes from, and reading Patreon's JSON:API answer |
| `src/functions.ts` | The worker's own handlers |
| `src/approval.ts` | The writes in the person's name, which refuse before asking for approval; and the line the person approving one would read |
| `src/describe.ts` | The describe contracts approval-gate calls for those lines |
| `src/watching.ts` | The operations behind the watching layer |
| `src/settings.ts` | The settings |
| `tests/` | The handlers against a stand-in for connect, behind the watching layer (`watching/testing`), following memberships, and that every write in the person's name refuses before asking approval-gate anything, on a hold, a standing rule, a permissive mode, no guard or a person's allow |
