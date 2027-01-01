# youtube

A person's own YouTube as functions on the engine: their subscriptions, playlists and Liked videos, what came out since a moment from the channels they follow, events for new uploads and channels going live, search, rating, and changing their playlists and subscriptions, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). It reads and changes through [YouTube's Data API v3](https://developers.google.com/youtube/v3/docs) and holds no token.

**Where it sits in iii.** iii ships nothing for YouTube or for watching. This worker is one service behind [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching), the layer over every watching service: it serves the `youtube::watching::…` functions the layer finds by id, so `watching::lists::list`, `watching::list-items::*`, `watching::subscriptions::list` and `watching::releases::list` answer from YouTube beside Plex and the rest. Its own functions are what the layer has no place for. Captions, transcripts and the video file are [`media`](https://github.com/JustYannicc/iii-workers/tree/main/workers/media)'s, from the video's link.

**Two services of the Google suite.** `youtube` reads (`youtube.readonly`); `youtube-manage`, shown as YouTube (changes), changes (`youtube.force-ssl`, which also covers comments and captions). For read-only access, leave YouTube (changes) off. A change needs both: it reads first (the account's channel, what is on a playlist) through `youtube`.

## Install

```sh
iii call compose::add worker=youtube worker=connect worker=watching
```

It needs iii's `state` worker (the day's budget, the records of the poll behind the events, and walks for what is new).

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

Changed while the worker runs with `configuration::set` on the entry `default-youtube` in the default Compose namespace (`youtube` when started directly).

| Setting | Default | For |
| --- | --- | --- |
| `daily_units` | 10000 | The most quota units this engine spends on YouTube a day. Past it, a call fails with `QuotaBudgetSpent` (the layer's `quota_budget_spent`) before anything is sent |
| `daily_searches` | 100 | The most searches a day, counted apart from units, as YouTube does |
| `look_share_percent` | 50 | The share of `daily_units` the look behind the events may spend in a day; the rest stays for the calls a person or an agent makes. Past it, a look is refused until midnight Pacific time |
| `check_every_minutes` | 60 | How often the subscribed channels are looked at for `youtube::on-upload` and `youtube::on-live` while something observes either, in minutes; 0 stops the looks (below) |
| `watch_accounts` | `[]` | The accounts looked at for the events, by name; the default account when empty. Each has its own cursor, due list and lock |
| `event_attempts` | 3 | Looks an event may be tried on when its raise may have landed (it timed out, or was raised and its record not saved) before it is passed over, said as `gave_up` with its `event_id`. A raise the engine refused does not count |
| `most_due` | 1000 | How many events of one account may wait to be raised again before the look holds: the cursor stays and the poll says `due_full` until the engine takes them |
| `raises_per_look` | 25 | How many events one look raises at most; the rest wait (`more_due`) and the next look comes a second later |
| `releases_most_channels` | 100 | How many subscribed channels one page of `watching::releases::list`, and one look for the events, reads, most active first. A call has to finish inside `watching`'s `service_timeout_seconds` (20), so raise that with it. Each channel's newest 50 uploads are read (10 for a look). A spent quota, a rate limit, a sign-in problem or no channel answering fails the call |
| `releases_cache_minutes` | 30 | How long a walk for what is new is kept in state, so its later pages read no channel again; 0 keeps none |
| `search_results` | 10 | How many videos `youtube::videos::search` returns unless the call says |
| `concurrency` | 8 | How many requests one call sends to YouTube at once |

### The quota

Google grants an OAuth project 10,000 units a day by default, shared by every account and call, and `search.list` 100 calls a day in a bucket of its own, at 1 each; both reset at midnight Pacific time ([Google's quota table](https://developers.google.com/youtube/v3/determine_quota_cost): "The `search.list` and `videos.insert` methods have their own quota buckets", "a default daily limit of 100 per day"). The settings allow up to 10,000,000 units and 100,000 searches, for a project Google has granted more after its compliance audit: set them to what the project has.

This engine counts every request against `daily_units` and `daily_searches` in iii's state (scope `youtube.quota`) before it is sent, by compare-and-set, so every copy of the worker and every account share one budget. The look behind the events counts against `look_share_percent` of the units as well, so the rest of the day stays for the calls people and agents make. YouTube refusing for its quota is told apart by Google's reason code (`quotaExceeded`, `rateLimitExceeded`, `userRequestsExceedRateLimit`), not its words, and fails with `QuotaExceeded` (`quota_exceeded`). Each call puts what it spent on its wide event as `youtube.units`.

| Call | Units |
| --- | --- |
| `youtube::watching::accounts::list` | 1 per account checked for a channel, in addition to the reads below. The worker remembers a channel for a day and its absence for an hour, in memory only, by connected account id |
| `watching::lists::list` | 1 + 1 per 50 playlists |
| `watching::list-items::list` | 2 (a playlist: its page and the videos' lengths), 2 (Liked videos) |
| `youtube::videos::rate` | 1 + 50 (the video's title is checked first) |
| `watching::list-items::add` | 2 + 50 (a playlist: a video already on it is left alone, for 2) |
| `watching::list-items::remove` | 2 + 50 per entry of the video (a playlist) |
| `youtube::playlists::create` | 51 |
| `youtube::subscriptions::create` | 52 (the channel and its name are checked first) |
| `youtube::playlists::update`, `youtube::playlists::delete`, `youtube::subscriptions::delete`, `youtube::playlist-items::move` | 52 |
| `watching::subscriptions::list` | 1 + 1 per 50 |
| `watching::releases::list` | a walk: about 1 + 2 per 50 channels + 1 per channel, 106 at the default; its later pages from state: 0. Then 1 per 50 videos given |
| A look for the events, per watched account | about 1 + 2 per 50 channels + 1 per channel + 1 per 50 videos new or waiting to go live: 105 or so for 100 channels. A look held behind events still due reads their details again with the rest |
| `youtube::videos::search` | one of the `daily_searches`, + 1 unit for the videos' details |
| `youtube::videos::get` | 2 |
| `youtube::videos::report-reasons` | 1 |

**What the look costs in a day.** One look of 100 channels is about 105 units, so every 60 minutes it is about 2,500 units a day per watched account: with `look_share_percent` at 50, two watched accounts take the looks' whole share of the default 10,000, and a third is refused for part of the day. Nothing is looked at while nothing observes the events. At the most the settings allow (400 channels every minute) one account would want about 590,000 units a day; the share stops it at its part of `daily_units`.

### Connect an account

Whoever runs the engine sets up one Google OAuth app ([Connecting the Google suite](https://github.com/JustYannicc/iii-workers/blob/main/docs/connecting-google.md)), turns on the **YouTube Data API v3** in its Google Cloud project, and adds the scopes `https://www.googleapis.com/auth/youtube.readonly` and `https://www.googleapis.com/auth/youtube.force-ssl` to its consent screen. Both are sensitive scopes: an External app needs Google's verification before people outside its test users connect without a warning. Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has the services to ask for ticked. If YouTube is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Google. **YouTube (changes)** is a service of its own in the same list: untick it for an account that should only be read.

## Functions

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing. What the functions behind the watching layer take is that layer's to say.

When you ask `watching` for lists, subscriptions or releases without naming YouTube accounts, it reads every connected Google account with YouTube on and a channel, default first. It keeps accounts that need a sign-in or whose channel check failed so their problems show up. If none qualify, it tries the default account so you can see why. Use `accounts` to narrow the read.

A call that takes a single `account` uses the default Google account when you omit it. Pass the list's `account` when you read or change it.

| Function | Does |
| --- | --- |
| `youtube::videos::search` | Pass `next_cursor` as `cursor` for another page of the same search, until null. Each page costs one search. `left_out` counts hits without a video id or matching details |
| `youtube::videos::get` | Up to 50 videos by id. `missing_ids` lists requested ids without a video. An absent `rating` means YouTube gave no answer. An explicit `none` means no rating. |
| `youtube::videos::rate` | Like, dislike, or take the rating back, on the person's approval of exactly that rating, which names the video by its title (below) |
| `youtube::playlists::get` | One playlist: its name, who can see it, how many videos are on it |
| `youtube::playlists::create`, `::update` | Make or rename a playlist |
| `youtube::playlists::delete` | Delete a playlist for good, on the person's approval of exactly that deletion, which names the playlist and who can see it (below) |
| `youtube::playlist-items::move` | Move a video to a position in a playlist |
| `youtube::subscriptions::create` | Subscribe to a channel, on the person's approval of exactly that subscription, which names the channel (below) |
| `youtube::subscriptions::delete` | Leave a channel |
| `youtube::videos::report-reasons` | The reasons to report a video for |
| `youtube::videos::report` | Report a video: marked for the person's approval; refuses with `NotOffered` first (below) |
| `youtube::history::remove`, `youtube::history::pause`, `youtube::history::clear`, `youtube::memberships::list`, `youtube::memberships::join`, `youtube::subscriptions::bell`, `youtube::feed::home`, `youtube::videos::not-interested`, `youtube::channels::dont-recommend`, `youtube::notifications::list`, `youtube::playlists::save`, `youtube::comments::list`, `youtube::comments::create`, `youtube::live::super-chat`, `youtube::videos::upload`, `youtube::videos::update`, `youtube::videos::delete` | Refuse with `NotOffered`, naming the route that reaches what they do (the table below) |
| `youtube::on-upload`, `youtube::on-live` | Events, raised by the worker; observe them, never call them |
| `youtube::comments::create::describe`, `youtube::videos::report::describe`, `youtube::memberships::join::describe`, `youtube::live::super-chat::describe`, `youtube::videos::upload::describe`, `youtube::videos::update::describe`, `youtube::videos::delete::describe`, `youtube::videos::rate::describe`, `youtube::subscriptions::create::describe` | What approval-gate shows the person deciding a held call: one line saying what it would do, from which account and for how much. They change nothing |

Each page from the same `youtube::watching::releases::list` walk reports how many channels could not be read in `skipped`. `incomplete` says what else may be missing: how many channels' 50 newest uploads do not reach back to `since` (`too_many`), and how many uploads came without an id or a time (`unreadable`, or in the same reason). The layer reports both as `problems`, `skipped` only when positive, even on cached pages.

The internal `youtube::watching::accounts::list` tells the layer which accounts to read. The other internal functions are `youtube::watching::lists::list`, `list-items::list`, `list-items::add`, `list-items::remove`, `subscriptions::list`, `releases::list`, `progress::get`, `progress::set`, `watched::set`, `history::list`, and `youtube::watching::version`, the version of the layer's contract they speak. Each page names the account it read through, the default's name included, and pages by `cursor` and `limit`; a cursor this worker did not give is refused (`bad_cursor`), never started over. Liked videos is list `LL`, read as a list; adding to it or removing from it would be liking or taking a like back, an opinion in the person's name that others are shown, so both fail with `NotPossible`, pointing to `youtube::videos::rate`, which runs only on the person's approval. Adding a video already on a playlist leaves it there once, as YouTube's own Save to playlist does. A playlist's items are 50 a page at most. When YouTube leaves out video ids, `incomplete` counts the entries skipped on that page. The layer reports this in `problems` as `unreadable`.

## Events

| Event | Reports |
| --- | --- |
| `youtube::on-upload` | A subscribed channel put out a new video |
| `youtube::on-live` | A subscribed channel went live: the item's `live` is true and its `kind` is `stream` |

Both carry `event_id`, `account` (the account's label in connect, the name it was connected under, never the person's Google name, email or id) and `item`, the video in the watching layer's shape: its id, title, link, length, when it came out, and the channel that put it out. Every raise of one thing carries the same `event_id`, built from the account, the kind and the video alone: `youtube:<account>:upload:<video id>` or `youtube:<account>:live:<video id>`.

```ts
worker.registerFunction("myapp::on-new-video", async ({ input }) => {
  await worker.call({
    function_id: "media::transcript",
    payload: { link: input.item.url },
  });
  return null;
});
worker.observe({ function_id: "youtube::on-upload" }, "myapp::on-new-video");
```

YouTube pushes nothing to an engine kept off the internet, so the worker polls with [`changes()`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-adapters#changes): every `check_every_minutes`, only while something observes either event, it looks at each account in `watch_accounts` in turn (one key each), and none while nobody observes. `youtube::on-upload::poll` is that look, internal; call it to look now. Its wide event names what each account's look found and the units it spent, under `youtube.looks.<name>` (`default` for the default account). Quota stopping a look (YouTube's, or this engine's budget and `look_share_percent`) fails the poll until midnight Pacific time; any other failure (a sign-in, a 5xx, a channel check) backs off, doubling up to 30 minutes. `check_every_minutes` 0 stops the looks: the poll's clock ticks every five minutes and looks at no account, so every record stays as it was (what was due behind a held cursor included), and the first look once it is set again raises what came out meanwhile while it is still among each channel's newest 10. A held look is asked again a second after it raised its share (`more_due`); an answer from the same cursor given less than half a minute before is given again rather than read again, so draining a backlog costs one walk, not one a second.

What a subscriber may rely on: the event rules for a backend in [watching's README](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching#adding-a-service), and the nine rules in the [adapter's README](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-adapters#changes), which `changes()` gives. In short, and what YouTube adds:

- **At least once,** under the same `event_id`, and drop one you already had. The cursor (what the account's channels were last seen to show) moves only after every change it found was raised or given up; until then the look is held and asks again from the same cursor, which finds the same changes under the same ids, plus whatever came out since. The `event_id` names the kind, so a stream that went live and ended while the cursor was held (on-live raised or not) is found as an upload from that cursor, and raised as one too.
- **A starting point, then only what changed.** The first look of an account records what each channel has and raises nothing. A channel read for the first time later (one the first look could not read, one that only now ranks among the `releases_most_channels` walked, or one followed since) takes what it put out before the last look as its starting point (for one that looks tried and could not read, the look before the first of them), and raises what came after; a channel that never reads holds back no other. A stream in a starting point that waits to go live raises on-live when it starts, one that started since raises on-live, and one that started and ended since is an upload. A channel whose first read answers "no uploads" takes no starting point from it. Each channel keeps its own recent videos, so one that comes back to the walk raises none of them again.
- **What YouTube says decides the kind.** A video waiting to go live is looked at again each look: it is raised as live when it starts, or as an upload when it is next seen as a plain video (a premiere that ended, a stream that started and ended between two looks). One YouTube gives no details for keeps waiting while its channel still shows it, and for at most 3 looks while a channel could not be read. A new video YouTube gives no details for is raised with what its playlist entry shows; YouTube's stand-ins ("Private video", "Deleted video") name no channel and are not raised. Only each channel's newest 10 uploads are looked at: a change made and undone between two looks is not raised.
- **An answer that could not be read is not "none".** A channel whose uploads could not be read (a failed read, a page with no items that says it holds some, a channel the answer leaves out or gives no uploads list) is skipped and said as `unreadable` with its id: nothing of it is recorded and no stream of it ends. A subscriptions, channels or details answer like that fails the poll, and the cursor stays.
- **In order,** within a look: each channel's in the order it lists them, oldest first, and between channels the one whose next video came out first. A failed raise lets later ones go first.
- **Bounded.** A raise the engine refused stays due until it goes out. One that may have landed (it timed out) is tried on at most `event_attempts` looks, then passed over with `gave_up` and its `event_id`. While `most_due` events wait, the look is held (`due_full`); a look raises at most `raises_per_look` (`more_due`).

**The codes.** The poll's answer and wide event carry `changes()`'s codes (`starting_point`, `raise_refused`, `raise_failed`, `gave_up`, `due_full`, `more_due`, `not_recorded`, `restarted`, `record_unreadable`, `unreadable`, listed in its README) and, under `said`, this worker's own:

| Code | When |
| --- | --- |
| `not_raised:<n>` | Videos with nothing to raise them with: YouTube gave no details and the playlist entry is a stand-in or gone, or a starting point's stream it cannot tell about (no details, or live with no start time). Recorded as seen |
| `missing_details:<n>` | Videos raised with their playlist entry because YouTube gave no details |
| `beyond_newest:<n>` | Channels whose whole read (their newest 10) is new, or, read for the first time, came after their starting point: older ones may have gone past what a look reads, unraised |
| `old_look_records: …` | The first look of an account found the records of the look before (below) |

A poll that starts again from now says why under `restarted`: `account_changed` when the default account in connect is now another one. A cursor this version cannot read fails the account's look, naming the reset, and a record of `changes()` that cannot be read stops it (`record_unreadable`); either way nothing is taken for a starting point until a person clears it with `youtube::on-upload::poll::reset` (`key` the name in `watch_accounts`, `""` for the default); what was due is then not raised.

**Moving from the old look.** Before `changes()`, the worker's own schedule kept its records in scope `youtube.watch` (`cursor/<account>`, `due/<account>`, `looked`). They are not read or moved, and name only what the account was called, not which one it was, so they are not deleted with it either: the first look of each account after the upgrade is a starting point, so what that due list still held, and what came out between the old look's last run and the first new one, is not raised. That look says `old_look_records: delete cursor/<account> and due/<account> in youtube.watch`; delete them, and `looked`, with `state::delete` on that scope.

**The live proof.** `live/events.ts` proves both events on a scratch engine, against a stand-in for connect and the Data API (`live/stand-in.ts`, which registers as `connect`: never on an engine where the real connect runs) and a subscriber that knows only the events' ids (`live/subscriber.ts`): the first look raises nothing; a new upload and a channel going live each arrive once, on their own event, carrying only `event_id`, `account` and `item`; a change arrives once across a restart of the worker, of the subscriber and of the engine, made while it was away and after it was back; and a raise that fails every time (`live/raise-sink.ts` holds `youtube::on-upload`, so the worker's raises time out) is tried on `event_attempts` looks, said once as `gave_up` with its `event_id`, and never raised or reported again; once the sink is gone, iii 0.27.1 serves the id for nobody until the worker registers it again, so the next change is refused (`raise_refused`), stays due without counting a try, and goes out once when the worker is back. Run it from the repository root with `pnpm engine --with cron` up: `III_URL=… ENGINE_STOP='pnpm engine stop' ENGINE_START='pnpm engine --with cron' node workers/youtube/live/events.ts`; it prints an `ok` or `FAIL` line per check and exits non-zero on any `FAIL`.

## What the worker keeps in iii's state

| Scope | Key | What |
| --- | --- | --- |
| `youtube.quota` | `today` | The day (Pacific time) and the units, searches and look units spent on it. Overwritten each day |
| `changes` | `youtube::on-upload/<name>` (`youtube::on-upload` for the default account) | The poll's cursor, as `changes()` keeps it: what the account's channels were last seen to show, as JSON: the account's label, up to 5,000 video ids seen, those waiting to go live, those live, up to 1,000 channels' uploads lists with when each was last read and its 20 most recent videos, up to 1,000 channels no look could read yet with the time each starts from, and when it looked: about 500 KB at the most |
| `changes` | the same key and `#due` | What is due behind the cursor: each event's tries, those raised and given up on while it is held, by `event_id` |
| `changes-looking` | the same key | The lock that keeps two copies from looking at once |
| `youtube.releases` | `<account>` | The last walk for what is new: the videos' ids, titles, channels, links and pictures since the moment asked. Deleted when its last page is given, or when it is found past `releases_cache_minutes` |

A look reads both records once and writes the cursor once when it moves (sent twice, the value it expects and the new one: about 1 MB at the most), and the due list twice per raise; `changes()`'s README says what each write costs. A held look leaves the cursor unsent.

The cursor, what is due behind it and the last walk name the account they were read from. They are deleted when the person removes that account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts); a rename or a new sign-in deletes nothing, though a look after a rename starts again from now (`account_changed`).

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
- **Comments.** Under a person's sign-in, YouTube's API reads comments only with the `youtube.force-ssl` scope ([commentThreads.list](https://developers.google.com/youtube/v3/docs/commentThreads/list)), which also allows posting, editing and deleting comments and captions. **YouTube (changes)** asks for it, but this worker does not make the calls yet, so reading and posting comments refuse with the rest.
- **The Data API's publishing calls**, for the person's own videos (`videos.insert`, with its own bucket of 100 a day and the file from storage; `videos.update`; `videos.delete`). The API can; this worker reads and keeps what a person watches and does not publish or change their own videos.

The last column refuses with `NotPossible`: YouTube itself has no switch to mark a video watched (playing it does, and removing it from the history undoes it), and puts a video on the history only when it is played.

**Held for the person's approval.** Posting a comment, reporting a video, and uploading, changing or deleting one of the person's own videos send something in the person's name, or change what others see of them (`onBehalf: "sends"`); joining a membership and a Super Chat spend their money (`onBehalf: "spends"`); clearing the watch history and removing a video from it cannot be taken back (`onBehalf: "deletes_for_good"`). Each is marked for the person's approval of exactly that call, once, through [`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval), and none can run here: each says why in its contract (`refuses`) and its handler is person-approval's `refusing`, which answers `NotOffered` with its route and asks approval-gate nothing itself. The gate can still ask the person about such a call before the worker sees it. No approval is used and nothing is sent, under a hold, a standing allow rule, a permissive mode, no approval-gate, or the person's allow alike. Each has a describe function the approval card shows, saying what it would do, from which account and for how much; the amount (a membership's monthly price, a Super Chat's) is among the arguments, so the person approves it too. Rating a video (`youtube::videos::rate`, an opinion in the person's name that others are shown) subscribing (`youtube::subscriptions::create`, which the channel's owner sees) and deleting a playlist (`youtube::playlists::delete`: YouTube names no way to bring one back, and whoever saved it loses it) are `onBehalf: "sends"` too, and do run once the person allows exactly that call: each asks first, with nothing before it, then checks that the id still names what the person read (the video's title, the channel's name, the playlist's name and who can see it) and changes nothing when it does not (`NotWhatWasApproved`, for a playlist `NotThatPlaylist`), then acts. Their describe lines name the video by its title and the channel and the playlist by their names, which the call carries (`title`, `name`, `name_now`). A stock approval-gate keeps no receipt of a person's decision, so on an engine without a receipt-issuing gate all three refuse (`no_gate`, or `gate_without_receipts`), as every call here marked for approval does. Put the twelve in approval-gate's `always_ask`: `youtube::comments::create`, `youtube::videos::report`, `youtube::memberships::join`, `youtube::live::super-chat`, `youtube::videos::upload`, `youtube::videos::update`, `youtube::videos::delete`, `youtube::videos::rate`, `youtube::subscriptions::create`, `youtube::playlists::delete`, `youtube::history::clear`, `youtube::history::remove`. The rest of the person's own playlists, subscriptions, history and recommendations are marked `onBehalf: "nobody_else"`: they change only the person's own things. The watching layer's writes behind `watching` are marked by that layer.

## Failures

Every change but rating (`youtube::videos::rate`), and every read of the person's own lists, subscriptions and Liked videos, first checks that the Google account has a YouTube channel (1 unit): without one, YouTube may answer with a 401, which connect would read as a broken sign-in for the whole Google account. Without a channel such a call fails with `NoChannel` (the layer's `no_channel`) before any change is sent.

The layer's functions fail with its `ServiceFailed`, under the layer's codes and this worker's own: `no_channel`, `quota_exceeded`, `quota_budget_spent`, `bad_cursor`, and `sign_in_required` with `sign_in_url` where the person must sign in again (a token without YouTube (changes) included). This worker's own functions fail with connect's `AccountNotFound`, `SignInRequired`, `ServiceUnavailable`, `ServiceRefused` and `UnexpectedAnswer`, and with `QuotaExceeded`, `QuotaBudgetSpent` and `NoChannel`. The poll behind the events fails with `changes()`'s `PollFailed`, naming the failure by its tag.

## Needs from Connect

1. **The service's reason code on `ServiceRefused`.** The kit's `ServiceRefused` keeps one code, read where the description says (`errors.at`); the Google suite reads `error.status` (`PERMISSION_DENIED`, `RESOURCE_EXHAUSTED`), not Google's `error.errors[].reason`, so this worker sends through `connect::request` itself to tell `quotaExceeded` and `rateLimitExceeded` apart from other refusals, and a token without a scope (`insufficientPermissions`). With that code on `ServiceRefused`, it would use the kit's `send`.
2. **A 401 that is not about the sign-in.** Connect reads any 401 as a token gone bad: it renews, gets 401 again, and marks the whole Google account as needing sign-in. YouTube's `youtubeSignupRequired` 401 means the account has no channel, which signing in again cannot fix, so this worker checks for a channel before such requests. Connect telling a refused token apart from a 401 with another reason would make that check unnecessary.
3. **Scopes that grew.** Connect does not re-check an account when a service asks for more scopes; this worker maps Google's 403 with the reason code `insufficientPermissions` to `sign_in_required` and asks connect for the link itself.

## Permissions

Searching and reading are open to agents; every change needs approval. Commenting, reporting, memberships, Super Chat, the person's own videos and clearing the history or removing from it are marked for the person's approval of exactly that call and only refuse; rating, subscribing and deleting a playlist are marked for it and run once it holds. All twelve belong in approval-gate's `always_ask`. The events' poll and its reset, and the settings hook are denied to agents. The events are private: only the worker raises them, and a chat may observe them.
