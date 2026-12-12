# youtube

A person's own YouTube as functions on the engine: their subscriptions, playlists and Liked videos, what came out since a moment from the channels they follow, events for new uploads and channels going live, search, rating, and changing their playlists and subscriptions, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). It reads and changes through [YouTube's Data API v3](https://developers.google.com/youtube/v3/docs) and holds no token.

**Where it sits in iii.** iii ships nothing for YouTube or for watching. This worker is one service behind [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching), the layer over every watching service: it serves the ten `youtube::watching::…` functions the layer finds by id, so `watching::lists::list`, `watching::list-items::*`, `watching::subscriptions::list` and `watching::releases::list` answer from YouTube beside Plex and the rest. Its own functions are what the layer has no place for. Captions, transcripts and the video file are [`media`](https://github.com/JustYannicc/iii-workers/tree/main/workers/media)'s, from the video's link.

**Two services of the Google suite.** `youtube` reads (`youtube.readonly`); `youtube-manage`, shown as YouTube (changes), changes (`youtube`). Both are ticked when a Google account is connected; untick YouTube (changes) for an account that should only be read. A change needs both: it reads first (the account's channel, what is on a playlist) through `youtube`.

## Install

```sh
iii call compose::add worker=youtube worker=connect worker=watching
```

It needs iii's `state` worker (the day's budget, the records of the look behind the events, and walks for what is new) and `cron` (the look).

## Quickstart

With a Google account connected and YouTube turned on for it (see Configuration):

```sh
iii call watching::lists::list services='["youtube"]'
# { "lists": [ { "id": "LL", "kind": "liked", "name": "Liked videos", "editable": false, … },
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
| `raises_per_look` | 25 | How many events one look raises at most, each after its own claim on the due list; the rest waits for a later look (`more_due`) |
| `raises_for_new_percent` | 20 | The share of `raises_per_look` kept for new events while any wait, rounded up, and below 100 never all of them: what is due to be raised again takes the rest, and any the new ones leave. At 100, or with a look of one raise, the raises go to what is new while any waits: what is due then waits, counting no tries and never given up, for as long as new events keep coming |
| `most_due` | 1000 | How many events of one account may be on the due list at once. Each event a look raises takes a place until it lands, so a look raises no more new events than there is room for, and leaves the rest for a later look; when that many wait after failed raises, the look holds (below) |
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
| `youtube::videos::rate` | 1 + 50 (the video's title is checked first) |
| `watching::list-items::add` | 2 + 50 (a playlist: a video already on it is left alone, for 2) |
| `watching::list-items::remove` | 2 + 50 per entry of the video (a playlist) |
| `youtube::playlists::create`, `::delete` | 51 |
| `youtube::subscriptions::create` | 52 (the channel and its name are checked first) |
| `youtube::playlists::update`, `youtube::subscriptions::delete`, `youtube::playlist-items::move` | 52 |
| `watching::subscriptions::list` | 1 + 1 per 50 |
| `watching::releases::list` | a walk: about 1 + 2 per 50 channels + 1 per channel, 106 at the default; its later pages from state: 0. Then 1 per 50 videos given |
| A look for the events, per watched account | about 1 + 2 per 50 channels + 1 per channel + 1 per 50 videos new, waiting to go live or due to raise again: 105 or so for 100 channels. The due list keeps ids only, so titles stay out of state, and each look reads their details again: a full list of `most_due` 1,000 adds 20 |
| `youtube::videos::search` | one of the `daily_searches`, + 1 unit for the videos' details |
| `youtube::videos::get` | 2 |
| `youtube::videos::report-reasons` | 1 |

**What the look costs in a day.** One look of 100 channels is about 105 units, so every 60 minutes it is about 2,500 units a day per watched account: with `look_share_percent` at 50, two watched accounts take the looks' whole share of the default 10,000, and a third is refused for part of the day. A full due list adds 20 units a look: 125 a look, 3,000 a day for one account every 60 minutes, inside the default share of 5,000. At the most the settings allow (400 channels every 5 minutes) one account would want about 118,000 units a day; the share stops it at its part of `daily_units`.

### Connect an account

Whoever runs the engine sets up one Google OAuth app ([Connecting the Google suite](https://github.com/JustYannicc/iii-workers/blob/main/docs/connecting-google.md)), turns on the **YouTube Data API v3** in its Google Cloud project, and adds the scopes `https://www.googleapis.com/auth/youtube.readonly` and `https://www.googleapis.com/auth/youtube` to its consent screen. Both are sensitive scopes: an External app needs Google's verification before people outside its test users connect without a warning. A person then opens `<public_url>/connect`, ticks YouTube (and YouTube (changes) to change things) under **Google**, presses **Connect Google** and agrees at Google.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it.

| Function | Does |
| --- | --- |
| `youtube::videos::search` | Videos matching a query; one of the day's searches |
| `youtube::videos::get` | Up to 50 videos by id, with the person's rating of each |
| `youtube::videos::rate` | Like, dislike, or take the rating back, on the person's approval of exactly that rating, which names the video by its title (below) |
| `youtube::playlists::create`, `::update`, `::delete` | Make, rename or delete a playlist |
| `youtube::playlist-items::move` | Move a video to a position in a playlist |
| `youtube::subscriptions::create` | Subscribe to a channel, on the person's approval of exactly that subscription, which names the channel (below) |
| `youtube::subscriptions::delete` | Leave a channel |
| `youtube::videos::report-reasons` | The reasons to report a video for |
| `youtube::videos::report` | Report a video: marked for the person's approval; refuses with `NotOffered` first (below) |
| `youtube::history::remove`, `youtube::history::pause`, `youtube::history::clear`, `youtube::memberships::list`, `youtube::memberships::join`, `youtube::subscriptions::bell`, `youtube::feed::home`, `youtube::videos::not-interested`, `youtube::channels::dont-recommend`, `youtube::notifications::list`, `youtube::playlists::save`, `youtube::comments::list`, `youtube::comments::create`, `youtube::live::super-chat`, `youtube::videos::upload`, `youtube::videos::update`, `youtube::videos::delete` | Refuse with `NotOffered`, naming the route that reaches what they do (the table below) |
| `youtube::on-upload`, `youtube::on-live` | Events, raised by the worker; observe them, never call them |

Behind `watching`, internal: `youtube::watching::lists::list`, `list-items::list`, `list-items::add`, `list-items::remove`, `subscriptions::list`, `releases::list`, `progress::get`, `progress::set`, `watched::set`, `history::list`, and `youtube::watching::version`, the version of the layer's contract they speak. Every read names the account it read through, the default's name included, and pages by `cursor` and `limit`; a cursor this worker did not give is refused (`bad_cursor`), never started over. Liked videos is list `LL`, read as a list; adding to it or removing from it would be liking or taking a like back, an opinion in the person's name that others are shown, so both fail with `NotPossible`, pointing to `youtube::videos::rate`, which runs only on the person's approval. Adding a video already on a playlist leaves it there once, as YouTube's own Save to playlist does. A playlist's items are 50 a page at most.

## Events

`youtube::on-upload` (a subscribed channel put out a new video) and `youtube::on-live` (a subscribed channel went live) carry `event_id`, `account` and `item`, the video in the watching layer's shape. They come from a look every `check_every_minutes`, run by the worker's schedule (every five minutes; it looks when the setting's time has passed, and calling the schedule's function with `{}` looks now).

**What a subscriber may rely on.**

These follow the event rules for a backend in [watching's README](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching#adding-a-service) (Events).

- **At least once.** Each upload and each channel going live is raised at least once, and may be raised more than once, except an event the worker gave up on, which is always said on the wide event with its `event_id` (`gave_up`, below). Each raise follows its own claim: right before an event is raised, the look takes its try on the due list in iii's state (scope `youtube.watch`, key `due/<account>`), by compare-and-set, putting it on the list with one more try counted, and raises it only if that write holds. After its raises the look records what it raised, each by compare-and-set: first the cursor (`cursor/<account>`, what was seen), then the due list without what landed or was given up. An event joins the due list only by its claim, before its raise, and leaves it only after the cursor records it as seen, so a look that stops between any two writes (a crash, its call's timeout, a write lost to another copy's or refused) loses nothing and raises nothing unclaimed: what it claimed is still due, and a later look raises it again under the same id; stopped between the cursor and the due list, an event it recorded as seen is still due, so it is raised once more, or given up and said again. A write that does not hold ends the look's writes, and what it had not claimed stays as it was. Each claim is tied to the cursor the look planned from: every write of the cursor raises its version, the due list names the version of the cursor it was last written beside, and a look whose cursor is older than that claims nothing. An event leaves the due list only in a write after the cursor's write recording it as seen, which names that cursor, so a copy that read the cursor and stalled while another copy gave an event up never takes it for new; and every write of the due list raises a sequence on it, so it never holds the same value twice and a copy that read both and stalled loses its compare-and-set. Tests stall a copy after each of its reads while another gives an event up: it is raised 3 times and said given up once. The due list is created before the cursor is first written beside it, so it always exists beside a cursor that has a version. Tests stop a look at each of its writes, refused and landed with the answer lost. Each event carries the account's label in connect (the name it was connected under, never the person's Google name, email or id), its `event_id`, and the item: the video's id, title, link, length, when it came out, and the channel that put it out.
- **One `event_id` per change.** Every raise of one thing carries the same `event_id`, built from the account, the kind and the video alone: `youtube:<account>:upload:<video id>` or `youtube:<account>:live:<video id>`. A subscriber drops an event whose `event_id` it already had.
- **A starting point, then only what was raised.** The first look records what each channel has and raises nothing new, so turning the worker on raises nothing for videos put out before; if only its cursor was cleared, what the due list still holds is raised as on any look. A channel read for the first time later (one the first look could not read, one that only now ranks among the `releases_most_channels` walked, or one followed since) takes what it put out before the last look as its starting point (for one that looks tried and could not read, the look before the first of them), and raises what came after; a channel that never reads holds back no other. A stream in a starting point that waits to go live raises on-live when it starts, one that started since raises on-live, and one that started and ended since is an upload. A channel whose first read answers "no uploads" takes no starting point from it. A channel is also known by a video of it the cursor has seen, so a cursor written before channels were kept, or a channel whose record was trimmed, is not taken as one read for the first time. After that, only what was raised is recorded as seen, and each channel keeps its own recent videos, so one that comes back to the walk raises none of them again.
  - A new video YouTube gives no details for is raised with what its playlist entry shows (title, channel, link, when it came out). An entry that is YouTube's stand-in ("Private video", "Deleted video") names no channel and is not raised.
  - A video waiting to go live stays on a list the next look asks about again. It is raised as live when it starts, or as an upload when it is next seen as a plain video (a premiere that ended, a stream that started and ended between two looks). One that YouTube gives no details for keeps waiting while its channel still shows it.
  - A raise that fails does not stop the others. It is kept apart on the due list and raised again by the next looks, as what it was, within the bound and the cap below.
  - Only each channel's newest 10 uploads are looked at, every `check_every_minutes`. A change that happens and is undone between two looks (a video put out and taken down again) is not raised.
- **An answer that could not be read is not "none".** A channel whose uploads could not be read (a failed read, a page with no items that says it holds some, a channel the answer leaves out or gives no uploads list) is skipped and said: nothing of it is recorded as seen and no stream of it ends. A subscriptions, channels or video details answer like that fails the look.
- **Raising again is bounded by what a failure proves: 3 tries per event (`MOST_TRIES`).**
  - Events are raised through the engine (`dispatch: "remote"`), so a refusal comes back as the engine gives it.
  - Only a raise the engine refused before it reached anyone (iii's `function_not_found` or `FORBIDDEN`) never landed. The event stays due and is raised again at every look, without bound, and the look says `raise_failed`.
  - Any other raise that failed may have landed (`TIMEOUT`, interrupted, a crash, an answer lost), and counts, as does one that landed but whose record failed. Every try is claimed before its raise; the record after the raises gives a refused raise its try back, and only to the due list the look claimed on, so another copy's try in between stands. If that record fails, the count runs high and the event is given up early: the safe direction, as no raise goes uncounted. A claim whose write lands but whose answer is lost costs that one event one try, with no raise behind it. iii's SDK holds a raise made while the engine is unreachable and then fails it as `TIMEOUT`, which does not say whether it was sent, so it counts too.
  - Once an event reaches 3, the look gives it up for good: it is off the due list, recorded as seen, and said at least once as `gave_up` with its `event_id`; no later look, restart or other copy raises it again. What is new is still raised. An event given up is said at least once, never zero times: it stays on the due list until the write that drops it, the look that gives it up says `gave_up` before it writes anything, and a look stopped or refused before that write leaves the event due, so the next look gives it up and says it again. So an id can be said twice; an event given up is never raised again. `gave_up` can come with other codes on the same look (`raise_failed`, `record_failed`, `due_full`): read the field, not the look's other codes. Only events the engine refused stay due without end. A look whose write iii's state refuses (not one lost to another copy's) fails with `CursorNotRecorded`, and says `record_failed`; nothing is lost.
  - A video with nothing left to raise it with waits at most 3 looks for a channel that could not be read, then is counted as `not_raised`.
  - **A full due list holds the look.** At most `most_due` events (1,000 unless set) wait to be raised again per account. Every event a look raises takes a place on the list until it lands, so the list never holds more. What is due is raised first, then what is new: each channel's in the order it lists them, oldest place first, and between channels the one whose next video came out first (its playlist entry's time, read with no more quota), so no channel waits on its place in the walk; a look that would add more keeps the newer rest of each channel unseen, with whatever the channel lists above it (a video waiting to go live, a private video's stand-in), so if a busy channel pushes those out of the read, its whole read is new and the look says `beyond_newest`. Lowering `most_due` below what already waits holds the look until the list drains below it. When the list is full, the look does not advance: it keeps its place (what it has recorded as seen and when it last looked stay as they were; only the due list changes), raises again what is due, and says `due_full` on every look. Once the engine takes events again, the list drains and the look carries on from where it stopped: every change still among its channel's newest 10 arrives, and a channel that put out more meanwhile is said as `beyond_newest`.
  - A look whose claim or record lost to another copy's reads that copy's records next time and goes on from them.
  - Where the counts are kept: each event's tries are on the due list, a record of its own beside the cursor, claimed before every raise, so every copy and every restart goes on from them and the bound holds for all of them, a worker that restarts in a loop included.
  - **A look's length, and its call timeout.** A look raises at most `raises_per_look` events (25 unless set), one claim and one raise each, so its time and its writes are bounded; the rest stays for a later look, due ones unclaimed and new ones unseen, said as `more_due`. While new events wait, `raises_for_new_percent` of those raises (5 of 25 unless set) are kept for them and what is due takes the rest, so due events the engine keeps refusing, which stay due without bound, never hold new ones off; below 100 percent what is due always keeps one. A look of one raise cannot share it, and gives it to what is new while any waits, as `raises_for_new_percent` 100 gives every raise: what is due then waits on the due list, counting no tries and never given up, for as long as new events keep coming, without being lost, while a new one held back can leave its channel's newest 10. A look stopped part way all the same (its call's timeout, a restart) leaves at most the one raise in flight counted: the events it had not claimed are raised by a later look, never given up unraised. Tests stop looks at their first raise, look after look, and lose a claim's answer, look after look.
  - **Not established.** That a channel's uploads list is in the order its videos came out, newest first; the look reads and raises each channel in the order YouTube lists it, so what it holds back is always listed above what it raised, whatever their times. And how several watched accounts share a full due list: each account has its own list, cursor and `most_due`, and each holds only its own look, but all of them spend the one `look_share_percent` of the day's units, so several full lists re-read together can reach the share sooner.
- **A record that no longer reads** (the cursor or the due list, written by another version, or changed by hand), or a due list gone from beside a cursor that has a version (cleared by hand: what was due would be lost unsaid), stops the look: it raises and records nothing, and fails with `CursorUnreadable`, naming the key. Clear both with `iii call state::delete scope=youtube.watch key=cursor/<account>` and `key=due/<account>`; the next look is a first look, and says `first_look`.
- **Nothing lost silently.** Each look puts its account's codes on the schedule's wide event under `youtube.looks.<name>`, where `<name>` is the account's name in `watch_accounts` (`default` for the default account) and `account` is the account it used:

| Code | When |
| --- | --- |
| `problem: first_look` | A first look, on a new account or after its cursor was cleared: it records a starting point and raises nothing new (only what the due list still holds) |
| `problem: cursor_unreadable` | The stored cursor or due list no longer reads, or the due list is gone from beside its cursor; the look raises and records nothing until both are cleared |
| `skipped: <n>` | Channels whose uploads could not be read this look; nothing of them is recorded, and their new videos are raised by a later look while still among the newest 10 |
| `not_raised: <n>` | Videos YouTube gives no details for, whose playlist entry is a stand-in or is gone (no longer among their channel's newest 10 uploads), so there is nothing to raise them with; and videos in a starting point it cannot tell about (no details, or live with no start time). Recorded as seen |
| `raise_failed: <n>` | Raises that failed this look; raised again by the next |
| `gave_up: [<event_id>, …]` | Events that reached 3 claimed tries (each claimed right before a raise, or a claim whose answer was lost, which has no raise behind it): given up for good, off the due list and recorded as seen |
| `beyond_newest: <n>` | Channels whose whole read (their newest 10) is new, or, read for the first time, came after their starting point: they put out at least that many since, so older ones may have gone past what a look reads, unraised |
| `due_full: <n>` | The due list is full (`n` waiting, `most_due` at most): the look held, or kept new events unseen for a later look |
| `record_failed: <message>` | The state worker refused a write: a claim (that event not raised, and the look raises no more), or the cursor or the due list after the raises (what was claimed stays due) |
| `more_due: <n>` | Events left for a later look past `raises_per_look`: due ones unclaimed, new ones unseen |
| `missing_details: <n>` | Videos raised with their playlist entry because YouTube gave no details |
| `failed: { code, message }` | The look failed: `CursorNotRecorded`, `CursorUnreadable`, or one of the failures below, by its tag |

## What the worker keeps in iii's state

| Scope | Key | What |
| --- | --- | --- |
| `youtube.quota` | `today` | The day (Pacific time) and the units, searches and look units spent on it. Overwritten each day |
| `youtube.watch` | `cursor/<account>` | What the last look saw: up to 5,000 video ids seen, those waiting to go live, those live, up to 1,000 channels' uploads lists with when each was last read and its 20 most recent videos, up to 1,000 channels no look could read yet with the time each starts from, and when it looked, and a version every write raises: about 500 KB at the most (70 seen, 360 channels, 60 not read yet) |
| `youtube.watch` | `due/<account>` | The events to raise again, with their tries: at most `most_due`, an id, its kind and its tries each, about 50 bytes (50 KB at 1,000); a sequence every write raises, and the version of the cursor it was last written beside |
| `youtube.watch` | `looked` | When a copy last looked, which copies claim by compare-and-set |
| `youtube.releases` | `<account>` | The last walk for what is new: the videos' ids, titles, channels, links and pictures since the moment asked. Deleted when its last page is given, or when it is found past `releases_cache_minutes` |

A look reads both records once. Each claim sends the due list twice (the value it expects and the new one); after the raises the look sends the cursor twice, its one write of it, and then the due list twice. A look of `r` raises with `n` events due moves about 2 × 50 bytes × `n` × (`r` + 1) plus the cursor's 3 × 500 KB: about 1.6 MB a look and account at the most with a short due list, and about 4 MB with a full one (1,000 due, 25 raises). A write that loses to another copy's has the stored value sent back: another 500 KB when it is the cursor's. A held look that drops nothing leaves the cursor unsent.

Any worker on the engine may read iii's state, so these show which channels a person follows and what they put out; no token, key or message is kept.

## What a person can do in YouTube, and how it is reached here

| In YouTube's own app | Through the API (17) | Needs another route (23) | Not possible (2) |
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
| Like, dislike, take back | `youtube::videos::rate`, on the person's approval (adding to or removing from `LL` is `NotPossible`) |  |  |
| A video's details and your rating | `youtube::videos::get` |  |  |
| Search | `youtube::videos::search` |  |  |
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
| Report a video (against someone else; held; reasons: `youtube::videos::report-reasons`) |  | `youtube::videos::report` |  |
| Upload a video of your own |  | `youtube::videos::upload` |  |
| Edit a video of your own |  | `youtube::videos::update` |  |
| Delete a video of your own |  | `youtube::videos::delete` |  |
| Mark a video watched |  |  | `watching::watched::set` |
| Put a video on the history without playing it |  |  | `watching::list-items::add` on `HL` |

The middle column refuses with `NotOffered`, naming its route:

- **YouTube's own app**, for reporting a video: the person reports it from the video's Report menu. A report is a judgement about someone else's video, which the person makes themselves, so this worker sends none, though the Data API has a call for it (`videos.reportAbuse`).

- **YouTube's own pages in a signed-in web session** (`youtubei/v1/browse`). Watch later, the history and resume positions left the Data API in 2016 and 2020; memberships (shown to a channel's owner only), the bell, the home feed, "not interested", "don't recommend channel", notifications, saving others' playlists and Super Chat were never in it.
- **The `youtube.force-ssl` scope**, for comments. Under a person's sign-in, YouTube's API reads comments only with this scope ([commentThreads.list](https://developers.google.com/youtube/v3/docs/commentThreads/list)), which also allows posting, editing and deleting comments and captions. This worker chooses not to ask for it, so reading comments refuses with the rest.
- **The Data API's publishing calls**, for the person's own videos (`videos.insert`, with its own bucket of 100 a day and the file from storage; `videos.update`; `videos.delete`). The API can; this worker reads and keeps what a person watches and does not publish or change their own videos.

The last column refuses with `NotPossible`: YouTube itself has no switch to mark a video watched (playing it does, and removing it from the history undoes it), and puts a video on the history only when it is played.

**Held for the person's approval.** Posting a comment, reporting a video, and uploading, changing or deleting one of the person's own videos send something in the person's name, or change what others see of them (`onBehalf: "sends"`); joining a membership and a Super Chat spend their money (`onBehalf: "spends"`). Each is marked for the person's approval of exactly that call, once, through [`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval), and none can run here: each says why in its contract (`refuses`) and its handler is person-approval's `refusing`, which answers `NotOffered` with its route first, before anything is asked of approval-gate, so no approval is requested or spent and nothing is sent, under a hold, a standing allow rule, a permissive mode, no approval-gate, or the person's allow alike. Each has a describe function the approval card shows, saying what it would do, from which account and for how much; the amount (a membership's monthly price, a Super Chat's) is among the arguments, so the person approves it too. Rating a video (`youtube::videos::rate`, an opinion in the person's name that others are shown) and subscribing (`youtube::subscriptions::create`, which the channel's owner sees) are `onBehalf: "sends"` too, and do run once the person allows exactly that call: each asks first, with nothing before it, then checks that the id still names what the person read (the video's title, the channel's name) and changes nothing when it does not (`NotWhatWasApproved`), then acts. Their describe lines name the video by its title and the channel by its name, which the call carries (`title`, `name`). A stock approval-gate keeps no receipt of a person's decision, so on an engine without a receipt-issuing gate both refuse (`no_gate`, or `gate_without_receipts`), as every call here marked for approval does. Put the nine in approval-gate's `always_ask`: `youtube::comments::create`, `youtube::videos::report`, `youtube::memberships::join`, `youtube::live::super-chat`, `youtube::videos::upload`, `youtube::videos::update`, `youtube::videos::delete`, `youtube::videos::rate`, `youtube::subscriptions::create`. The person's own playlists, subscriptions, history and recommendations are marked `onBehalf: "nobody_else"`: they change only the person's own things. The watching layer's writes behind `watching` are marked by that layer.

## Failures

Every change but rating (`youtube::videos::rate`), and every read of the person's own lists, subscriptions and Liked videos, first checks that the Google account has a YouTube channel (1 unit): without one, YouTube may answer with a 401, which connect would read as a broken sign-in for the whole Google account. Without a channel such a call fails with `NoChannel` (the layer's `no_channel`) before any change is sent.

The layer's functions fail with its `ServiceFailed`, under the layer's codes and this worker's own: `no_channel`, `quota_exceeded`, `quota_budget_spent`, `bad_cursor`, and `sign_in_required` with `sign_in_url` where the person must sign in again (a token without YouTube (changes) included). This worker's own functions fail with connect's `AccountNotFound`, `SignInRequired`, `ServiceUnavailable`, `ServiceRefused` and `UnexpectedAnswer`, and with `QuotaExceeded`, `QuotaBudgetSpent` and `NoChannel`. A look behind the events fails with `CursorNotRecorded` when the state worker refuses the poll's records, and with `CursorUnreadable` when one no longer reads.

## Needs from Connect

1. **The service's reason code on `ServiceRefused`.** The kit's `ServiceRefused` keeps a refusal's words, not the service's own code (Google's `error.errors[].reason`), so this worker sends through `connect::request` itself to tell `quotaExceeded` and `rateLimitExceeded` apart from other refusals. With the code on `ServiceRefused`, it would use the kit's `send`.
2. **A 401 that is not about the sign-in.** Connect reads any 401 as a token gone bad: it renews, gets 401 again, and marks the whole Google account as needing sign-in. YouTube's `youtubeSignupRequired` 401 means the account has no channel, which signing in again cannot fix, so this worker checks for a channel before such requests. Connect telling a refused token apart from a 401 with another reason would make that check unnecessary.
3. **Scopes that grew.** Connect does not re-check an account when a service asks for more scopes; this worker maps Google's 403 "insufficient authentication scopes" to `sign_in_required` and asks connect for the link itself.

## Permissions

Searching and reading are open to agents; every change needs approval. Commenting, reporting, memberships, Super Chat and the person's own videos are marked for the person's approval of exactly that call and refuse first; rating and subscribing are marked for it and run once it holds. All nine belong in approval-gate's `always_ask`. The events and the settings hook are denied to agents.
