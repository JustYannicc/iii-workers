# youtube

A person's own YouTube as functions on the engine: their subscriptions, playlists and Liked videos, what came out since a moment from the channels they follow, events for new uploads and channels going live, search, rating, and changing their playlists and subscriptions, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). It reads and changes through [YouTube's Data API v3](https://developers.google.com/youtube/v3/docs) and holds no token.

**Where it sits in iii.** iii ships nothing for YouTube or for watching. This worker is one service behind [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching), the layer over every watching service: it serves the ten `youtube::watching::…` functions the layer finds by id, so `watching::lists::list`, `watching::list-items::*`, `watching::subscriptions::list` and `watching::releases::list` answer from YouTube beside Plex and the rest. Its own functions are what the layer has no place for. Captions, transcripts and the video file are [`media`](https://github.com/JustYannicc/iii-workers/tree/main/workers/media)'s, from the video's link.

**Two services of the Google suite.** `youtube` reads (`youtube.readonly`); `youtube-manage`, shown as YouTube (changes), changes (`youtube`). Both are ticked when a Google account is connected; untick YouTube (changes) for an account that should only be read. A change needs both: it reads first (the account's channel, what is on a playlist) through `youtube`.

## Install

```sh
iii call compose::add worker=youtube worker=connect worker=watching
```

It needs iii's `state` worker (the day's budget, the cursor of the look behind the events, and walks for what is new) and `cron` (the look).

## Quickstart

With a Google account connected and YouTube turned on for it (see Configuration):

```sh
iii call watching::lists::list services='["youtube"]'
# { "lists": [ { "id": "LL", "kind": "liked", "name": "Liked videos", "editable": true, … },
#   { "id": "WL", "kind": "watch_later", "editable": false, … }, { "id": "PL…", "kind": "playlist", "count": 12, … } ], "problems": [] }

iii call watching::releases::list services='["youtube"]' since=2026-12-10T00:00:00Z
# { "items": [ { "id": "…", "kind": "video", "title": "…", "channel": { "name": "…" }, "duration_seconds": 612, … } ], "problems": [] }

iii call youtube::videos::search query="tiny desk"
# { "items": [ { "id": "…", "title": "…", "url": "https://www.youtube.com/watch?v=…", … } ] }
```

## Configuration

Changed while the worker runs with `configuration::set` on the entry `youtube`.

| Setting | Default | For |
| --- | --- | --- |
| `daily_units` | 10000 | The most quota units this engine spends on YouTube a day. Past it, a call fails with `QuotaBudgetSpent` (the layer's `quota_budget_spent`) before anything is sent |
| `daily_searches` | 100 | The most searches a day, counted apart from units, as YouTube does |
| `look_share_percent` | 50 | The share of `daily_units` the look behind the events may spend in a day; the rest stays for the calls a person or an agent makes. Past it, a look is refused until midnight Pacific time |
| `check_every_minutes` | 60 | How often the subscribed channels are looked at for `youtube::on-upload` and `youtube::on-live`, in minutes: 0 never, else a multiple of 5, as the schedule fires every five minutes |
| `watch_accounts` | `[]` | The accounts looked at for the events, by name; the default account when empty |
| `releases_most_channels` | 100 | How many subscribed channels one page of `watching::releases::list`, and one look for the events, reads, most active first. A call has to finish inside `watching`'s `service_timeout_seconds` (20), so raise that with it. Each channel's newest 50 uploads are read (10 for a look): a channel that put out more since the moment asked has the older ones left out. A channel YouTube cannot read is left out too (counted as `youtube.skipped`); a spent quota, a rate limit, a sign-in, or no channel answering fails the call |
| `releases_cache_minutes` | 30 | How long a walk for what is new is kept in state, so its later pages read no channel again; 0 keeps none |
| `search_results` | 10 | How many videos `youtube::videos::search` returns unless the call says |
| `concurrency` | 8 | How many requests one call sends to YouTube at once |

### The quota

Google grants an OAuth project 10,000 units a day by default, shared by every account and call, and `search.list` 100 calls a day in a bucket of its own, at 1 each; both reset at midnight Pacific time ([Google's quota table](https://developers.google.com/youtube/v3/determine_quota_cost): "The `search.list` and `videos.insert` methods have their own quota buckets", "a default daily limit of 100 per day"). The settings allow up to 10,000,000 units and 100,000 searches, for a project Google has granted more after its compliance audit: set them to what the project has.

This engine counts every request against `daily_units` and `daily_searches` in iii's state (scope `youtube.quota`) before it is sent, by compare-and-set, so every copy of the worker and every account share one budget. The look behind the events counts against `look_share_percent` of the units as well, so the rest of the day stays for the calls people and agents make. YouTube refusing for its quota is told apart by Google's reason code (`quotaExceeded`, `rateLimitExceeded`, `userRequestsExceedRateLimit`), not its words, and fails with `QuotaExceeded` (`quota_exceeded`). Each call puts what it spent on its wide event as `youtube.units`.

| Call | Units |
| --- | --- |
| `watching::lists::list` | 1 + 1 per 50 playlists |
| `watching::list-items::list` | 2 (a playlist: its page and the videos' lengths), 2 (Liked videos) |
| `youtube::videos::rate` | 50 |
| `watching::list-items::add` | 2 + 50 (a playlist: a video already on it is left alone, for 2), 50 (Liked videos) |
| `watching::list-items::remove` | 2 + 50 per entry of the video (a playlist), 51 (Liked videos: only a like is taken back) |
| `youtube::playlists::create`, `::delete`, `youtube::subscriptions::create`, `youtube::videos::report` | 51 |
| `youtube::playlists::update`, `youtube::subscriptions::delete`, `youtube::playlist-items::move` | 52 |
| `watching::subscriptions::list` | 1 + 1 per 50 |
| `watching::releases::list` | a walk: about 1 + 2 per 50 channels + 1 per channel, 106 at the default; its later pages from state: 0. Then 1 per 50 videos given |
| A look for the events, per watched account | about 1 + 2 per 50 channels + 1 per channel + 1 per 50 videos new or waiting to go live: 105 or so for 100 channels |
| `youtube::videos::search` | one of the `daily_searches`, + 1 unit for the videos' details |
| `youtube::videos::get` | 2 |
| `youtube::videos::report-reasons` | 1 |

**What the look costs in a day.** One look of 100 channels is about 105 units, so every 60 minutes it is about 2,500 units a day per watched account: with `look_share_percent` at 50, two watched accounts take the looks' whole share of the default 10,000, and a third is refused for part of the day. At the most the settings allow (400 channels every 5 minutes) one account would want about 118,000 units a day; the share stops it at its part of `daily_units`.

### Connect an account

Whoever runs the engine sets up one Google OAuth app ([Connecting the Google suite](https://github.com/JustYannicc/iii-workers/blob/main/docs/connecting-google.md)), turns on the **YouTube Data API v3** in its Google Cloud project, and adds the scopes `https://www.googleapis.com/auth/youtube.readonly` and `https://www.googleapis.com/auth/youtube` to its consent screen. Both are sensitive scopes: an External app needs Google's verification before people outside its test users connect without a warning. A person then opens `<public_url>/connect`, ticks YouTube (and YouTube (changes) to change things) under **Google**, presses **Connect Google** and agrees at Google.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it.

| Function | Does |
| --- | --- |
| `youtube::videos::search` | Videos matching a query; one of the day's searches |
| `youtube::videos::get` | Up to 50 videos by id, with the person's rating of each |
| `youtube::videos::rate` | Like, dislike, or take the rating back |
| `youtube::playlists::create`, `::update`, `::delete` | Make, rename or delete a playlist |
| `youtube::playlist-items::move` | Move a video to a position in a playlist |
| `youtube::subscriptions::create`, `::delete` | Subscribe to or leave a channel |
| `youtube::videos::report-reasons`, `youtube::videos::report` | The reasons to report a video for; report one |
| `youtube::history::remove`, `youtube::history::pause`, `youtube::history::clear`, `youtube::memberships::list`, `youtube::memberships::join`, `youtube::subscriptions::bell`, `youtube::feed::home`, `youtube::videos::not-interested`, `youtube::channels::dont-recommend`, `youtube::notifications::list`, `youtube::playlists::save`, `youtube::comments::list`, `youtube::comments::create`, `youtube::live::super-chat`, `youtube::videos::upload`, `youtube::videos::update`, `youtube::videos::delete` | Refuse with `NotOffered`, naming the route that reaches what they do (the table below) |
| `youtube::on-upload`, `youtube::on-live` | Events, raised by the worker; observe them, never call them |

Behind `watching`, internal: `youtube::watching::lists::list`, `list-items::list`, `list-items::add`, `list-items::remove`, `subscriptions::list`, `releases::list`, `progress::get`, `progress::set`, `watched::set`, `history::list`, and `youtube::watching::version`, the version of the layer's contract they speak. Every read names the account it read through, the default's name included, and pages by `cursor` and `limit`; a cursor this worker did not give is refused (`bad_cursor`), never started over. Liked videos is list `LL`: adding to it likes, removing takes back a like (never a dislike). Adding a video already on a playlist leaves it there once, as YouTube's own Save to playlist does. A playlist's items are 50 a page at most.

## Events

`youtube::on-upload` (a subscribed channel put out a new video) and `youtube::on-live` (a subscribed channel went live) carry `event_id`, `account` and `item`, the video in the watching layer's shape. They come from a look every `check_every_minutes`, run by the worker's schedule (every five minutes; it looks when the setting's time has passed, and calling the schedule's function with `{}` looks now).

**What a subscriber may rely on.**

- **At least once.** Each upload and each channel going live is raised at least once, and may be raised more than once.
- **One `event_id` per thing.** Every raise of one thing carries the same `event_id`: `youtube:<account>:upload:<video id>` or `youtube:<account>:live:<video id>`. A subscriber drops an event whose `event_id` it already had.
- **Raised, then recorded.** A look raises what it found, then records it as the poll's cursor in iii's state (scope `youtube.watch`) by compare-and-set. A look that stops between the two (a crash, a copy whose record lost to another's) leaves the cursor as it was, and a later look raises the same things again under the same ids. Nothing is lost.
- **The first look raises nothing.** It records what each channel has, so turning the worker on raises nothing for videos put out before.
- **Within `check_every_minutes`.** A stream that starts and ends between two looks is seen as an upload, not as live. Only each channel's newest 10 uploads are looked at.

## What the worker keeps in iii's state

| Scope | Key | What |
| --- | --- | --- |
| `youtube.quota` | `today` | The day (Pacific time) and the units, searches and look units spent on it. Overwritten each day |
| `youtube.watch` | `cursor/<account>` | What the last look saw: up to 5,000 video ids seen, those waiting to go live and those live, and when it looked |
| `youtube.watch` | `looked` | When a copy last looked, which copies claim by compare-and-set |
| `youtube.releases` | `<account>` | The last walk for what is new: the videos' ids, titles, channels, links and pictures since the moment asked. Deleted when its last page is given, or when it is found past `releases_cache_minutes` |

Any worker on the engine may read iii's state, so these show which channels a person follows and what they put out; no token, key or message is kept.

## What a person can do in YouTube, and how it is reached here

| In YouTube's own app | Through the API (18) | Needs another route (22) | Not possible (2) |
| --- | --- | --- | --- |
| See subscriptions | `watching::subscriptions::list` |  |  |
| Subscribe, unsubscribe | `youtube::subscriptions::create`, `::delete` |  |  |
| What is new from subscriptions | `watching::releases::list` |  |  |
| Hear of a new upload | `youtube::on-upload` |  |  |
| Hear of a channel going live | `youtube::on-live` |  |  |
| See your playlists, Liked videos and Watch later as lists | `watching::lists::list` |  |  |
| A playlist's videos | `watching::list-items::list` |  |  |
| Add to a playlist | `watching::list-items::add` |  |  |
| Remove from a playlist | `watching::list-items::remove` |  |  |
| Reorder a playlist | `youtube::playlist-items::move` |  |  |
| Make a playlist | `youtube::playlists::create` |  |  |
| Rename, describe, change privacy | `youtube::playlists::update` |  |  |
| Delete a playlist | `youtube::playlists::delete` |  |  |
| Liked videos | `watching::list-items::list` on `LL` |  |  |
| Like, dislike, take back | `youtube::videos::rate` (and add or remove on `LL`) |  |  |
| A video's details and your rating | `youtube::videos::get` |  |  |
| Search | `youtube::videos::search` |  |  |
| Report a video | `youtube::videos::report` (reasons: `youtube::videos::report-reasons`) |  |  |
| Watch later's videos |  | `watching::list-items::list` on `WL` |  |
| Add to or remove from Watch later |  | `watching::list-items::add`, `::remove` on `WL` |  |
| The watch history |  | `watching::history::import` (provider `history::list`) |  |
| Remove from the history |  | `youtube::history::remove` (and `watching::list-items::remove` on `HL`) |  |
| Pause or resume the history |  | `youtube::history::pause` |  |
| Clear the history |  | `youtube::history::clear` |  |
| Where a video was left |  | `watching::progress::get` |  |
| Set where a video was left |  | `watching::progress::set` |  |
| Your channel memberships |  | `youtube::memberships::list` |  |
| Join a membership (paid; held) |  | `youtube::memberships::join` |  |
| The bell on a subscription |  | `youtube::subscriptions::bell` |  |
| The home feed |  | `youtube::feed::home` |  |
| "Not interested" |  | `youtube::videos::not-interested` |  |
| "Don't recommend channel" |  | `youtube::channels::dont-recommend` |  |
| Notifications |  | `youtube::notifications::list` |  |
| Save someone else's playlist to your library |  | `youtube::playlists::save` |  |
| Read a video's comments |  | `youtube::comments::list` |  |
| Post a comment (to everyone; held) |  | `youtube::comments::create` |  |
| Super Chat (paid; held) |  | `youtube::live::super-chat` |  |
| Upload a video of your own |  | `youtube::videos::upload` |  |
| Edit a video of your own |  | `youtube::videos::update` |  |
| Delete a video of your own |  | `youtube::videos::delete` |  |
| Mark a video watched |  |  | `watching::watched::set` |
| Put a video on the history without playing it |  |  | `watching::list-items::add` on `HL` |

The middle column refuses with `NotOffered`, naming its route:

- **YouTube's own pages in a signed-in web session** (`youtubei/v1/browse`). Watch later, the history and resume positions left the Data API in 2016 and 2020; memberships (shown to a channel's owner only), the bell, the home feed, "not interested", "don't recommend channel", notifications, saving others' playlists and Super Chat were never in it.
- **The `youtube.force-ssl` scope**, for comments. Under a person's sign-in, YouTube's API reads comments only with this scope ([commentThreads.list](https://developers.google.com/youtube/v3/docs/commentThreads/list)), which also allows posting, editing and deleting comments and captions. This worker chooses not to ask for it, so reading comments refuses with the rest.
- **The Data API's publishing calls**, for the person's own videos (`videos.insert`, with its own bucket of 100 a day and the file from storage; `videos.update`; `videos.delete`). The API can; this worker reads and keeps what a person watches and does not publish or change their own videos.

The last column refuses with `NotPossible`: YouTube itself has no switch to mark a video watched (playing it does, and removing it from the history undoes it), and puts a video on the history only when it is played.

**Held.** Posting a comment speaks to everyone; joining a membership and a Super Chat spend money. They are served under the guard, so a call the rules hold or deny never runs, and a standing "always allow" rule or a permissive mode only lets it reach its refusal. No route of this worker reaches any of them, so each refuses with `NotOffered` first, before any approval is asked for or used, and nothing is sent. When a route reaches one, it runs only on the person's recorded approval of exactly that call (`src/approval.ts` builds what they approve from the call's arguments).

## Failures

Every change but rating (`youtube::videos::rate`, and adding to or removing from Liked videos), and every read of the person's own lists, subscriptions and Liked videos, first checks that the Google account has a YouTube channel (1 unit): without one, YouTube may answer with a 401, which connect would read as a broken sign-in for the whole Google account. Without a channel such a call fails with `NoChannel` (the layer's `no_channel`) before any change is sent.

The layer's functions fail with its `ServiceFailed`, under the layer's codes and this worker's own: `no_channel`, `quota_exceeded`, `quota_budget_spent`, `bad_cursor`, and `sign_in_required` with `sign_in_url` where the person must sign in again (a token without YouTube (changes) included). This worker's own functions fail with connect's `AccountNotFound`, `SignInRequired`, `ServiceUnavailable`, `ServiceRefused` and `UnexpectedAnswer`, and with `QuotaExceeded`, `QuotaBudgetSpent` and `NoChannel`.

## Needs from Connect

1. **The service's reason code on `ServiceRefused`.** The kit's `ServiceRefused` keeps a refusal's words, not the service's own code (Google's `error.errors[].reason`), so this worker sends through `connect::request` itself to tell `quotaExceeded` and `rateLimitExceeded` apart from other refusals. With the code on `ServiceRefused`, it would use the kit's `send`.
2. **A 401 that is not about the sign-in.** Connect reads any 401 as a token gone bad: it renews, gets 401 again, and marks the whole Google account as needing sign-in. YouTube's `youtubeSignupRequired` 401 means the account has no channel, which signing in again cannot fix, so this worker checks for a channel before such requests. Connect telling a refused token apart from a 401 with another reason would make that check unnecessary.
3. **Scopes that grew.** Connect does not re-check an account when a service asks for more scopes; this worker maps Google's 403 "insufficient authentication scopes" to `sign_in_required` and asks connect for the link itself.

## Permissions

Searching and reading are open to agents; every change needs approval. Commenting, memberships and Super Chat are also served under the guard. The events and the settings hook are denied to agents.
