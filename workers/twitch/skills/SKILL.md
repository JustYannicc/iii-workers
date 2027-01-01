---
name: twitch
description: >-
  A person's own Twitch: which followed channels are live now, a channel's past broadcasts, clips and schedule, the top categories, channel search, whether they pay for a channel, writing in a channel's chat, clipping a live channel, blocks, chat colour, emotes and the bio. Followed channels and new broadcasts also come through the watching layer.
---

# twitch

This worker is a person's own Twitch account as functions, through an account connected with `connect`; the worker holds no token. It is also one service behind the `watching` layer: `watching::subscriptions::list` gives the channels the person follows (live now or not, paid for or not), and `watching::releases::list` gives what is live now and the videos those channels released since a moment (a past broadcast counts from when it ended). Reach for `watching::` when the question spans services ("what is new to watch?"), and for `twitch::` when it is about Twitch alone.

Every function takes `account`, the name of a connected Twitch account, and uses the default account without it. Channel and user ids are Twitch's digits; `twitch::channels::search` finds them.

## When to Use

- "Who is live right now?" — `twitch::streams::followed`.
- "What did a channel stream last week?" — `twitch::videos::list` with the channel's id, `type: "archive"` for past broadcasts.
- Finding a channel by name, or live channels by category — `twitch::channels::search`; its ids go into the other functions.
- "Am I subbed to this channel?" — `twitch::subscriptions::check`, one channel a call.
- "When does she stream next?" — `twitch::schedule::get`. "What is popular now?" — `twitch::categories::top`. "Change my bio" — `twitch::profile::set` (256 characters at most): anyone visiting the channel reads it, so it runs only on the person's approval of exactly that call, as chat does.
- "Say hi in their chat" — `twitch::chat::send` (256 characters at most); it writes to other people in the person's name, so it runs only on the person's approval of exactly that call, given when approval-gate holds it. The rules allowing it is not enough: without that approval it fails with `NeedsPersonApproval` and sends nothing; ask in a way the person can approve. `sent: false` with `dropped` means the channel's chat settings kept it out.
- "Block that user" — `twitch::blocks::set`; who is blocked: `twitch::blocks::list`. The name colour in chat: `twitch::chat-color::get`, and `twitch::chat-color::set` on the person's approval of exactly that call, since everyone in a chat they write in sees it. Which emotes the person can type: `twitch::emotes::list`.
- "Clip that" — `twitch::clips::create` on a live channel, on the same approval of exactly that call (else `NeedsPersonApproval`); hand the person `edit_url` to trim and title it. A channel's clips: `twitch::clips::list`.
- "What's new from the channels I follow?" — read it: `twitch::streams::followed` for who is live now, `watching::releases::list` with `since` for the videos that came out since a moment. A `too_many` problem counts channels whose older videos may be missing even after the last page.
- An automation should act when a followed channel goes live, or when its past broadcast is available: observe `twitch::on-live` or `twitch::on-past-broadcast` (below), never poll `twitch::streams::followed` or `watching::releases::list` for it.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

- These fail with `NotOffered`, naming the route that does them; the person does them on twitch.tv: following a channel or a category, the notification bell, reading chat, whispers, reporting, subscribing, gifting or a Prime sub, predictions, channel points, Bits, Turbo, charity, drops, Prime Gaming loot, a hype train, playing video, poll votes, extensions, moderating, running their own channel, and account settings. `## Functions` names each.
- `twitch::chat::send` and `twitch::clips::create` take `channel_login` with `channel_id`; a login that is not that channel's fails with `WrongChannel` and sends nothing.
- `twitch::subscriptions::check` answers `subscribed: "unknown"` for a sub product Twitch keeps out of its API; a sign-in without its scope fails with `SignInRequired` instead.
- Through the watching layer, VOD resume positions and the VODs watched fail with `NotOffered`: Twitch's site keeps them, its API never had them. Twitch has no watch-later list, watchlist or watched mark: those fail with `NotPossible`, and lists come back empty.
- Following, whispering, reporting, moderating, voting in a poll, changing the person's own channel or account settings, predicting, redeeming, cheering, subscribing, a Prime sub, buying Bits or Turbo, an extension and donating reach someone else in the person's name or spend what is theirs: each is marked for the person's approval of exactly that call, and each refuses with `NotOffered` before anything is asked.
- A write refuses a call with a field it does not take ("it takes no field …") and does nothing: correct the name and call again.

## Functions

- `twitch::streams::followed` — followed channels live now, most viewers first, with title, category and viewers. Pass `next_cursor` as `cursor` for the same account until null.
- `twitch::videos::list` — one channel's videos, newest first: past broadcasts, highlights, uploads. Pages with `cursor`.
- `twitch::channels::search` — channels by the start of their name, or live ones by category with `live_only`.
- `twitch::subscriptions::check` — whether the person pays for one channel, its tier, and whether it was a gift.
- `twitch::schedule::get` — a channel's streaming schedule, soonest first; empty for a channel that keeps none.
- `twitch::categories::top` — the categories most watched now.
- `twitch::profile::set` — the bio on the person's profile, on the person's approval of exactly that call.
- `twitch::chat::send` — write in a channel's chat as the person, or reply to one message.
- `twitch::clips::list` — a channel's clips, most viewed first, optionally in a time window or featured only.
- `twitch::clips::create` — clip the last seconds of a live channel; returns the clip's id and edit_url.
- `twitch::blocks::list`, `twitch::blocks::set` — who the person blocks; block or unblock a user.
- `twitch::chat-color::get`, `twitch::chat-color::set` — the colour of the person's name in chat.
- `twitch::emotes::list` — the emotes the person can use, everywhere or in one channel.
- `twitch::follows::set` — follow or unfollow a channel. `NotOffered`; its route is the web session.
- `twitch::chat::read` — a channel's chat as it is written. `NotOffered`; its route is EventSub on a WebSocket held open for the person.
- `twitch::whispers::send`, `twitch::whispers::list` — whisper someone, read whispers. `NotOffered`.
- `twitch::subscriptions::buy` — subscribe, or gift a sub; spends money. `NotOffered`.
- `twitch::predictions::get`, `twitch::predictions::predict` — a channel's prediction, and putting channel points on an outcome. `NotOffered`.
- `twitch::channel-points::get`, `twitch::channel-points::redeem` — the person's channel points in a channel, and spending them on a reward. `NotOffered`.
- `twitch::bits::cheer` — cheer in a channel's chat with Bits; spends them. `NotOffered`.
- `twitch::polls::vote` — vote in a channel's poll. `NotOffered`.
- `twitch::bits::get`, `twitch::bits::buy` — Bits held, and buying Bits (spends money). `NotOffered`.
- `twitch::turbo::buy` — buy Turbo; spends money. `NotOffered`.
- `twitch::subscriptions::prime` — spend the month's Prime sub on a channel. `NotOffered`.
- `twitch::charity::donate` — donate to a channel's charity; spends money. `NotOffered`.
- `twitch::drops::list`, `twitch::drops::claim` — drops, and claiming one. `NotOffered`.
- `twitch::prime-loot::list`, `twitch::prime-loot::claim` — Prime Gaming loot, which is Amazon's, and claiming it. `NotOffered`.
- `twitch::reports::send` — report a user, their stream or their chat. `NotOffered`.
- `twitch::notifications::set` — a followed channel's notification bell. `NotOffered`.
- `twitch::categories::follow` — follow or unfollow a category. `NotOffered`.
- `twitch::hype-train::get` — a channel's hype train. `NotOffered`.
- `twitch::videos::play` — play a stream or video; it plays in Twitch's player at its `url`. `NotOffered`.
- `twitch::moderation::act` — time out, ban or unban in a channel the person moderates. `NotOffered`.
- `twitch::channel::update` — the person's own channel's title and category. `NotOffered`.
- `twitch::extensions::use` — use a channel's extension. `NotOffered`.
- `twitch::account-settings::change` — display name, picture, banner, email, password, two-factor. `NotOffered`.
- `twitch::on-live` — the event raised when a followed channel goes live; observe it, never call it.
- `twitch::on-past-broadcast` — the event raised when a followed channel's past broadcast is available, its stream over; observe it, never call it.

## Observing events

`twitch::on-live` is called when a followed channel goes live, once per broadcast, and `twitch::on-past-broadcast` when a past broadcast is available: its stream ended and Twitch keeps it as a video. Both carry `event_id`, `account` (the account's label in connect, never the Twitch login or id) and `item` (in the watching layer's shape: `id`, `title`, `url`, `channel`, `live`, `published_at`; for a past broadcast `duration_seconds`, dated by when the stream ended). An event can come twice: act once per `event_id` (`twitch:<account>:live:<stream id>`, `twitch:<account>:past-broadcast:<video id>`). The first look raises nothing for what already exists.

Twitch cannot push to the engine, so the worker looks at the followed channels of the account `events_account` names every `events_poll_minutes` (5) while something observes: a go-live arrives within that time, a past broadcast about ten minutes after its stream ends (in case it still records). A stream that starts and ends between two looks comes only as a past broadcast. While nothing observes, nothing is looked at.

```ts
worker.registerFunction("myapp::on-stream", async ({ input }) => {
  await notify(`${input.item.channel?.name} is live: ${input.item.url}`);
  return null;
});
worker.observe({ function_id: "twitch::on-live" }, "myapp::on-stream");
```
