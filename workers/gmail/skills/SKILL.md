---
name: gmail
description: >-
  A person's Gmail in Gmail's own terms: search every connected Google account with Gmail's search language, read messages and conversations as text, archive, star, label or trash them, write drafts and replies from a send-as address and send them, and manage filters. Use it when a person asks about their Gmail, or an automation sorts mail or sends a prepared draft.
---

# gmail

This worker is Gmail through its own API. Each function acts in a Google account a person connected by signing in through `signalbox-connect`; the worker holds no token. A person can connect several Google accounts and name them, such as `personal` and `work`. Functions take that name as `account`; `gmail::messages::search` and `gmail::labels::list` without one ask every connected account and say which they could not ask in `missed`, the others use the default account.

Plain mail belongs to iii's stock `email` worker: sending a message now (`email::send`), reading a folder, and reacting to new mail (`email::on-new-mail`). Reach for this worker for what only Gmail has: its search language, messages and conversations by Gmail id, labels, drafts, send-as aliases, replies kept in their conversation, and filters. It needs `signalbox-connect` on the same engine and a Google account with Gmail turned on.

## When to Use

- A person asks what is new, whether someone wrote, or about a subject: `gmail::messages::search` with a Gmail search such as `from:ada is:unread newer_than:7d`, then `gmail::messages::read` or `gmail::threads::read` for what is worth reading in full.
- A person wants mail tidied: archive, mark read, star, trash or label with `gmail::messages::modify` or `gmail::threads::modify`; labels by name work.
- A person wants a reply or a message written for them to check: `gmail::drafts::create` (with `reply_to_message_id`, and `reply_all` for everyone), then `gmail::drafts::send` once they agree.
- Something must go out later: keep a draft now and call `gmail::drafts::send` at the time. `DraftNotFound` then means the person already sent or deleted it.
- A person wants arriving mail sorted from now on: `gmail::filters::create`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.

## Boundaries

- Sending a message straight away is `email::send`; here sending goes through a draft.
- There is no scheduled send in Gmail's API; waiting until a time is an automation's job.
- It never deletes a message for good: trash empties itself after 30 days. Drafts and filters it deletes are gone.
- Attachments come back as text only when they are text; other files, and drafts over 5 MiB encoded, wait until connect carries bytes.
- `from` on a draft must be the account's own address or a verified send-as alias.
- Text is cut at the worker's `maxBodyChars` setting and says `truncated`.
- Filters it creates label, archive, mark read or star; forwarding is set in Gmail.
- Gmail's settings beyond filters (vacation, IMAP, delegates, forwarding addresses) are not here.

## Functions

- `gmail::messages::search` — Gmail search across every connected account, newest first, each message with its account.
- `gmail::messages::list` — message ids of one account by search or label, page by page.
- `gmail::messages::get` — one message's sender, recipients, subject, date, labels and first words.
- `gmail::messages::read` — one message as text, with its attachments listed.
- `gmail::threads::read` — a whole conversation as text, oldest first.
- `gmail::attachments::get` — a text attachment's text.
- `gmail::messages::modify` — archive, read or unread, star, trash or label messages.
- `gmail::threads::modify` — the same for whole conversations.
- `gmail::labels::list` — the labels of every account, with counts when asked.
- `gmail::drafts::create` — a draft: new, or a reply kept in its conversation.
- `gmail::drafts::list` — drafts with their recipients and subject.
- `gmail::drafts::send` — send a draft as it is.
- `gmail::drafts::delete` — delete a draft.
- `gmail::filters::list` — the account's filters.
- `gmail::filters::create` — a filter for arriving mail.
- `gmail::filters::delete` — delete a filter.
