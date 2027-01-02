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
- A person wants a mail or an answer sent: `gmail::messages::send` with `from` (`gmail::send-as::list` has the addresses), `to`, `subject` and the whole `body`, in one call; asks the person, who reads all of it there. For an answer give `reply_to_message_id`, the subject with one `Re: `, as `from` the address of theirs the mail came to, and as `to` everyone in `reply_to` of `gmail::messages::read`, or its `from` where that is null or only the person, or its `to` where they wrote that mail themself; with `reply_to_unknown` the answer may belong to another address than `from`, so have the person check it in Gmail first; the others on it go in `cc` when everyone should get the answer. Write the text to the end, closing included: the person cannot change it, only say no.
- The mail has files or formatting, is a forward, or the person wants to see or change it in Gmail first: `gmail::drafts::create` (`reply_to_message_id` with `reply_all`, or `forward_message_id`), then `gmail::drafts::get`, and `gmail::drafts::send` with its `id` and everything in `sendable`; asks the person, who has to allow it where the whole call is shown (`not_shown_in_full` means they did not).
- Something must go out at a time, or with a chance to take it back: `gmail::scheduled::create`, with the same whole `sendable`, the account, draft id and send time. The person must see the whole call here too. `gmail::scheduled::cancel` stops it.
- Mail is spam: `gmail::spam::report`, which asks the person, with `senders` for up to five.
- A sender is unwanted: `gmail::senders::block`, which asks the person, or for a list `gmail::messages::how-to-unsubscribe`, then `gmail::messages::unsubscribe` with its `mail`.
- Something should happen when mail arrives, is read or is archived: observe `gmail::on-message-received` or `gmail::on-message-changed` ([Observing events](#observing-events)).
- A setting: vacation, signature (`gmail::send-as::update`), IMAP, POP, language, filters, S/MIME.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.
- A function fails with `NotOffered`: Google's API does not offer it, or this worker does not do it yet; tell the person to do it in Gmail and name the planned `route`.

## Boundaries

- `AsksFirst` means nothing was changed: call the function in `function_id`, which fails with `NeedsPersonApproval` until the person approves exactly that call. `NotWhatWasApproved`: read the thing again and ask with what it says now. To delete a draft, give its `id` and everything in `deletable`; for a label, S/MIME certificate or key pair, what its list or get says of it beside the id.
- Use label names when a call asks the person. A send can show totals in its summary. Scheduling requires room for all recipients. `FieldNotTaken` names a field the function does not take.
- A draft changed after it was scheduled is not sent; the send is listed as `changed` and the person is told: schedule it again. One `failed` with `may_have_gone_out` is never sent again: look whether the mail is under Sent before anything else.
- A mail with any style, colour, table or picture is `formatted`: its line tells the person to open the draft in Gmail before they approve, so say that too. Plain paragraphs, lists and links are shown as they are. `links_to` names every place its links lead to.
- For sending or scheduling, pass `sendable.text` whole. The summary may show only the beginning or leave the text out. Never substitute `message.text`.
- When `sendable` is null, the person sends that draft in Gmail. Check `not_sendable`. With `text_too_long` the text exceeds 50,000 characters. `HasHiddenParts` and `has_hidden_parts`: the HTML has comments, templates or other parts only some mail programs show; write it without them.
- Changing messages or conversations takes at most 100 per call. Ids in `not_changed` need another call; those in `unknown` may have changed: read them first. Drafts take no labels (`OnlyDrafts`).
- A change hands back what it replaced as `before` once Gmail confirms it; give it back to undo it. After a lost answer, a redirect or a 5xx it may have been made, and a mail may have gone out: look before trying again, for a mail under Sent.
- An S/MIME certificate never goes in a call: the person gives the .p12 file, and its password if it has one, on the Connections page under the account; `gmail::send-as::smime::insert` uploads them (`key_has_password` when there is one), and connect forgets them after. A `RequestRefused` saying one is not given: ask the person to give it there.
- Mute, report phishing, templates, confidential mode, storage used, delegates, adding send-as or forwarding addresses, changing send-as addresses other than the account's own, turning forwarding on, display settings and permanent deletes refuse with `NotOffered`. Each already takes the input it will keep.
- Scheduled sends and snoozes do not appear in Gmail's own Scheduled and Snoozed folders; list them here. Blocks appear under Gmail's filters.
- `gmail::drafts::update` changes only what is given: recipients, files, conversation and the rest stay. `attachments` and address lists, given, are all of theirs; a new text without the signature, quoted or forwarded mail, links or pictures the draft has fails with `FormattingGoes`, naming them, and so does `body` alone where the draft has bold words, lists and the like: change the `html` `gmail::drafts::get` gives, or its text where there is none, and give it whole, or use `gmail::drafts::update-any` when the person wants that gone. `NotKept` names what to give too; nothing was changed.
- A change that takes a file or a picture out of a draft fails with `AsksFirst`: `goes` says which of `files` in `gmail::drafts::get`. Give `gmail::drafts::update-any` the same change, their names as `files_gone`, those with `in_text` as `pictures_gone` instead, `message_id` and `subject_now`. For what a new text leaves out it takes `drop_formatting: true` too, `goes` of `FormattingGoes` as `formatting_gone`, and the files its `files` names.
- `from` must be the account's own address or a verified send-as alias; `subject` on a reply starts a new conversation. An entry of `to`, `cc` or `bcc` names one person. `InvalidMessage` on a reply names a header of the mail answered that cannot be read for sure: read it with `gmail::messages::original` and give `to` or `cc`.
- A message may be as large as the worker's `maxMessageMegabytes` setting (10 unless changed; Gmail takes 25). Attachment bytes come back up to `maxAttachmentMegabytes`.
- Vacation, IMAP and POP change only what is given. Those that ask (`vacation::update` and the `update-any` of IMAP and POP) also take `now`, the setting as its `::get` gives it. A vacation time given as null is taken away. In `update` of IMAP and POP `FieldNotKnown` names a field Gmail does not say, to be given too.
- Before editing, check `truncated` and `html_left_out`. A draft's `message.text` can be cut before `maxBodyChars` to fit the answer or after 500 characters when it repeats `sendable.text`.

## Functions

- `gmail::messages::search` — Gmail search across every connected account, newest first.
- `gmail::messages::list`, `gmail::threads::list` — message or conversation ids of one account by search or label.
- `gmail::messages::get`, `gmail::messages::read`, `gmail::messages::original` — a message's summary; its text and attachments; its raw source.
- `gmail::threads::read` — a whole conversation as text, oldest first.
- `gmail::thread::watch` — follow replies to one conversation. Observe `gmail::thread::on-event` first. Use `gmail::thread::watch-status` to check or `gmail::thread::unwatch` to stop.
- `gmail::attachments::get` — an attachment's bytes, and a text file's text.
- `gmail::messages::modify`, `gmail::threads::modify` — archive, read, star, important, tab, not spam, trash, labels.
- `gmail::spam::report` — report messages and conversations as spam; asks the person, since Google gets a copy.
- `gmail::labels::list`, `gmail::labels::create`, `gmail::labels::update`, `gmail::labels::delete` — labels with counts; make, rename, colour, delete (asks).
- `gmail::drafts::create`, `gmail::drafts::update`, `gmail::drafts::update-any`, `gmail::drafts::get`, `gmail::drafts::list`, `gmail::drafts::send`, `gmail::drafts::delete` — drafts, replies and forwards; send or delete one, or take files or formatting out of it (all three ask); `DraftNotFound` when it is gone.
- `gmail::messages::send` — send a mail or an answer of plain text in one call (asks).
- `gmail::scheduled::create`, `gmail::scheduled::list`, `gmail::scheduled::cancel` — send a draft at a time (asks); see sends; stop a waiting one or dismiss a failed one.
- `gmail::on-scheduled-not-sent` — event: a scheduled mail did not go out; see Observing events.
- `gmail::snoozed::create`, `gmail::snoozed::list`, `gmail::snoozed::cancel` — snooze a conversation and bring it back.
- `gmail::senders::block`, `gmail::senders::blocked`, `gmail::senders::unblock` — block senders (asks), see and unblock them.
- `gmail::messages::how-to-unsubscribe`, `gmail::messages::unsubscribe` — how to leave a mailing list; send the mail it takes (asks).
- `gmail::filters::list`, `gmail::filters::create`, `gmail::filters::delete` — filters that sort arriving mail.
- `gmail::filters::create-any`, `gmail::filters::delete-forwarding` — add one that forwards, bins or marks as Spam; delete one that forwards (both ask).
- `gmail::settings::vacation::get`, `gmail::settings::vacation::update`, `gmail::settings::vacation::turn-off` — the vacation responder; changing it asks, turning it off does not.
- `gmail::settings::imap::get`, `gmail::settings::imap::update`, `gmail::settings::pop::get`, `gmail::settings::pop::update`, `gmail::settings::language::get`, `gmail::settings::language::update` — IMAP, POP, language.
- `gmail::settings::imap::update-any`, `gmail::settings::pop::update-any` — settings that delete or bin mail later (both ask).
- `gmail::settings::auto-forwarding::get`, `gmail::settings::forwarding-addresses::list`, `gmail::settings::forwarding-addresses::get` — forwarding, read only.
- `gmail::send-as::list`, `gmail::send-as::get`, `gmail::send-as::update` — send-as addresses; the account's own name, signature and default (asks; other addresses refuse with `NotOffered`).
- `gmail::send-as::smime::list`, `gmail::send-as::smime::get`, `gmail::send-as::smime::insert`, `gmail::send-as::smime::delete`, `gmail::send-as::smime::set-default` — S/MIME certificates; deleting one asks.
- `gmail::cse::identities::list`, `gmail::cse::identities::get`, `gmail::cse::identities::create`, `gmail::cse::identities::update`, `gmail::cse::identities::delete`, `gmail::cse::keypairs::list`, `gmail::cse::keypairs::get`, `gmail::cse::keypairs::create`, `gmail::cse::keypairs::enable`, `gmail::cse::keypairs::disable`, `gmail::cse::keypairs::obliterate` — client-side encryption; pointing an address at a key pair and destroying one ask.
- `gmail::profile::get`, `gmail::history::list` — message and conversation counts, and what changed since a point.
- `gmail::on-message-received`, `gmail::on-message-changed` — events: mail that arrived; mail read, archived, labelled or deleted.
- `gmail::watch::start`, `gmail::watch::stop` — change notices to a Google Cloud Pub/Sub topic; starting asks.
- `gmail::messages::import`, `gmail::messages::insert` — put a raw message in without sending it; import, where filters may act on it, asks.
- `gmail::threads::mute`, `gmail::messages::report-phishing`, `gmail::templates::list`, `gmail::templates::save`, `gmail::messages::send-confidential`, `gmail::settings::display::get`, `gmail::settings::display::update`, `gmail::profile::storage` — not offered by Gmail's API; refuse with `NotOffered` and the planned route.
- `gmail::settings::accounts::check-mail-from` — refuses with `NotOffered` and no planned route: Gmail takes no new mailboxes to fetch from. The other provider can forward its mail.
- `gmail::settings::auto-forwarding::update`, `gmail::settings::forwarding-addresses::create`, `gmail::settings::forwarding-addresses::delete`, `gmail::send-as::create`, `gmail::send-as::delete`, `gmail::send-as::verify`, `gmail::settings::delegates::list`, `gmail::settings::delegates::create`, `gmail::settings::delegates::delete` — open only to an administrator's service account; refuse with `NotOffered`.
- `gmail::messages::delete-forever`, `gmail::trash::empty`, `gmail::spam::empty` — not built yet; refuse with `NotOffered`.

## Observing events

For “tell me when they answer”, observe `gmail::thread::on-event` filtered on `input.watch_id` first. Call `gmail::thread::watch` with the same unique `watch_id`, `thing: { account, thread_id }` and `expires_at` with offset, at most 30 days ahead. Tell the person once per item’s `event_id`. For `answered`, somebody else replied. For `gone`, Gmail no longer shows the conversation. Check `final_event` and `stopped_because` even without items. Use `gmail::thread::watch-status` or `gmail::thread::unwatch` with `watch_id` to check or stop. Read the conversation separately with `gmail::threads::read` only when needed.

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

`gmail::on-scheduled-not-sent` is called when a scheduled mail did not go out, with `account`, `draft_id`, `send_at`, `reason` and `may_have_gone_out`, never what the mail says. It can come twice: `event_id` is the same then.
