# patreon

A patron's Patreon memberships, tiers and the creators they support, as functions on the engine, for any Patreon account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). It is also one service behind [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching): `watching::subscriptions::list` includes the person's Patreon memberships.

The worker holds no token. It tells connect how Patreon signs people in, and sends every request through `connect::request`, which adds the account's token.

## Install

```sh
iii call compose::add worker=patreon worker=connect worker=watching
```

`watching` is needed only for the layer's functions; the worker's own functions work without it. The membership event keeps what its last look saw in iii's `state` worker.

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
2. Give connect the client on the Connections page in iii's console: **Set up the app**, the client ID and its secret, pasted; the console keeps the secret in the secret store with connect as its only reader (`connect::clients::set` is the page's alone).
3. A person opens the Connections page in iii's console and presses **Connect Patreon**. Patreon asks them to allow `identity`, `identity.memberships` and `campaigns`: who they are, their memberships, and the campaigns of those memberships.

Settings, in the entry `default-patreon` in the default Compose namespace (`patreon` when started directly), changed with `configuration::set` while the worker runs:

| Setting | Default | What it changes |
| --- | --- | --- |
| `tiers` | `true` | Whether Patreon is asked for each membership's tiers. Patreon has timed out on that question for accounts with hundreds of memberships; the worker then asks again without tiers. Off skips the first try |
| `tiers_seconds` | `8` | How long the question with tiers may take before the worker asks again without them. At most 15: the question without tiers needs the rest of `watching`'s `service_timeout_seconds` (20 unless set) |
| `former_are_subscriptions` | `false` | Whether `watching::subscriptions::list` counts memberships the person has ended. `patreon::memberships::list` always has them |
| `poll_minutes` | `60` | How often the memberships are looked at for `patreon::on-membership`, only while something observes it; `0` turns following off and leaves the record as it was. Each look is one request to Patreon, two when the request with tiers is given up; a failed look waits longer each time, up to 30 minutes |
| `raise_attempts` | `5` | How many tries an event may have in ways that may have landed (timed out, interrupted, or its answer lost), counted beside the cursor across every copy and restart, before the look passes it over and says `gave_up` with its id. A raise the engine refused gives its try back |
| `raises_per_look` | `25` | How many events one look raises; the rest stay due, unclaimed, and the next look comes a second later (`more_due`) |
| `max_due` | `1000` | How many events may wait to be raised (tried or refused, neither raised nor given up). Once that many wait, the look takes no new change and the cursor stays (`due_full`) until the engine takes them |
| `lapse_days` | `3` | How many days before a cancelled or declined membership ends `patreon::on-membership` says it is lapsing; `0` says nothing ahead |
| `account` | empty | The connected account whose memberships are followed; the default account when empty. Naming another one starts the event again from now (`account_changed`) |

## What a patron can do in Patreon, and how it is reached here

Every function takes `account`, the name of a connected Patreon account, and uses the default account without it. The `patreon::watching::…` operations are internal: callers reach them through `watching::…`, and every read among them answers with `account`, the account it read through (the one named, or the default's name). The worker also serves `patreon::watching::version`, the version of the layer's contract it speaks.

| In Patreon's own app | Through the API | Needs another route | Not possible |
| --- | --- | --- | --- |
| See every membership: creator, tier, status, what they pay, have paid, next charge | `patreon::memberships::list` |  |  |
| See the creators' campaigns: page, what they make, how they charge, podcast feed on/off | `patreon::campaigns::list` |  |  |
| See whom they support, beside every other watching service | `patreon::watching::subscriptions::list` |  |  |
| Hear when a membership starts, ends, changes or is about to lapse | `patreon::on-membership`, looked for every `poll_minutes` while something observes it |  |  |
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

**Writes in the person's name are one class.** Each refuses a call with a field it does not take, and names the field. Joining, changing tier, ending a membership, paying, buying, giving a membership, choosing a payment method, commenting, editing or deleting a comment, liking, messaging, posting in a chat, blocking and unblocking each spend the person's money, end what they paid for, or reach another person. Each is marked `onBehalf` (`spends` or `sends`), has `NeedsPersonApproval` among its failures and a `<id>::describe` saying what it would do and for which account ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), and is kept in approval-gate's `always_ask`. Patreon's API offers none of them, so each contract says why (`refuses`), and its handler, `person-approval`'s `refusing`, answers `NotOffered` and its route without asking approval-gate for anything: it spends no allow. A deployment that has them in `always_ask` still has approval-gate hold an agent's call and ask the person before the worker sees it; the allowed call then refuses the same way. `tests/approval.test.ts` calls each under approval-gate's hold, a standing rule, the rules' permissive mode, no guard at all and a person's exact allow, on approval-gate's stand-in: each refuses, the gate is asked nothing, and nothing reaches Patreon. Changing notification settings is a write the rules hold too, outside that class: it is marked `onBehalf: "nobody_else"`, since it reaches no one else, and so are the event's poll and its reset, which write only the worker's own record and raise the worker's own event.

**Why posts need another route.** Patreon's API serves a campaign's posts (`/api/oauth2/v2/campaigns/{id}/posts`) only to a token its owner authorized; a patron's token gets none. patreon.com's own pages read them, as the person, from `/api/posts?filter[campaign_id]=…`. A creator who turns on podcast feeds gives each member a private RSS address for audio and video posts; it carries a token of the person's own, and connect does not put a `secret://` value into a request's query, so this worker does not read it.

## Events

| Event | Reports |
| --- | --- |
| `patreon::on-membership` | One of the person's memberships started (new, rejoined, or on a new run of pledging), ended, changed status, tier or next amount, or is about to lapse (cancelled, or a payment declined, within `lapse_days` of its end) |

It carries what identifies the membership and its change: `change` (`started`, `ended`, `changed`, `lapsing`), `changed` (the facets that moved, `status`, `tier`, `amount`, never their values), `membership_id`, `at` (when the look that raised it ran), `event_id`, and, while Patreon lists the membership, its `patron_status` (one of the three Patreon documents, or null: one it does not document comes as null, and the look says `unknown_status`). It carries nothing the membership costs or has paid, no creator, no tier, no name and no email: an observer reads those with `patreon::memberships::list`. Posts are not raised as events: a creator's posts are read with `patreon::posts::list`, and what is new from everyone the person supports with `watching::releases::list`; both need the web sessions route and fail with `NotOffered`.

```ts
worker.registerFunction("myapp::on-patreon-lapse", async ({ input }) => {
  await remind(input.membership_id);
  return null;
});
worker.observe(
  {
    function_id: "patreon::on-membership",
    filters: { "input.change": { $eq: "lapsing" } },
    capture: ["input"],
  },
  "myapp::on-patreon-lapse"
);
```

Patreon pushes nothing to an engine kept off the internet, so the worker polls with [`changes()`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-adapters#changes): every `poll_minutes`, only while something observes the event, it reads the memberships of the account `account` names (the default account when empty), one request, two when the request with tiers is given up, and none while nobody observes. `patreon::on-membership::poll` is that look, internal; call it to look now. Its wide event says how many memberships it saw, skipped and found changed, never what they are with or cost. A failure (no connected account, a sign-in, a 429 or 5xx, an answer without the memberships list) fails the poll and backs off, doubling up to 30 minutes; the cursor stays. `poll_minutes` 0 stops the looks: the poll's clock ticks every five minutes and looks at nothing, so the record stays as it was, what was due behind a held cursor included.

What a subscriber may rely on: the nine rules in the [adapter's README](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-adapters#changes), which `changes()` gives. In short, and what Patreon adds:

- **At least once,** under the same `event_id`: drop one you already had. The cursor (what the last look saw of the memberships) moves only after every change it found was raised or given up; until then the look is held and asks again from the same cursor, which finds the same changes under the same ids, plus whatever changed since.
- **The `event_id`** is `patreon:<account>:membership:<membership id>:<change>:<epoch>.<counter>`. The counter belongs to the membership and only grows (one for starts, ends and changes, one for lapses): it is kept in the cursor and advanced in the cursor that records the change, never built from the states themselves, so a payment declined, fixed and declined again is three ids, and a held look, another copy or a restart reading the same cursor gives one change one id whatever else changed meanwhile. The epoch is chosen with the starting point, so a cursor cleared and started again never gives an id already used. The `change` in the id keeps apart two different changes from one cursor: a membership that changed while the cursor was held and then ended is found as `ended` from that cursor, under an id of its own.
- **Lapsing comes by the clock.** A lapse qualifies once its end is within `lapse_days`, so the look that first finds it may be a tick later than the day it qualified. Which lapse it is depends on the membership's status and end date, and its id on the cursor's counter, never on when the look ran: asked again from a held cursor, it is the same id. A lapse is raised once while it lasts; a new one (a payment declined again, a new end date) has the next id.
- **A starting point, then only what changed.** The first look records what is there and raises nothing, an open lapse included. A membership the starting point could not read is a starting point of its own once it can be read. A change that happens and is undone between two looks is never seen, so it is not raised.
- **An answer that could not be read is not "none".** A membership Patreon lists but the look cannot read (no campaign to name it by, or missing from the answer) is said as `unreadable` (`membership <id>`) and kept as it was seen, never ended. An answer without the memberships list fails the poll.
- **In order,** within a look: in the order Patreon lists the memberships, then those it no longer lists. A failed raise lets later ones go first.
- **Bounded.** A raise the engine refused (`function_not_found`, `FORBIDDEN`) stays due until it goes out. One that may have landed (it timed out, was interrupted, or its answer was lost) is tried on at most `raise_attempts` looks, then passed over with `gave_up` and its `event_id`. While `max_due` events wait, the look is held (`due_full`); a look raises at most `raises_per_look` (`more_due`), and the next comes a second later.

**The codes.** The poll's answer and wide event carry `changes()`'s codes (`starting_point`, `raise_refused`, `raise_failed`, `gave_up`, `due_full`, `more_due`, `not_recorded`, `restarted`, `record_unreadable`, `unreadable`, listed in its README) and, under `said`, this worker's own:

| Code | When |
| --- | --- |
| `unknown_status:<n>` | Events this look found whose membership has a status Patreon does not document: they carry null for it |
| `old_look_records: …` | The first look found the record of the look before (below) |

A poll that starts again from now says why under `restarted`: `account_changed` when `account`, or the default account in connect, is now another one. A cursor this version cannot read fails the look, naming the reset, and a record of `changes()` that cannot be read stops it (`record_unreadable`); either way nothing is taken for a starting point until a person clears it with `patreon::on-membership::poll::reset`; what was due is then not raised.

**Moving from the old look.** Before `changes()`, the worker's own look (its check function, now gone) kept one record per account in scope `patreon`, key `followed/<account>`. It is not read or moved, and names only what the account was called, not which one it was, so it is not deleted with it either: the first look after the upgrade is a starting point, so what that record still had due, and what changed between the old look's last run and the first new one, is not raised, and the new ids start at a new epoch. That look says `old_look_records: delete followed/<account> in patreon`; delete it with `state::delete` on that scope.

**Proven on a scratch engine.** `live/events.ts` runs the worker against a stand-in for connect and Patreon (`live/stand-in.ts`, which registers as `connect` and refuses to start where connect is served) and a subscriber that knows only the event (`live/subscriber.ts`): the first look raises nothing; a new membership, a tier change, a next amount and an end each arrive once, with the documented `event_id` and fields and nothing private; nothing arrives twice across a restart of the worker, of the subscriber and of the engine; and a raise that never gets an answer (`live/raise-sink.ts`, a loopback proxy that drops the engine's invocation of the event on the worker) is tried `raise_attempts` times, said `gave_up` once with its id, and never raised or said again. Run it from the repository's root against a scratch engine started with `pnpm engine` (`ENGINE_STOP` and `ENGINE_START`, shell commands, add the engine's restart): `ENGINE_STOP="pnpm engine stop" ENGINE_START="pnpm engine" node --env-file=.env workers/patreon/live/events.ts`.

**When it goes.** The records below name the account they were read from, and are deleted when the person removes that account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts); a rename or a new sign-in deletes nothing, though a look after a rename starts again from now (`account_changed`).

**What `state` holds.** `changes()`'s two records under scope `changes`, key `patreon::on-membership` (and `#due` beside it). The cursor holds the account's label, the epoch, per membership SHA-256 fingerprints of its status, tiers, next amount, run of pledging and open lapse, salted with the account and membership id, and its two counters (about 200 bytes a membership), and the ids of memberships no look could read yet. No name, amount or status is stored as such, but the fingerprints are not keyed: a reader of `state` who knows the ids could guess a small value, such as a status, by trying each. The due list holds each waiting change's `event_id` and its tries.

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

The functions that read are open to agents. Every write is left out, so it needs approval: `patreon::memberships::create`, `patreon::memberships::update`, `patreon::memberships::delete`, `patreon::payments::create`, `patreon::purchases::create`, `patreon::gifts::create`, `patreon::payment-methods::update`, `patreon::comments::create`, `patreon::comments::update`, `patreon::comments::delete`, `patreon::likes::set`, `patreon::messages::send`, `patreon::chats::send`, `patreon::blocks::create`, `patreon::blocks::delete` and `patreon::notification-settings::update`. `patreon::on-config-change` and the event are the worker's own. So are `patreon::on-membership::poll`, which raises the event others act on, and `patreon::on-membership::poll::reset`, which clears what the poll saw: both are denied to agents. The describe functions (`<id>::describe`) change nothing and are open.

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
| `src/events.ts` | The event |
| `src/follow.ts` | The poll behind the event, served by `changes()`: reading the memberships and answering what changed |
| `src/changes.ts` | What changed between two looks, as events with their `event_id`, and the cursor |
| `src/refusals.ts` | Why each function refuses, the route it names, and the handlers that refuse |
| `src/identity.ts` | The one request everything comes from, and reading Patreon's JSON:API answer |
| `src/functions.ts` | The worker's own handlers |
| `src/approval.ts` | The writes in the person's name, which refuse before asking for approval; and the line the person approving one would read |
| `src/describe.ts` | The describe contracts approval-gate calls for those lines |
| `src/watching.ts` | The operations behind the watching layer |
| `src/settings.ts` | The settings |
| `live/` | The event's proof on a scratch engine: a stand-in for connect and Patreon, a subscriber that knows only the event, restarts of each side and of the engine, and a sink that makes every raise time out |
| `tests/` | The handlers against a stand-in for connect, behind the watching layer (`watching/testing`), the event's poll as `changes()` drives it, what changed between two looks, and that every write in the person's name refuses before asking approval-gate anything, on a hold, a standing rule, a permissive mode, no guard or a person's allow |
