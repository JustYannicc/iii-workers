# twitch

A person's own Twitch account as functions on the engine, through an account connected with [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): which followed channels are live, their past broadcasts and clips, a channel's schedule, the top categories, channel search, paid subscriptions, chat, clipping, blocks, chat colour, emotes and the bio. What a viewer does in Twitch's own app that its API does not give this worker (following, reading chat, whispers, subscribing, predictions, channel points, Bits, drops, reporting, moderating, and the rest in [the table below](#what-a-person-can-do-in-twitch-and-how-it-is-reached-here)) has its function too, which refuses and names the route that does it. It is also one service behind [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching), which reads followed channels and new broadcasts from it beside every other watching service.

The worker holds no token. It tells connect how Twitch signs people in, and sends every request through `connect::request`, which adds the account's token.

## Install

```sh
iii call compose::add worker=twitch worker=connect worker=watching worker=rules
```

`rules` answers the guard in front of what sends something for the person (see [Permissions](#permissions)); without it those two refuse. Each also acts only on the person's approval of exactly that call, kept by approval-gate: put the functions [below](#permissions) in its `always_ask`.

## Quickstart

With an account connected (below):

```sh
iii call twitch::streams::followed
# { "streams": [ { "channel": { "id": "…", "login": "…", "name": "…" }, "title": "…", "category": "…", "viewers": 120, "url": "https://www.twitch.tv/…" } ] }

iii call watching::releases::list since=2026-12-01T00:00:00Z services='["twitch"]'
# { "items": [ { "kind": "stream", "live": true, … }, { "kind": "video", "duration_seconds": 3723, … } ], "problems": [] }
```

## Configuration

| Setting | Default | What it changes |
| --- | --- | --- |
| `check_paid_subscriptions` | `true` | Whether `watching::subscriptions::list` asks, one request per followed channel, whether the person pays for it |
| `release_most_channels` | `100` | How many followed channels a walk looks through at a time, most recently followed first, 300 at most; past them the answer's cursor goes on with the next, so the watching layer reports `cut_short` (so that two kinds of video, 600 requests, fit Twitch's 800 a minute); one request each for every kind in `release_video_types` (two when all three: all of them, and past broadcasts on their own), and watching waits only its `service_timeout_seconds` (20 unless set, 25 at most) for all of them: at the default `pace_ms`, 20 seconds is about 260 requests, so about 130 channels with all three kinds or 260 with one |
| `release_videos_per_channel` | `20` | How many of each channel's newest videos a walk looks at, per kind asked for; older ones are left out however recent |
| `release_video_types` | all three | Which videos are releases, at least one of: `archive` (past broadcasts), `highlight`, `upload` |
| `release_cache_seconds` | `300` | How long a walk is kept per account in iii's `state` and read again, by the next page of a releases call and the next call from the same `since` or a later one; `0` reads Twitch every time |
| `pace_ms` | `75` | The least time between two requests for one account across every call, in milliseconds; `0` for none. Twitch allows 800 a minute, one each 75 ms |
| `concurrent_requests` | `8` | How many requests one call has at Twitch at once |
| `events_account` | empty | Which connected account's followed channels the [events](#events) report, by its name in connect; empty for the default account |
| `events_poll_minutes` | `5` | How often the events' poll looks, while something observes them; a look reads a walk, kept for `release_cache_seconds` |
| `event_attempts` | `3` | Looks an event may stay due after its raise timed out, or was sent and not recorded, before it is passed over (`gave_up`); a raise the engine refused does not count |
| `events_due_limit` | `1000` | Events that may wait to be raised before a look is held (`due_full`) |
| `events_raises_per_look` | `25` | Events one look raises at most; the rest go a second later (`more_due`) |

Changed in iii while the worker runs: `iii call configuration::set id=default-twitch value='{"concurrent_requests":4}'`.

**What a walk costs.** Releases read a walk: one request per 100 followed channels looked through, one per 100 live channels (with every walk, so a broadcast still recording is never taken for a release), and one per channel for every kind in `release_video_types` (two per channel when all three are wanted: all of them, and past broadcasts on their own, since Twitch lists a past broadcast from when it started and the uploads of a long broadcast would push it off a shared page). A walk is kept per account in iii's `state` (scope `twitch.releases`) for `release_cache_seconds`, holding what came out since the `since` it was read for, so the pages of one releases call and a call soon after it from the same `since` or a later one ask Twitch once; and every request for an account waits its `pace_ms` turn, whichever call sends it. A subscriptions call costs one request per 100 channels listed, one per 100 live channels, and one per channel when paid subscriptions are checked. A walk looks through `release_most_channels` followed channels; when more follow, the answer's `next_cursor` goes on with the next of them, and the watching layer reports `cut_short` with the cursor to read on. During a walk a channel Twitch says is gone (404) or not to be shown (403) is left out and counted in the answer's `skipped` (and on the wide event as `twitch.skipped`), which the watching layer reports to the caller as a `skipped` problem. Twitch's limit (429) or an outage (5xx) on a channel's videos fails the walk as `unavailable`, any other refusal as `refused`, and an answer this worker cannot read as `unexpected`; nothing is kept, so a caller asking since its last call sees the problem and asks again with the same `since` instead of losing that channel's videos. At Twitch's limit every request for the account waits until the time Twitch's `Ratelimit-Reset` names, ten minutes at most, and the refusal's reason says when that is. During a paid check any refusal only leaves that channel's `paid` out (`twitch.paid_skipped`).

**What is new, and how to see it.** A followed channel going live, and its past broadcast once available, are raised as events (`twitch::on-live`, `twitch::on-past-broadcast`, [below](#events)), from a look at the followed channels every `events_poll_minutes`. The rest is read: `twitch::streams::followed` says who of the followed channels is live now, `twitch::videos::list` gives a channel's newest videos, and `watching::releases::list` with `since` gives what is live and what came out since a moment, each video dated by when it came out. Twitch's push of go-lives does not fit: EventSub over a WebSocket allows a total cost of 10 per socket, and each followed channel's `stream.online` costs 1, so it would cover ten channels. Subscriptions the person authorizes for themselves cost nothing (their whispers; a channel's chat read as them, which is not verified), so the route `twitch::chat::read` and `twitch::whispers::list` name is a WebSocket held open for the person, subscribing through `connect::request` with the socket's session id.

### Connecting an account

Twitch lets no app register itself, so whoever runs the engine registers one once; after that a person connects with one click.

1. At https://dev.twitch.tv/console/apps, register an application: category _Other_, client type _Public_, OAuth redirect URL `<public_url>/connect/callback` (`connect::clients::list` shows the exact address). Twitch takes HTTPS, or `http://localhost`.
2. On the Connections page in iii's console, **Set up the app** and give the app's client ID. A public app has no secret: connect signs in with PKCE. Twitch ends its refresh token after 30 days; connect renews long before that while iii runs, but after a month switched off the person signs in again. An app of type _Confidential_ given with its secret before keeps working.

3. The person opens the Connections page in iii's console and presses **Connect Twitch**.

The sign-in asks for eight scopes: `user:read:follows` (followed channels, and who of them is live), `user:read:subscriptions` (whether the person pays for a channel), `user:write:chat` (writing in a channel's chat), `clips:edit` (clipping a live channel), `user:manage:blocked_users` (blocks), `user:manage:chat_color` (the name colour in chat), `user:read:emotes` (the emotes the person can use) and `user:edit` (the bio). Connect sends the app's client id as Twitch's `Client-Id` header with every request, as Helix requires. A function that needs one the sign-in lacks asks the person to sign in again and sends nothing: Twitch would answer it with 401, which connect takes for a sign-in that ended. Twitch names the account by its login through `https://id.twitch.tv/oauth2/validate`, which is also how connect checks that the sign-in still works.

### Needs from connect

- **Checking the sign-in hourly.** Twitch requires an app to validate each token at start and every hour, and audits apps that do not. Connect checks every `check_every_hours` (24 unless set), one value for every service; an engine with Twitch accounts sets it to `1`.
- **Telling a refused request from a refused token.** Twitch answers some requests a token may not make with 401: a whisper from an account without a verified phone number, a scope the sign-in lacks. Connect takes every 401 for a sign-in that ended and asks the person to sign in again. So `twitch::whispers::send` refuses, and the worker checks scopes before it sends.
- **One wide event per call that stays small.** Connect's kit puts the account's labels on the wide event at every request; evlog appends arrays when it merges, so a walk of a few hundred requests repeats them a few hundred times.
- **A query parameter given more than once,** such as `id=1&id=2`, for looking up many channels or videos in one request. Connect's query is one value per name.

## Functions

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing. What the functions behind the watching layer take is that layer's to say.

| Function | Does |
| --- | --- |
| `twitch::streams::followed` | Followed channels live now, most viewers first |
| `twitch::videos::list` | One channel's videos, newest first |
| `twitch::channels::search` | Channels by name, or live ones by category |
| `twitch::subscriptions::check` | Whether the person pays for one channel, its tier, a gift or not; one channel a call, as Twitch's request takes |
| `twitch::schedule::get` | A channel's streaming schedule, soonest first, with what is called off and a break it announced; empty for a channel that keeps none |
| `twitch::categories::top` | The categories most watched now, most viewers first |
| `twitch::profile::set` | The bio on the person's profile, on the person's approval of exactly that call; empty clears it |
| `twitch::chat::send` | Write in a channel's chat as the person, or reply to a message, on the person's approval of exactly that call; says when Twitch dropped it and why |
| `twitch::clips::list` | A channel's clips, most viewed first |
| `twitch::clips::create` | Clip the last seconds of a live channel, on the person's approval of exactly that call; `edit_url` trims and titles it |
| `twitch::blocks::list`, `twitch::blocks::set` | Who the person blocks; block or unblock a user |
| `twitch::chat-color::get`, `twitch::chat-color::set` | The colour of the person's name in chat: a Twitch colour name, or a hex code for Turbo and Prime; setting it on the person's approval of exactly that call |
| `twitch::emotes::list` | The emotes the person can use, everywhere or in one channel, with a picture of each |
| `twitch::follows::set` | Follow or unfollow. `NotOffered`: Twitch took following out of its API in 2021; its route is the web session |
| `twitch::chat::read` | A channel's chat as it is written. `NotOffered`: chat comes only over a socket; its route is EventSub on a WebSocket held open for the person |
| `twitch::whispers::send` | Whisper someone. `NotOffered`: Helix can, but its 401 for a sender without a verified phone would sign the account out |
| `twitch::whispers::list` | Whispers received. `NotOffered`: only EventSub brings new ones, only the site the earlier ones |
| `twitch::subscriptions::buy` | Subscribe, or gift a sub; spends money. `NotOffered`: a purchase on twitch.tv, through the web session, with the person confirming the payment |
| `twitch::predictions::get`, `twitch::predictions::predict` | A channel's prediction, and channel points on an outcome. `NotOffered`: Helix shows predictions to broadcasters only; the web session |
| `twitch::channel-points::get`, `twitch::channel-points::redeem` | Channel points and rewards, and redeeming one. `NotOffered`: Helix has no viewer's points; the web session |
| `twitch::bits::cheer` | Cheer with Bits; spends them. `NotOffered`: Helix cannot spend a viewer's Bits; the web session |
| `twitch::polls::vote` | Vote in a channel's poll. `NotOffered`: Helix runs polls for broadcasters only; the web session |
| `twitch::bits::get`, `twitch::bits::buy` | Bits held, and buying Bits; buying spends money. `NotOffered`: the web session, through Twitch's checkout |
| `twitch::turbo::buy` | Buy Turbo; spends money. `NotOffered`: the web session, through Twitch's checkout |
| `twitch::subscriptions::prime` | Spend the month's Prime sub on a channel. `NotOffered`: the web session |
| `twitch::charity::donate` | Donate to a channel's charity; spends money. `NotOffered`: the web session, through Twitch's checkout |
| `twitch::drops::list`, `twitch::drops::claim` | Drops and claiming one. `NotOffered`: Helix gives drops to a game's organisation only; the web session |
| `twitch::prime-loot::list`, `twitch::prime-loot::claim` | Prime Gaming loot, and claiming it. `NotOffered`: it is Amazon's, on gaming.amazon.com |
| `twitch::reports::send` | Report a user, their stream or their chat. `NotOffered`: Twitch's API takes no reports; the web session |
| `twitch::notifications::set` | A followed channel's notification bell. `NotOffered`: the web session |
| `twitch::categories::follow` | Follow or unfollow a category. `NotOffered`: the web session |
| `twitch::hype-train::get` | A channel's hype train. `NotOffered`: Helix shows it to the broadcaster only; the web session |
| `twitch::videos::play` | Play a stream or a video. `NotOffered`: it plays in Twitch's player, at its `url` |
| `twitch::moderation::act` | Time out, ban or unban in a channel the person moderates. `NotOffered`: Helix with moderator scopes this worker does not ask for |
| `twitch::channel::update` | The person's own channel: title, category, and the broadcaster's other tools. `NotOffered`: Helix with broadcaster scopes, or Twitch's dashboard |
| `twitch::extensions::use` | Use a channel's extension. `NotOffered`: it runs in Twitch's player |
| `twitch::account-settings::change` | Display name, picture, banner, email, password, two-factor. `NotOffered`: twitch.tv/settings, by the person |

Behind the watching layer, internal and reached through `watching::`. Every read answers with `account`, the connected account it read through (the default's name when none was named), on the answer and on each item:

| Operation | Twitch |
| --- | --- |
| `subscriptions::list` | Followed channels, with `live` and, when checked, `paid` and `tier`. For a person following more than 2,000 channels, Twitch says who is live only among the first 2,000 followed, and a page of the list does not say where in it it is, so `live` is then left out of every channel that is not live |
| `releases::list` | Newest first within each `release_most_channels` followed channels, `limit` at a time with `next_cursor` to read on (past those channels, on to the next of them; a cursor goes on after the last item it gave, for the same account and `since`), each stretch of pages from one kept walk: followed channels live now (whenever they started; for a person following more than 2,000 channels, only those among the first 2,000 followed), and their videos that came out since `since`, each dated by when it came out: a past broadcast when it ended, so its VOD is a release once the stream is over (one live, or ended less than ten minutes before the walk was read, waits for a newer walk, in case it is still recording); highlights and uploads when published. Any video that came out up to ten minutes before `since` may still come, in case Twitch listed it late, and a past broadcast up to `release_cache_seconds` more, since a kept walk holds it back; so a caller asking since its last call may see one again |
| `lists::list` | No lists: Twitch keeps no watch-later list, watchlist or playlist for a viewer |
| `version` | Version 1 of the layer's contract, which the layer asks before each call |
| `list-items::list`, `list-items::add`, `list-items::remove` | `NotPossible`: there are no lists |
| `progress::get`, `progress::set` | `NotOffered`: Twitch's site resumes VODs, its API cannot read or set where |
| `history::list` | `NotOffered`: Twitch's site keeps the VODs watched, its API does not give them out |
| `watched::set` | `NotPossible`: Twitch has no watched mark |

The web session route is the person's own twitch.tv session, making the requests Twitch's site makes to its GraphQL endpoint (`gql.twitch.tv`).

**A clip's length and title.** `twitch::clips::create` sends `duration` and `title` with `POST /helix/clips`, as Twitch's API reference lists them, and the person approves that length and title. Whether Twitch makes every clip at that length and with that title is not established: no clip was made on a real account. A clip Twitch makes without them is 30 seconds long with Twitch's title, and its `edit_url` changes both within a day.

**Writes name the channel twice.** `twitch::chat::send` and `twitch::clips::create` take `channel_login` beside `channel_id`: the person reads the login when approving, and the worker asks Twitch whose the id is before sending, failing with `WrongChannel` when it is someone else's. The other marked functions take logins the same way for what the person reads.

## Events

| Event | Reports |
| --- | --- |
| `twitch::on-live` | A followed channel went live: once per broadcast, so a channel going live twice is two events. The item's `live` is true, its `kind` is `stream` and its `id` is the broadcast's |
| `twitch::on-past-broadcast` | A followed channel's past broadcast is available: its stream ended and Twitch keeps it as a video (`archive`). The item's `kind` is `video`, dated by when the stream ended |

Both carry `event_id`, `account` (the account's label in connect, the name it was connected under, never the person's Twitch login, user id or email) and `item`, in the watching layer's shape: its id, title, link, picture, the channel, when it started (a stream) or ended (a past broadcast), and a past broadcast's length. Every raise of one thing carries the same `event_id`, built from the account and Twitch's own id alone: `twitch:<account>:live:<stream id>` or `twitch:<account>:past-broadcast:<video id>`. Twitch gives each broadcast a new stream id, so going live again is a new event.

```ts
worker.registerFunction("myapp::on-stream", async ({ input }) => {
  await notify(`${input.item.channel?.name} is live: ${input.item.url}`);
  return null;
});
worker.observe({ function_id: "twitch::on-live" }, "myapp::on-stream");
```

Twitch pushes nothing to an engine kept off the internet (and its EventSub socket would cover ten channels, above), so the worker polls with [`changes()`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-adapters#changes): every `events_poll_minutes`, only while something observes either event, it looks at the followed channels of the account `events_account` names (the default account unless set), and at nothing while nobody observes. `twitch::on-live::poll` is that look, internal; call it to look now. A look reads the same walk releases read (above): who of the followed channels is live (every one Twitch lists, up to the first 2,000 followed), and the newest videos of `release_most_channels` of them. A walk kept in `state` younger than `release_cache_seconds` answers the look without asking Twitch; otherwise the walk costs what it costs a releases call (about 202 requests for 100 channels with all three kinds), every request in the account's `pace_ms` turn through the one request path. At Twitch's limit (429), or while it holds the account, the poll fails with the time Twitch's `Ratelimit-Reset` names (ten minutes from then at most), and the next look waits until then; any other failure (a sign-in, a 5xx, connect away) backs off, doubling up to 30 minutes. Its wide event says what the look found and whether it read Twitch, under `twitch.events`. A held look asked again within half a minute of its answer gets the same answer without reading anything.

What a subscriber may rely on: the event rules for a backend in [watching's README](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching#adding-a-service), and the nine rules in the [adapter's README](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-adapters#changes), which `changes()` gives. In short, and what Twitch adds:

- **At least once,** under the same `event_id`; drop one you already had. The cursor (what the last look saw: the broadcasts live then, by stream id, and the past broadcasts seen ended, by video id) moves only after every change it found was raised or given up; until then the look is held and asks again from the same cursor, which finds the same changes under the same ids, plus whatever happened since. A broadcast that went live and ended while the cursor was held is no longer live, so it comes only as its past broadcast.
- **A starting point, then only what changed.** The first look records who is live and which past broadcasts have ended, and raises nothing. After it, a broadcast live now that was not live at the last look raises on-live (a channel followed while it is live included), and a past broadcast that ended since raises on-past-broadcast. A broadcast that starts and ends between two looks raises only its past broadcast.
- **A past broadcast is raised once it is over.** Twitch keeps a past broadcast while it records; it counts once its stream is no longer live and it ended at least ten minutes before the walk was read, as releases count it. So it arrives about ten minutes after the stream ends, up to `release_cache_seconds` more while a kept walk answers, and one still recording waits (`still_recording`). The cursor keeps what it saw ended while it is in the window of the next look, so a past broadcast a channel Twitch refused this time does not show is not raised again when it shows.
- **What a look does not read.** Live streams beyond Twitch's first 2,000 followed are not listed (`live_not_listed`), past broadcasts only for `release_most_channels` followed channels, most recently followed first (`channels_not_read`), and none when `release_video_types` leaves out `archive` (`past_broadcasts_not_read`). Only each channel's newest `release_videos_per_channel` past broadcasts are looked at.
- **In order,** within a look: by when it went live or ended, oldest first. A failed raise lets later ones go first.
- **Bounded.** A raise the engine refused stays due until it goes out. One that may have landed (it timed out) is tried on at most `event_attempts` looks, then passed over with `gave_up` and its `event_id`. While `events_due_limit` events wait, the look is held (`due_full`); a look raises at most `events_raises_per_look` (`more_due`), and the next look comes a second later.

**The codes.** The poll's answer and wide event carry `changes()`'s codes (`starting_point`, `raise_refused`, `raise_failed`, `gave_up`, `due_full`, `more_due`, `not_recorded`, `restarted`, `record_unreadable`, listed in its README) and, under `said`, this worker's own:

| Code | When |
| --- | --- |
| `still_recording:<n>` | Past broadcasts whose stream is live or ended less than ten minutes before the walk: raised once they are over |
| `channels_skipped:<n>` | Channels Twitch refused (gone or hidden): their past broadcasts are not read this look |
| `channels_not_read:<n>` | Followed channels past `release_most_channels`, whose past broadcasts no look reads |
| `live_not_listed:<n>` | Followed channels past the first 2,000, of which Twitch lists no live stream |
| `past_broadcasts_not_read:<n>` | Channels walked whose past broadcasts were not asked for, `release_video_types` leaving out `archive` |

The cursor, what is due behind it and the kept walk name the account they were read from. They are deleted from `state` when the person removes that account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts); a rename or a new sign-in deletes nothing, though a look after a rename starts again from now (`account_changed`).

A poll that starts again from now says why under `restarted`: `account_changed` when `events_account`, or the default account in connect, is now another account, or the account signed in again as another Twitch user. A cursor this version cannot read fails the look, naming the reset, and a record of `changes()` that cannot be read stops it (`record_unreadable`); either way nothing is taken for a starting point until a person clears the records with `twitch::on-live::poll::reset`; what was due is then not raised. Agents may call neither the poll nor its reset.

## What a person can do in Twitch, and how it is reached here

As a viewer, on twitch.tv or its apps. Every row has its function: what needs another route fails with `NotOffered`, naming that route; what Twitch itself does not have fails with `NotPossible`.

| In Twitch's own apps | Through the API | Needs another route | Not possible |
| --- | --- | --- | --- |
| See the channels they follow | `watching::subscriptions::list` (`twitch::watching::subscriptions::list`) |  |  |
| See which followed channels are live now | `twitch::streams::followed`; `live` on each subscription |  |  |
| See which followed channels went live | `twitch::on-live`, raised once per broadcast; `twitch::streams::followed`, read when asked |  |  |
| See what followed channels put out | `twitch::on-past-broadcast` for a past broadcast once its stream is over; `watching::releases::list` with `since`, read when asked |  |  |
| See what is new from followed channels | `watching::releases::list` (`twitch::watching::releases::list`), paged by cursor |  |  |
| Browse a channel's past broadcasts, highlights, uploads | `twitch::videos::list` |  |  |
| Search channels, or live channels by category | `twitch::channels::search` |  |  |
| See whether they pay for a channel, its tier, a gift | `twitch::subscriptions::check`, one channel a call; `paid`/`tier` on subscriptions |  |  |
| See a channel's schedule | `twitch::schedule::get` (`GET /helix/schedule`) |  |  |
| Browse the top categories | `twitch::categories::top` (`GET /helix/games/top`) |  |  |
| Write in a channel's chat | `twitch::chat::send`, on the person's approval of exactly that call |  |  |
| Browse a channel's clips | `twitch::clips::list` |  |  |
| Clip a live stream | `twitch::clips::create`, on the person's approval of exactly that call |  |  |
| Block or unblock someone, see who is blocked | `twitch::blocks::set`, `twitch::blocks::list` |  |  |
| Choose the colour of their name in chat | `twitch::chat-color::get`, `twitch::chat-color::set`, setting it on the person's approval of exactly that call |  |  |
| See the emotes they can use | `twitch::emotes::list` |  |  |
| Write their bio | `twitch::profile::set` (`PUT /helix/users`), on the person's approval of exactly that call |  |  |
| Follow or unfollow a channel |  | `twitch::follows::set`: web session (Helix dropped following in 2021) |  |
| Turn a channel's notification bell on or off |  | `twitch::notifications::set`: web session |  |
| Follow a category |  | `twitch::categories::follow`: web session |  |
| Watch a stream or a VOD |  | `twitch::videos::play`: Twitch's player, at the `url` every stream and video here carries |  |
| Read a channel's chat |  | `twitch::chat::read`: EventSub on a WebSocket held open for the person |  |
| Whisper someone |  | `twitch::whispers::send`: Helix with `user:manage:whispers`, which needs connect to tell a refused request from a refused token |  |
| Read whispers |  | `twitch::whispers::list`: EventSub on that socket; earlier ones the web session |  |
| Report a user, their stream or their chat |  | `twitch::reports::send` (sends): web session |  |
| Subscribe, or gift a sub (spends money) |  | `twitch::subscriptions::buy`: web session checkout, the person confirming payment |  |
| Subscribe with Prime (spends the month's Prime sub) |  | `twitch::subscriptions::prime`: web session |  |
| See their Bits |  | `twitch::bits::get`: web session |  |
| Buy Bits (spends money) |  | `twitch::bits::buy`: web session checkout |  |
| Cheer with Bits (spends Bits) |  | `twitch::bits::cheer`: web session |  |
| Buy Turbo (spends money) |  | `twitch::turbo::buy`: web session checkout |  |
| Donate to a channel's charity (spends money) |  | `twitch::charity::donate`: web session checkout |  |
| See a channel's hype train |  | `twitch::hype-train::get`: web session (Helix shows it to the broadcaster only) |  |
| See their drops, claim one |  | `twitch::drops::list`, `twitch::drops::claim`: web session |  |
| See and claim Prime Gaming loot |  | `twitch::prime-loot::list`, `twitch::prime-loot::claim`: Amazon's Prime Gaming site, signed in with Amazon |  |
| See a channel's prediction |  | `twitch::predictions::get`: web session |  |
| Predict with channel points |  | `twitch::predictions::predict`: web session |  |
| See their channel points and the rewards |  | `twitch::channel-points::get`: web session |  |
| Redeem a reward |  | `twitch::channel-points::redeem`: web session |  |
| Vote in a channel's poll |  | `twitch::polls::vote` (sends): web session |  |
| Use a channel's extension |  | `twitch::extensions::use`: Twitch's player, where it runs |  |
| Moderate a channel they mod: time out, ban, unban |  | `twitch::moderation::act` (sends): Helix with `moderator:manage:banned_users`, which this worker does not ask for, or the chat on twitch.tv |  |
| Run their own channel: title, category, going live, raids, polls and predictions as broadcaster |  | `twitch::channel::update`: Helix with the `channel:manage` scopes, which this worker does not ask for, or Twitch's dashboard; a stream is sent from a broadcasting program |  |
| Change their display name, picture, banner, email, password or two-factor |  | `twitch::account-settings::change`: twitch.tv/settings, by the person |  |
| Resume a VOD where they stopped |  | `twitch::watching::progress::get`: web session |  |
| Move where a VOD resumes |  | `twitch::watching::progress::set`: web session |  |
| See the VODs they watched |  | `twitch::watching::history::list`: web session |  |
| Keep a watch-later list, watchlist or playlist |  |  | `twitch::watching::lists::list` answers none; `list-items::list`, `add`, `remove` are `NotPossible` |
| Mark a video watched |  |  | `twitch::watching::watched::set` is `NotPossible`: a VOD only has a resume position |

Through the API: 17. Needs another route: 30. Not possible: 2.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Twitch account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Twitch ended the sign-in, refused the token, or the sign-in lacks a scope the function needs | A person signs in again at its `sign_in_url` |
| `NeedsPersonApproval` | `twitch::chat::send`, `twitch::clips::create`, `twitch::chat-color::set` or `twitch::profile::set` without the person's approval of exactly that call; `reason` says which case | Ask in a way the person can approve (an agent's call, held by approval-gate); nothing was sent |
| `WrongChannel` | `twitch::chat::send` or `twitch::clips::create` named a `channel_login` that is not the channel of `channel_id` | Look the channel up again (`twitch::channels::search`); nothing was sent |
| `ServiceUnavailable` | Twitch or connect could not be reached | Try again later |
| `ServiceRefused` | Twitch answered with an error, such as 429 when its limit is reached | Read its `reason`; at the limit it says when Twitch's limit resets, and the account's next request waits until then |
| `UnexpectedAnswer` | Twitch answered with something this worker cannot read | For `twitch::chat::send` or `twitch::clips::create` it may have been sent or made: look (the chat, `twitch::clips::list`) before sending it again |
| `AnswerTooLarge` | Twitch's answer was larger than connect hands on | Ask for fewer at once |
| `NotOffered` | What the person can do in Twitch's own app but not through this route | Its `route` names the way that does it |
| `NotPossible` | What Twitch itself does not have (behind watching only) | Nothing; say so |

Behind the watching layer the connect failures arrive as `ServiceFailed`, through the layer's own mapping: `account_not_found` and `sign_in_required` (both with `sign_in_url`), `unavailable` (Twitch's 429 and 5xx too), `not_found` (404), `refused` (any other refusal) or `unexpected`, and `bad_cursor` for a releases cursor this worker did not give, or one for another account or `since`. A releases call that meets Twitch's limit or an outage on a channel says `unavailable`, and one with an answer this worker cannot read says `unexpected`, so the caller tries again.

## Permissions

Everything that reads may be called by agents without approval. Every write says so to the rules (a write, for the account) and declares in whose name it acts (`onBehalf`). Those that change only the person's own things are `nobody_else`: blocking (Twitch tells the blocked user nothing), the notification bell, following a category, claiming a drop or Prime Gaming loot; behind watching, a list's items, a VOD's position and the watched mark take their mark from the layer's contract. The rest send or spend, below.

What sends something to someone else in the person's name and runs here (`twitch::chat::send`, `twitch::clips::create`, `twitch::chat-color::set`, `twitch::profile::set`) is served behind iii-effect's `guard()`: it asks the rules before it runs and runs only on their `continue`. A `hold` is refused, before anything reaches Twitch, since nothing here can wait for a person. These four stop while the `rules` worker is away; everything else is served without the guard. The guard reads `runWhenRulesAway` from the rules worker's settings entry, `default-rules` under Compose and `rules` otherwise, so listing them there lets them run while the rules are away.

The rules answering `continue` is not a person's approval: a standing allow rule or a permissive mode answers it without anyone looking. So each function below that sends or spends is marked (`onBehalf`) and runs only on the person's approval of exactly that call, with these arguments, once ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)); otherwise it fails with `NeedsPersonApproval` and sends nothing. One whose route does not run here says why in its contract (`refuses`) and is served by person-approval's `refusing`: it answers `NotOffered`, naming its route, and does nothing else, so nothing is asked of the person and no allow is spent. Put each in the deployment's approval-gate `always_ask`, so an agent's call waits for the person in every mode:

| Function | `onBehalf` | Here | What the person approves |
| --- | --- | --- | --- |
| `twitch::chat::send` | `sends` | Runs | The text (256 characters at most, all the approval card shows), the channel, the account |
| `twitch::clips::create` | `sends` | Runs | The channel, how long, the title (256 characters at most) |
| `twitch::chat-color::set` | `sends` | Runs | The colour, which everyone in a chat the person writes in sees |
| `twitch::profile::set` | `sends` | Runs | The bio (256 characters at most), which anyone visiting the channel reads |
| `twitch::whispers::send` | `sends` | Refuses (`NotOffered`) | The text and who gets it |
| `twitch::follows::set` | `sends` | Refuses (`NotOffered`) | The channel, and follow or unfollow: its owner sees a new follower |
| `twitch::reports::send` | `sends` | Refuses (`NotOffered`) | Who, what of theirs, and why: Twitch's staff act on it |
| `twitch::moderation::act` | `sends` | Refuses (`NotOffered`) | Timeout, ban or unban, whom, in which channel, how long, why |
| `twitch::polls::vote` | `sends` | Refuses (`NotOffered`) | The choice, the poll, the channel: everyone there sees the count move |
| `twitch::channel::update` | `sends` | Refuses (`NotOffered`) | The title and category every viewer and follower sees |
| `twitch::account-settings::change` | `sends` | Refuses (`NotOffered`) | Which setting: the display name, picture and banner others see, or the account's security |
| `twitch::predictions::predict` | `spends` | Refuses (`NotOffered`) | How many channel points, on which outcome, in which channel: points the person earned by watching |
| `twitch::channel-points::redeem` | `spends` | Refuses (`NotOffered`) | How many channel points, on which reward, in which channel, the text: points the person earned by watching |
| `twitch::bits::cheer` | `spends` | Refuses (`NotOffered`) | How many Bits, the channel, the text |
| `twitch::subscriptions::buy` | `spends` | Refuses (`NotOffered`) | The channel, the tier, who it is a gift for; Twitch's checkout shows the price, which this worker does not know |
| `twitch::subscriptions::prime` | `spends` | Refuses (`NotOffered`) | The channel: Prime gives one sub a month |
| `twitch::bits::buy` | `spends` | Refuses (`NotOffered`) | How many Bits; Twitch's checkout shows the price, which this worker does not know |
| `twitch::turbo::buy` | `spends` | Refuses (`NotOffered`) | Turbo, renewed monthly; Twitch's checkout shows the price, which this worker does not know |
| `twitch::charity::donate` | `spends` | Refuses (`NotOffered`) | How much, in which currency, to which channel's charity |
| `twitch::extensions::use` | `spends` | Refuses (`NotOffered`) | Which extension, in which channel; it can take Bits, how many this worker does not know |

Each has a `<function>::describe` that says in one line what the person approves; it changes nothing. Stock approval-gate keeps no receipts, so on such an engine chat, clips, the chat colour and the bio refuse every call (`reason: "gate_without_receipts"`).

## Files

| File | For |
| --- | --- |
| `src/service.ts` | How Twitch signs people in, where Helix is, and whose a sign-in is |
| `src/contracts.ts` | The functions' contracts, and the watching contracts this worker serves |
| `src/shapes.ts` | Helix's answers, the shapes returned, and how one becomes the other |
| `src/helix.ts` | One request to Helix through connect, in the account's turn, with Twitch's refusals and its limit |
| `src/twitch.ts` | The requests the functions share |
| `src/pace.ts` | The pace across calls: each request for an account `pace_ms` after its last |
| `src/releases.ts` | The walk behind releases and the events, kept per account in iii's `state` |
| `src/contracts-events.ts`, `src/events.ts`, `src/events-found.ts` | The two events, the poll behind them on `changes()`, and what a look found from the walk and the cursor |
| `src/functions.ts` | What only Twitch has: who is live, videos, search, a paid subscription, a schedule, the top categories |
| `src/contracts-social.ts`, `src/social.ts` | Chat and clips, each on the person's approval of exactly one call |
| `src/contracts-account.ts`, `src/account.ts` | Blocks, chat colour, emotes, the bio |
| `src/contracts-refusals.ts`, `src/contracts-purchases.ts`, `src/contracts-site.ts`, `src/refusals.ts`, `src/approval-lines.ts`, `src/routes.ts` | What needs another route, refusing with it: following, chat and whispers, predictions and points; what the person buys and claims; what else twitch.tv does |
| `src/watching.ts` | Twitch behind the watching layer |
| `src/settings.ts` | The settings |
| `live/` | The events' proof on a scratch engine: a stand-in for connect and Twitch, a subscriber that knows only the two events, restarts of each side and of the engine, and a raise that never answers given up once. `III_URL=… node workers/twitch/live/events.ts`; with `ENGINE_STOP` and `ENGINE_START` set to shell commands it also restarts the engine |
| `tests/` | Everything against a stand-in for connect and Twitch, and behind watching's own router (`watching/testing`) |
