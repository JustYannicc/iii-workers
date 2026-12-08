---
name: slack-user
description: >-
  Slack as the person who signed in, to search and read their messages, channels, threads and colleagues and to post or react in their name, for when a person asks what was said in Slack, who someone is there, or to reply for them.
---

# slack-user

This worker turns Slack into functions that act as one person. Each function uses a Slack account that a person connected by signing in through `signalbox-connect`: one account is that person in one workspace, so someone in two workspaces connects two, and gives each a name such as `work` and `personal`. Every function takes that name as `account`, and uses the default account when it is left out. The worker itself holds no token.

It sees what the person sees in Slack and nothing more: their channels, private channels and direct messages. It needs `signalbox-connect` running on the same engine and at least one connected Slack account.

## When to Use

- A person asks what was said about something: `slack-user::messages::search` with Slack's own search syntax, such as `release in:#eng during:december`.
- A person asks what happened in a channel or a direct message: `slack-user::conversations::list` to find its id, then `slack-user::messages::list`.
- A message has `reply_count` or `thread_ts`: read the thread with `slack-user::messages::replies`.
- A message names a person by id (`U0123ABCD`, or `<@U0123ABCD>` in its text): `slack-user::users::get`. To find someone by email address: `slack-user::users::find`.
- A person asks to reply, post or react for them: `slack-user::messages::post` or `slack-user::reactions::add`. Both appear under the person's own name, so show them the text and where it goes first.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can sign in.
- A function fails with `SlackRefused`: its `error` is Slack's code. `not_in_channel` and `channel_not_found` mean the person is not in that conversation; `missing_scope` names the permission the sign-in lacks.

## Boundaries

- It acts as the person, never as a bot. Answering @mentions with an agent is iii's stock `slack` worker, a different worker with a bot token of its own.
- Telling the person something is not a Slack post to themselves; use whatever the engine offers for notices.
- It cannot download files, upload, edit or delete messages, or manage channels and people.
- Lists come in pages: pass `next_cursor` back as `cursor` until it is null. Search pages by `page` instead.
- Slack limits how often each method may be called; a refusal with status 429 means wait and ask again. For some apps Slack allows reading a conversation or a thread only once a minute, 15 messages at a time: prefer `slack-user::messages::search` to paging through history.

## Functions

- `slack-user::messages::search` — messages the person can see, matching a Slack search.
- `slack-user::messages::list` — one conversation's messages, newest first, without thread replies.
- `slack-user::messages::replies` — one thread: its first message and the replies.
- `slack-user::messages::post` — post as the person, in a conversation or a thread.
- `slack-user::messages::permalink` — the address that opens one message in Slack.
- `slack-user::reactions::add` — react to a message with an emoji as the person.
- `slack-user::conversations::list` — the person's channels and direct messages, or every public channel.
- `slack-user::conversations::get` — one conversation's name, topic and kind.
- `slack-user::users::get`, `slack-user::users::list`, `slack-user::users::find` — people of the workspace, by id, all of them, or by email address.
