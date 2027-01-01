---
name: youtube
description: >-
  A person's own YouTube: search, a video's details and their rating of it, liking, making and changing playlists, subscribing and unsubscribing, and events for new uploads and channels going live, for any Google account connected through connect. Their lists, playlist items, subscriptions and what is new go through the watching layer (watching::…), which this worker serves for YouTube.
---

# youtube

This worker is YouTube as a person uses it, through YouTube's Data API, as one of their Google accounts connected through `connect`. It holds no token. Calls that take a single `account` use the default Google account when it is omitted.

Use the `watching` layer for lists (Liked videos, Watch later and playlists), subscriptions and releases. Set `services: ["youtube"]` to ask only YouTube. You get every connected YouTube account with a channel unless you narrow `accounts`. A sign-in problem for one account leaves the others' answers usable. To read or change a list, pass `service: "youtube"`, the list's `account` and its `id` as `list`. Check `problems` on each page of `watching::list-items::list` for `unreadable`, the count of playlist entries skipped for lack of a video id.

YouTube gives a project 10,000 quota units a day across every account, and 100 searches. A read costs 1 unit, a change 50. This engine counts what it spends against the `daily_units` and `daily_searches` settings and refuses past them with `QuotaBudgetSpent` (through the layer, `quota_budget_spent`) before anything is sent; both reset at midnight Pacific time. `watching::releases::list` costs about one unit per subscribed channel it reads, and reads each channel's newest 50 uploads: ask for a recent moment. Check `problems` on every page. `skipped` counts unreadable channels, `too_many` says how many channels may have older uploads beyond those 50, and `unreadable` how many uploads came without an id or a time.

## When to Use

- The person wants to find a video: `youtube::videos::search`. Search when they ask, never in a loop.
- You hold video ids and need their title, channel, length, whether live, or whether the person liked them: `youtube::videos::get`.
- The person likes, dislikes or takes back a rating: `youtube::videos::rate`, with the video's `title`; it runs only on the person's approval of exactly that rating, and fails with `NeedsPersonApproval` otherwise. Adding to or removing from Liked videos through the layer is `NotPossible`.
- The person makes, renames or deletes a playlist: `youtube::playlists::create`, `::update`, `::delete`. To add or remove videos, use `watching::list-items::add` or `::remove`; to reorder, `youtube::playlist-items::move`.
- The person wants to report a video: `youtube::videos::report-reasons` gives the reasons; `youtube::videos::report` refuses with `NotOffered`, before any approval is asked for.
- The person subscribes to or leaves a channel: `youtube::subscriptions::create` (with the channel's `name`; only on the person's approval of exactly that subscription), `::delete`.
- An automation should act when a subscribed channel uploads or goes live: observe `youtube::on-upload` or `youtube::on-live` (below), never poll `watching::releases::list` for it.
- A failure carries a `sign_in_url`: give it to the person; only they can sign in. `NoChannel` (`no_channel`) means the Google account has no YouTube channel: the person makes one on youtube.com. `QuotaExceeded` (`quota_exceeded`) and `QuotaBudgetSpent` (`quota_budget_spent`) mean today's quota is spent: try again after midnight Pacific time.

## Boundaries

- Watch later, the watch history, resume positions and removing from the history are not in YouTube's API since 2016. Their functions (`watching::list-items::*` on list `WL`, `watching::history::import`, `watching::progress::*`, `youtube::history::remove`) fail with `NotOffered`, naming the route that reaches them: YouTube's own pages in a signed-in web session.
- Marking a video watched does not exist in YouTube itself: a video counts as watched once played. `watching::watched::set` fails with `NotPossible`, as does adding to the history (`HL`) without playing.
- Memberships, the bell on a subscription, the home feed, "not interested", "don't recommend channel", notifications, pausing and clearing the history, saving someone else's playlist, comments, Super Chat and the person's own videos each have a function that fails with `NotOffered`, naming the route. Posting a comment, reporting a video, joining a membership and a Super Chat are marked for the person's approval of exactly that call and refuse first, before any approval is asked for; a membership and a Super Chat take their amount as an argument.
- Captions, transcripts and the video file belong to the `media` worker (`media::captions`, `media::transcript`, `media::download`) with the video's link.
- It cannot connect an account: a person signs in on connect's page. Reading needs YouTube turned on for the account; changing needs YouTube (changes) as well.
- A write refuses a call with a field it does not take ("it takes no field …") and does nothing: correct the name and call again.

## Functions

- `youtube::videos::search` — videos matching a query. Pass `next_cursor` as `cursor` for another page of the same search, stopping at null. Each page costs one search. Report `left_out` hits missing an id or details.
- `youtube::videos::get` — up to 50 videos by id. Report `missing_ids` for videos YouTube omitted. Treat an absent `rating` as unknown and `none` as unrated.
- `youtube::videos::rate` — like, dislike, or take the rating back (`none`); on the person's approval only, and `NotWhatWasApproved` when the video's title is not `title`.
- `youtube::playlists::create` — a new playlist on the person's channel, private unless `privacy` says otherwise.
- `youtube::playlists::update` — rename a playlist, or change its description or privacy.
- `youtube::playlists::get` — one playlist: its name, who can see it, how many videos.
- `youtube::playlists::delete` — delete a playlist for good, with `name_now` and `privacy_now` from `youtube::playlists::get`. Runs only on the person's approval of exactly that call; `NotThatPlaylist` when either is another.
- `youtube::subscriptions::create` — subscribe to a channel by its id; on the person's approval only, and `NotWhatWasApproved` when the channel's name is not `name`.
- `youtube::subscriptions::delete` — unsubscribe from a channel by its id; `ServiceRefused` 404 when not subscribed.
- `youtube::history::remove` — remove a video from the watch history; fails with `NotOffered`, naming the web session route.
- `youtube::memberships::list` — the channels the person is a paying member of; fails with `NotOffered`.
- `youtube::memberships::join` — join a channel's membership at a price; fails with `NotOffered`.
- `youtube::subscriptions::bell` — set a subscription's bell (all, personalized, none); fails with `NotOffered`.
- `youtube::feed::home` — the home feed's recommendations; fails with `NotOffered`.
- `youtube::videos::not-interested` — tell YouTube a recommendation is not wanted; fails with `NotOffered`.
- `youtube::notifications::list` — the person's notifications; fails with `NotOffered`.
- `youtube::comments::list` — a video's comments; fails with `NotOffered` (not built yet).
- `youtube::comments::create` — post a comment; fails with `NotOffered`.
- `youtube::live::super-chat` — a paid message in a live chat; fails with `NotOffered`.
- `youtube::playlist-items::move` — move a video to a position in one of the person's playlists.
- `youtube::videos::report-reasons` — the reasons YouTube takes for reporting a video.
- `youtube::videos::report` — report a video for one of those reasons; fails with `NotOffered`.
- `youtube::history::pause` — pause or resume the watch history; fails with `NotOffered`.
- `youtube::history::clear` — clear the watch history; fails with `NotOffered`.
- `youtube::channels::dont-recommend` — stop recommendations from a channel; fails with `NotOffered`.
- `youtube::playlists::save` — save someone else's playlist to the library; fails with `NotOffered`.
- `youtube::videos::upload`, `youtube::videos::update`, `youtube::videos::delete` — the person's own videos; held for the person's approval, and fail with `NotOffered` first (this worker does not publish).
- `youtube::on-upload` — the event raised when a subscribed channel puts out a new video; observe it, never call it.
- `youtube::on-live` — the event raised when a subscribed channel goes live; observe it, never call it.

## Observing events

`youtube::on-upload` is called when a subscribed channel puts out a new video, and `youtube::on-live` when one goes live. Both carry `event_id`, `account` (the account's label in connect) and `item` (the video, in the watching layer's shape: `id`, `title`, `url`, `channel`, `duration_seconds`, `live`), never anything private about the person. An event can come twice: act once per `event_id` (`youtube:<account>:upload:<video id>`). The first look of an account raises nothing for what already exists.

YouTube cannot push to the engine, so the worker looks at the subscribed channels of each account in `watch_accounts` every `check_every_minutes` (60 unless set; 0 stops it) while something observes: an event arrives within that time, and a stream that starts and ends between two looks comes as an upload. Each look costs about one quota unit per channel read, from its own share of the day's units (`look_share_percent`); a spent share stops the looks until midnight Pacific time. While nothing observes, nothing is looked at, and the first subscriber back gets what came out meanwhile that is still among each channel's newest 10.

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
