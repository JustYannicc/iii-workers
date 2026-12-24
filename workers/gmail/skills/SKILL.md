---
name: gmail
description: >-
  A person's Gmail, everything they can do in Gmail itself: search every connected Google account, read messages, conversations and attachments, archive, label, star, snooze, report spam, block and unsubscribe, write drafts, replies and forwards from a send-as address, send them now or at a time, and manage filters, labels and settings. It reports new and changed mail as events. Use it when a person asks about their Gmail, wants something done in it, or wants something to happen when mail arrives.
---

# gmail

This worker is Gmail through its own API, plus routes of its own where the API stops short. Each function acts in a Google account a person connected by signing in through `connect`; the worker holds no token. A person can connect several Google accounts and name them, such as `personal` and `work`. Functions take that name as `account`; `gmail::messages::search` and `gmail::labels::list` without one ask every connected account and say which they could not ask in `missed`, the others use the default account.

Plain mail belongs to iii's stock `email` worker: sending a message now with no Gmail feature (`email::send`), reading a folder, new mail in a mailbox that is not Gmail (`email::on-new-mail`). Reach for this worker for anything Gmail has: its search, its new and changed mail, Gmail ids, labels and tabs, drafts, send-as, scheduled sends, snooze, filters and settings. Scheduled sends and snoozes need iii's `state` and `cron` workers on the engine.

## When to Use

- A person asks what is new, whether someone wrote, or about a subject: `gmail::messages::search` (`from:ada is:unread newer_than:7d`), then `gmail::messages::read` or `gmail::threads::read`.
- A person wants mail tidied: `gmail::messages::modify` or `gmail::threads::modify` (archive, read, star, important, a tab, not spam, trash, labels by name), `gmail::snoozed::create` to bring it back later.
- A person wants a reply, a forward or a new message written: `gmail::drafts::create` (`reply_to_message_id` with `reply_all`, or `forward_message_id`), then `gmail::drafts::send` once they agree.
- Something must go out at a time, or with a chance to take it back: `gmail::scheduled::create`; `gmail::scheduled::cancel` stops it.
- Mail is spam: `gmail::spam::report`, which asks the person, with `senders` for up to five.
- A sender is unwanted: `gmail::senders::block`, or `gmail::messages::unsubscribe` for a list.
- Something should happen when mail arrives, is read or is archived: observe `gmail::on-message-received` or `gmail::on-message-changed` ([Observing events](#observing-events)).
- A setting: vacation, signature (`gmail::send-as::update`), IMAP, POP, language, filters, S/MIME.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.
- A function fails with `NotOffered`: Google's API does not offer it, or this worker does not do it yet; tell the person to do it in Gmail and name the planned `route`.

## Boundaries

- `AsksFirst` means nothing was changed: call the function in `function_id`, which fails with `NeedsPersonApproval` until the person approves exactly that call. `NotWhatWasApproved`: read the mail again and ask with what it says now.
- An S/MIME certificate never goes in a call: the person gives the .p12 file, and its password if it has one, on the Connections page under the account; `gmail::send-as::smime::insert` uploads them (`key_has_password` when there is one), and connect forgets them after. A `RequestRefused` saying one is not given: ask the person to give it there.
- Mute, report phishing, templates, confidential mode, storage used, delegates, adding send-as or forwarding addresses, changing send-as addresses other than the account's own, turning forwarding on, display settings and permanent deletes refuse with `NotOffered`. Each already takes the input it will keep.
- Scheduled sends and snoozes do not appear in Gmail's own Scheduled and Snoozed folders; list them here. Blocks appear under Gmail's filters.
- `from` must be the account's own address or a verified send-as alias; `subject` on a reply starts a new conversation.
- A message may be as large as the worker's `maxMessageMegabytes` setting (10 unless changed; Gmail takes 25). Attachment bytes come back up to `maxAttachmentMegabytes`.
- Settings functions change by replacing: read first, send the whole set.
- Text is cut at the worker's `maxBodyChars` setting and says `truncated`.

## Functions

- `gmail::messages::search` — Gmail search across every connected account, newest first.
- `gmail::messages::list`, `gmail::threads::list` — message or conversation ids of one account by search or label.
- `gmail::messages::get`, `gmail::messages::read`, `gmail::messages::original` — a message's summary; its text and attachments; its raw source.
- `gmail::threads::read` — a whole conversation as text, oldest first.
- `gmail::attachments::get` — an attachment's bytes, and a text file's text.
- `gmail::messages::modify`, `gmail::threads::modify` — archive, read, star, important, tab, not spam, trash, labels.
- `gmail::spam::report` — report messages and conversations as spam; asks the person, since Google gets a copy.
- `gmail::labels::list`, `gmail::labels::create`, `gmail::labels::update`, `gmail::labels::delete` — labels with counts; make, rename, colour, delete.
- `gmail::drafts::create`, `gmail::drafts::update`, `gmail::drafts::get`, `gmail::drafts::list`, `gmail::drafts::send`, `gmail::drafts::delete` — drafts, replies and forwards; send one; `DraftNotFound` when it is gone.
- `gmail::scheduled::create`, `gmail::scheduled::list`, `gmail::scheduled::cancel` — send a draft at a time; see sends; stop a waiting one or dismiss a failed one.
- `gmail::snoozed::create`, `gmail::snoozed::list`, `gmail::snoozed::cancel` — snooze a conversation and bring it back.
- `gmail::senders::block`, `gmail::senders::blocked`, `gmail::senders::unblock`, `gmail::messages::unsubscribe` — block senders; leave a mailing list.
- `gmail::filters::list`, `gmail::filters::create`, `gmail::filters::delete` — filters for arriving mail, forwarding to a verified address included.
- `gmail::settings::vacation::get`, `gmail::settings::vacation::update` — the vacation responder.
- `gmail::settings::imap::get`, `gmail::settings::imap::update`, `gmail::settings::pop::get`, `gmail::settings::pop::update`, `gmail::settings::language::get`, `gmail::settings::language::update` — IMAP, POP, language.
- `gmail::settings::auto-forwarding::get`, `gmail::settings::forwarding-addresses::list`, `gmail::settings::forwarding-addresses::get` — forwarding, read only.
- `gmail::send-as::list`, `gmail::send-as::get`, `gmail::send-as::update` — send-as addresses; the account's own name, signature and default (other addresses refuse with `NotOffered`).
- `gmail::send-as::smime::list`, `gmail::send-as::smime::get`, `gmail::send-as::smime::insert`, `gmail::send-as::smime::delete`, `gmail::send-as::smime::set-default` — S/MIME certificates.
- `gmail::cse::identities::list`, `gmail::cse::identities::get`, `gmail::cse::identities::create`, `gmail::cse::identities::update`, `gmail::cse::identities::delete`, `gmail::cse::keypairs::list`, `gmail::cse::keypairs::get`, `gmail::cse::keypairs::create`, `gmail::cse::keypairs::enable`, `gmail::cse::keypairs::disable`, `gmail::cse::keypairs::obliterate` — client-side encryption.
- `gmail::profile::get`, `gmail::history::list` — message and conversation counts, and what changed since a point.
- `gmail::on-message-received`, `gmail::on-message-changed` — events: mail that arrived; mail read, archived, labelled or deleted.
- `gmail::watch::start`, `gmail::watch::stop` — change notices to a Google Cloud Pub/Sub topic.
- `gmail::messages::import`, `gmail::messages::insert` — put a raw message in without sending it.
- `gmail::threads::mute`, `gmail::messages::report-phishing`, `gmail::templates::list`, `gmail::templates::save`, `gmail::messages::send-confidential`, `gmail::settings::display::get`, `gmail::settings::display::update`, `gmail::settings::accounts::check-mail-from`, `gmail::profile::storage` — not offered by Gmail's API; refuse with `NotOffered` and the planned route.
- `gmail::settings::auto-forwarding::update`, `gmail::settings::forwarding-addresses::create`, `gmail::settings::forwarding-addresses::delete`, `gmail::send-as::create`, `gmail::send-as::delete`, `gmail::send-as::verify`, `gmail::settings::delegates::list`, `gmail::settings::delegates::create`, `gmail::settings::delegates::delete` — open only to an administrator's service account; refuse with `NotOffered`.
- `gmail::messages::delete-forever`, `gmail::trash::empty`, `gmail::spam::empty` — not built yet; refuse with `NotOffered`.

## Observing events

`gmail::on-message-received` is called once per message that arrives in a connected account, with `account`, `message_id`, `thread_id`, `at` (when it arrived; not always there), `place` (`inbox`, `spam`, `elsewhere`), `label_ids` and `event_id`. `gmail::on-message-changed` is called once per message `relabelled` (read, archived, starred, trashed: see `labels_added`, `labels_removed`) or `deleted` for good (`kind`). Neither holds a sender, subject or text: read those with `gmail::messages::get` or `gmail::messages::read`. They arrive up to `pollSeconds` (30) after the change and can come twice (act once per `event_id`); a subscriber that was away while others observed misses what they got, so search the mailbox after a long absence. Drafts and mail the person sent are not reported as received. Observe them rather than polling `gmail::messages::search` or `gmail::history::list`.

```ts
worker.registerFunction("triage::on-mail", async ({ input }) => {
  await triage(input.account, input.message_id);
  return null;
});
worker.observe(
  {
    function_id: "gmail::on-message-received",
    filters: { "input.place": { $eq: "inbox" } },
    capture: ["input"],
  },
  "triage::on-mail"
);
```
