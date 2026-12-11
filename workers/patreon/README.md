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
| `raise_attempts` | `5` | How many looks of one copy raise the same pending event before it stops and reports it (`gave_up`) |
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
| Hear when a creator posts |  | `patreon::posts::check`, which raises `patreon::on-post`; it refuses, so the event is not raised |  |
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
| Pay what a membership owes, such as a declined charge (spends money) |  | `patreon::payments::create` |  |
| Buy from a creator's shop (spends money) |  | `patreon::purchases::create` |  |
| Give someone a membership (spends money) |  | `patreon::gifts::create` |  |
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

**Writes in the person's name are one class.** Joining, changing tier, ending a membership, paying, buying, giving a membership, choosing a payment method, commenting, editing or deleting a comment, liking, messaging, posting in a chat, blocking and unblocking each spend the person's money, end what they paid for, or reach another person. Each declares itself a write, so the rules hold it for a person, and each goes ahead only on that person's recorded allow for exactly its arguments: shown in words (what, to whom, how much), used once, and refused if anything changed since. A held call, a standing rule or a permissive mode is not that allow. No worker records one, so these fifteen refuse whatever the rules answer; `tests/approval.test.ts` calls each under a hold, a standing rule, the rules' permissive mode and no guard at all. Changing notification settings is a write the rules hold too, outside that class: it reaches no one else.

**Events.** `patreon::on-membership` is raised when a membership started (new, rejoined, or on a new run of pledging), ended, changed status, tier or next amount, or is about to lapse (cancelled, or a payment declined, within `lapse_days` of its end), from a look every `poll_minutes`; without a connected Patreon account nothing looks. It carries `membership_id`, and `membership` as `patreon::memberships::list` gives it, left out for one Patreon no longer lists or that the look raising the event could not read. `patreon::on-post` is raised by `patreon::posts::check`, which refuses with `NotOffered`, so it is served for observers and not raised.

**Delivery.** Content events (`patreon::on-membership`, and `patreon::on-post` when it is raised) are raised at least once, each carrying an `event_id` that is stable for that thing, such as `patreon:<account>:membership:<membership id>:<change>:<epoch>.<counter>`. Subscribers deduplicate on it. The epoch is chosen when the starting point is recorded, so a record that was lost and started again never gives an id already used. The counter only grows: it is kept with the membership's record in iii's `state` and advanced by the compare-and-set that records the change (one counter for starts, ends and changes, one for lapses), never built from the states themselves, so a payment declined, fixed and declined again is three ids, and copies of the worker give one change one id.

- **A starting point, then only what was raised.** The first look for an account records what is there and raises nothing, an open lapse included. After that a look reserves each new event in the record as pending by compare-and-set, raises every pending event, and records which reached the engine by a second compare-and-set. A crash, a raise that did not land or a lost record leaves the event pending, and the next look raises it again with the same id, carrying the membership as that look sees it.
- **Nothing lost silently.** A look that did not end with everything raised and recorded says why in its `code`, on its output and its wide event: `read_failed`; `record_unreadable` (a record this worker did not write, left as it is; deleting the key `followed/<account>` in the scope `patreon` starts again); `raise_failed`; `record_failed`; `record_conflict`; `gave_up` with `given_up`, the ids it stopped raising; or `skipped` with `skipped`, the memberships Patreon listed but this look could not read (no campaign to name them by, or missing from the answer), kept as recorded rather than ended.
- **Bounded raising again.** A copy of the worker raises one pending event at most 5 times (`raise_attempts`), then leaves it pending and reports it as `gave_up` on every look. The count is kept in the copy's memory, so a restarted worker counts as a new copy.
- **What `state` holds.** One record per account: its epoch; per membership, SHA-256 fingerprints of its status, tiers, next amount, run of pledging and open lapse, salted with the account and membership id, and the two counters; the pending events (id, kind, which facets changed, when seen); and the ids of memberships no look could read yet. No name, amount or status is stored as such, but the fingerprints are not keyed: a reader of `state` who knows the ids could guess a small value, such as a status, by trying each.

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
| `NotOffered` | The function needs the web sessions route: Patreon's API does not give a patron's sign-in what it asks | The campaign's `url` or `pledge_url` opens it on patreon.com |
| `NotPossible` | Behind the layer, `watched::set`: Patreon has no watched mark | Nothing to do: Patreon keeps only where playback stopped |

Behind the layer, the same failures arrive as the layer's `ServiceFailed`, with the `sign_in_url` where a person must act.

## Permissions

The functions that read are open to agents. Every write is left out, so it needs approval: `patreon::memberships::create`, `patreon::memberships::update`, `patreon::memberships::delete`, `patreon::payments::create`, `patreon::purchases::create`, `patreon::gifts::create`, `patreon::payment-methods::update`, `patreon::comments::create`, `patreon::comments::update`, `patreon::comments::delete`, `patreon::likes::set`, `patreon::messages::send`, `patreon::chats::send`, `patreon::blocks::create`, `patreon::blocks::delete` and `patreon::notification-settings::update`. So are `patreon::memberships::check` and `patreon::posts::check`, which raise events others act on. `patreon::on-config-change` and the two events are the worker's own.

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
| `src/events.ts` | The two events and the check that raises one |
| `src/follow.ts` | Following the memberships: the record in `state`, the look, the poll |
| `src/changes.ts` | What changed between two looks, as events with their `event_id` |
| `src/refusals.ts` | Why each function refuses, the route it names, and the handlers that refuse |
| `src/identity.ts` | The one request everything comes from, and reading Patreon's JSON:API answer |
| `src/functions.ts` | The worker's own handlers |
| `src/watching.ts` | The operations behind the watching layer |
| `src/settings.ts` | The settings |
| `tests/` | The handlers against a stand-in for connect, behind the watching layer (`watching/testing`), following memberships, and that no write in the person's name reaches Patreon on a hold, a standing rule, a permissive mode or no guard |
