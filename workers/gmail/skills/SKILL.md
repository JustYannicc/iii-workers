---
name: signalbox-gmail
description: >-
  Reads a person's Gmail: finds messages by Gmail search or label and reads who sent them, the subject, the date and the first words. Use it when a person asks what is in their inbox, whether someone wrote, or an automation needs to look at their mail.
---

# signalbox-gmail

This worker reads Gmail. Each function acts in one Google account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

It needs `signalbox-connect` running on the same engine and a Google account with Gmail turned on.

## When to Use

- A person asks what is new or unread: `gmail::messages::list` with `query` `is:unread`, then `gmail::messages::get` for each id worth showing.
- A person asks whether someone wrote about something: a Gmail search such as `from:ada subject:invoice newer_than:7d`.
- A person names which of their Google accounts: pass it as `account`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries. If the reason says Gmail is not turned on, the link turns it on.

## Boundaries

- It only reads. It cannot send, archive, label or delete.
- `gmail::messages::get` gives the headers and Gmail's snippet, not the full body or attachments.
- A search is Gmail's own language, as typed in Gmail's search box.
- Lists come in pages: pass `next_page_token` back as `page_token` until it is null.

## Functions

- `gmail::messages::list` — message ids, newest first, matching a Gmail search or a label.
- `gmail::messages::get` — one message's sender, recipients, subject, date, labels and first words.
- `gmail::labels::list` — the account's labels, to search or filter by.
