---
name: patreon
description: >-
  A patron's Patreon memberships: which creators they support, at which tier, what they pay and when, and those creators' campaigns, with an event when a membership starts, ends, changes or is about to lapse. Use it when a person asks whom they support on Patreon, what it costs, or when the next charge is; for what they follow across every watching service use watching::subscriptions::list, which Patreon sits behind.
---

# patreon

This worker reads Patreon as a patron sees it, through Patreon's API v2 and a sign-in a person makes once through `connect`; the worker itself holds no token. It also sits behind the `watching` layer: `watching::subscriptions::list` includes the person's Patreon memberships with every other watching service.

Patreon's API gives a patron's sign-in their memberships and the creators' campaigns, nothing more. Every other function here fails with `NotOffered`, naming the route that reads patreon.com's own pages as the person: posts, comments, direct messages, community chats, purchases, notifications, finding creators, the Library, where playback stopped, and every write in the person's name. Patreon has no watched mark for a post at all: that one fails with `NotPossible`.

## When to Use

- A person asks whom they support on Patreon, at which tier, or what it costs them: `patreon::memberships::list`.
- A person asks about one creator's page: what they make, whether they offer a podcast feed (`has_rss`): `patreon::campaigns::list`.
- A person asks what is new, or to read comments, messages, chats, purchases or notifications, or to find a creator: the function refuses; say so, and give the campaign's `url` to open on patreon.com.
- A person asks to join, change tier, leave or cancel, pay, buy, give a membership, choose a payment method, comment, edit or delete a comment, like, message, post in a chat, block someone or change notification settings: the function refuses; give the campaign's `pledge_url` or `url`.
- Something should happen when a membership ends or is about to lapse: observe `patreon::on-membership`.
- A person has more than one Patreon account and names which: pass it as `account`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.

## Boundaries

- It reads only. Every write in the person's name that spends money, ends what they paid for, or reaches another person is one class: the rules hold it, and it goes ahead only on that person's recorded allow for exactly its arguments, used once. A held call, a standing rule or a permissive mode is not that allow, and these writes refuse whatever the rules answer.
- It sees the person as a patron, never as a creator: no campaign of their own, no members, no earnings.
- Amounts are cents in the campaign's `currency`, which each membership's `campaign` names; a tier's `amount_cents` is in US cents, as Patreon gives it.
- `tiers` is left out of a membership when Patreon was not asked for tiers, or timed out on them; it is not the same as an empty list.
- A membership or campaign whose creator's page Patreon no longer gives (a creator who left) is left out.
- It cannot connect an account. A person signs in on connect's page.

## Functions

- `patreon::memberships::list` — every membership, with its campaign, tiers, status (`active_patron`, `declined_patron`, `former_patron`, or null for one that never paid), amounts and charge dates; `status` keeps only some states.
- `patreon::campaigns::list` — the campaigns of the creators the person is or was a member of, in full.
- `patreon::memberships::check` — looks at the memberships now and raises `patreon::on-membership` for each change; it runs by itself every `poll_minutes`.
- `patreon::posts::list` — a creator's posts by `campaign_id`; fails with `NotOffered`.
- `patreon::posts::check` — looks for new posts and raises `patreon::on-post`; fails with `NotOffered`.
- `patreon::comments::list` — the comments under a post; fails with `NotOffered`.
- `patreon::messages::list` — direct messages with creators; fails with `NotOffered`.
- `patreon::chats::list` — messages in creators' community chats; fails with `NotOffered`.
- `patreon::purchases::list` — what the person bought in creators' shops; fails with `NotOffered`.
- `patreon::notifications::list` — the person's notifications; fails with `NotOffered`.
- `patreon::creators::search` — creators matching words; fails with `NotOffered`.
- `patreon::memberships::create` — join a creator at a tier; spends money; fails with `NotOffered`.
- `patreon::memberships::update` — change a membership's tier or amount; spends money; fails with `NotOffered`.
- `patreon::memberships::delete` — end a membership: cancel a paid one or leave a free one; fails with `NotOffered`.
- `patreon::payments::create` — pay what a membership owes now; spends money; fails with `NotOffered`.
- `patreon::purchases::create` — buy from a creator's shop; spends money; fails with `NotOffered`.
- `patreon::gifts::create` — give someone a membership; spends money; fails with `NotOffered`.
- `patreon::payment-methods::list` — the person's saved payment methods, without their numbers; fails with `NotOffered`.
- `patreon::payment-methods::update` — choose which saved payment method pays; fails with `NotOffered`.
- `patreon::notification-settings::get`, `patreon::notification-settings::update` — how the person hears from Patreon; fail with `NotOffered`.
- `patreon::comments::create` — comment under a post in the person's name; fails with `NotOffered`.
- `patreon::comments::update`, `patreon::comments::delete` — edit or delete the person's own comment; fail with `NotOffered`.
- `patreon::likes::set` — like a post or a comment, or take the like back; fails with `NotOffered`.
- `patreon::messages::send` — send a creator a direct message; fails with `NotOffered`.
- `patreon::chats::send` — post in a creator's community chat; fails with `NotOffered`.
- `patreon::blocks::list`, `patreon::blocks::create`, `patreon::blocks::delete` — whom the person blocked, block, unblock; fail with `NotOffered`.
- `patreon::on-membership` — event: a membership started, ended, changed, or is lapsing.
- `patreon::on-post` — event: a new post from a creator the person supports; raised by `patreon::posts::check`, which refuses, so it is not raised.

## Observing events

`patreon::on-membership` carries `change` (`started`, `ended`, `changed`, `lapsing`), `membership_id`, the `membership` as `patreon::memberships::list` gives it (left out for one Patreon no longer lists, or that the look raising the event could not read), `changed` (`status`, `tier`, `amount`) for a change, and `event_id`. `lapsing` comes within `lapse_days` of a membership's end, when it is cancelled or after a declined payment, once for each lapse. Without a connected account nothing looks. `patreon::on-post` carries the `campaign`, the `post` and `event_id`; nothing raises it, since `patreon::posts::check` refuses.

Content events (`patreon::on-membership`, and `patreon::on-post` when it is raised) are raised at least once, each carrying an `event_id` that is stable for that thing, such as `patreon:<account>:membership:<membership id>:<change>:<epoch>.<counter>`. Subscribers deduplicate on it. The counter only grows, advanced with the record, so each occurrence of a change has its own id. The first look for an account raises nothing; after that a look reserves its events, raises them, and records which reached the engine. A copy raises one event at most `raise_attempts` times (5), then reports it as `gave_up`.

```ts
import { Effect } from "effect";
import { observe } from "iii-effect";

// onLapse is your own contract (myapp::on-patreon-lapse, input MembershipEvent from patreon/contracts).
export const watchLapses = Effect.gen(function* () {
  yield* observe(
    {
      filters: { "input.change": { $eq: "lapsing" } },
      function_id: "patreon::on-membership",
    },
    onLapse
  );
});
```
