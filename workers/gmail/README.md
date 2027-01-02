# gmail

A person's Gmail as functions on the engine: everything a person does in Gmail itself, from searching every connected account at once to snoozing, scheduling a send, blocking a sender and changing the vacation responder. Where Google's API offers it, a function calls it; where it does not, the worker takes another route behind a function of the same kind, or the function refuses with `NotOffered`, naming what is missing and the route planned for it, so no gap is silent. Any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) serves it; the worker holds no token.

Gmail is a service of the Google suite. One Google sign-in serves Gmail, [Google Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds.

## Install

```sh
iii call compose::add worker=gmail worker=connect
```

## Quickstart

With a Google account connected and Gmail turned on for it (see Configuration):

```sh
iii call gmail::messages::search query='is:unread newer_than:2d' limit=5
# { "messages": [ { "account": "work", "id": "…", "thread_id": "…", "from": "Ada <ada@example.com>", "to": "…",
#   "subject": "Plants", "date": "…", "received_at": "2026-12-08T09:12:00.000Z", "label_ids": ["INBOX", "UNREAD"],
#   "snippet": "…" } ], "missed": [] }

iii call gmail::messages::read account=work id=<id>
# { "id": "…", "thread_id": "…", "from": "…", "to": "…", "cc": null, "subject": "Plants", "date": "…", "received_at": "…",
#   "label_ids": [ … ], "snippet": "…", "text": "Hi,\n…", "truncated": false,
#   "attachments": [ { "filename": "plan.pdf", "mime_type": "application/pdf", "size": 48213, "attachment_id": "…", "part_id": "1" } ] }
```

## Configuration

| Setting | Default | For |
| --- | --- | --- |
| `maxBodyChars` | 20000 | Maximum characters returned for a message, text attachment or Show original. A cut sets `truncated`. Draft approval always uses the whole `sendable.text` |
| `maxAttachmentMegabytes` | 10 | The largest attachment, in MiB, whose bytes `gmail::attachments::get` returns; a larger one answers its size and, for a text file, its text. The bytes cross the engine as base64, a third larger |
| `maxMessageMegabytes` | 10 | The largest message a draft, import or insert may be, in MB; Gmail takes up to 25. Raise it only where the uplink to Google is fast, since a message has to go out within connect's 30-second call |
| `keepFinishedDays` | 30 | How long a finished scheduled send or snooze stays in the lists before the worker deletes what it kept of it. A mail that did not go out stays until a notice reached the person, or for the month in which they are told again and again; a failed snooze stays until it is cancelled |
| `searchLimit` | 20 | Messages a search returns from each account when the caller gives no `limit` |
| `pollSeconds` | 30 | Seconds between two looks at a mailbox while something observes its [events](#events) |
| `eventAccounts` | empty | The accounts whose mail is reported, by their names on the Connections page; empty for every connected Gmail account |
| `dueLimit` | 1000 | Events of one mailbox that may wait to be sent before its looks are held |
| `eventAttempts` | 5 | Tries an event may have when it is uncertain whether it was sent, before it is passed over |

Change them with `configuration::set` on the entry `default-gmail` in the default Compose namespace (`gmail` when started directly).

### Connect an account

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) and turns on the Gmail API in its Google Cloud project. Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has the services to ask for ticked. If Gmail is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"gmail","account":"work"}'   # the link to open
```

Gmail asks Google for two scopes, besides who signed in:

| Scope | For |
| --- | --- |
| `https://mail.google.com/` | Reading, labels, trash, drafts and sending them, history, import and insert, watch. It is Gmail's widest scope, which also allows deleting for good and Gmail's IMAP and SMTP: asked for from the start, so nobody signs in again when a function needs it |
| `https://www.googleapis.com/auth/gmail.settings.basic` | Filters, and the IMAP, POP, language, vacation, send-as, S/MIME and client-side encryption settings |

An account connected before with a narrower scope (`gmail.modify`, `gmail.readonly`) keeps what that scope allows until it signs in again.

## Gmail and the `email` worker

iii's stock [`email`](https://github.com/iii-hq/workers/tree/main/email) worker is the layer for mail: a worker that wants to send a message, list a folder or react to new mail uses `email::send`, `email::list`, `email::get` and `email::on-new-mail`, whatever the mailbox. This worker does not repeat those under a Gmail name; it carries everything Gmail has that the layer has no place for:

| Goes to `email` | Is Gmail's, here |
| --- | --- |
| Sending a message now (`email::send`) | Gmail's search language, across every connected account at once |
| Listing and reading a folder by IMAP uid | Reading a message or a conversation by its Gmail id, as a search answers it |
| Flags and moving between folders | Labels, tabs, importance, spam, trash, snooze, mute, blocking, unsubscribing |
| New mail in any mailbox over IMAP (`email::on-new-mail`) | New and changed mail of the Gmail accounts connect signed in ([events](#events)), with Gmail's ids and labels; drafts, replies kept in their conversation, forwards, send-as, scheduled sends; Gmail's settings |

A Gmail account becomes an `email` account on Gmail's own IMAP and SMTP servers (`imap.gmail.com:993`, `smtp.gmail.com:587`). Today that is an [app password](https://support.google.com/accounts/answer/185833) in `email`'s configuration, beside the sign-in connect holds. With connect, the same sign-in will serve both once two things exist, neither of which does yet:

- `email` logs in with an OAuth access token (`AUTHENTICATE XOAUTH2` for IMAP, `XOAUTH2` for SMTP), taking `{ type: "oauth", username, access_token, expires_at? }` (`oauth2` is accepted too) from `auth::get_token` under `email::<account>`: offered upstream as [iii-hq/workers#2112](https://github.com/iii-hq/workers/pull/2112), see `docs/upstream.md`.
- connect answers that call with a fresh access token for the Google account, with the scope `https://mail.google.com/` that Gmail's IMAP and SMTP require, which every new sign-in asks for.

## What a person does in Gmail, and how

Every row is something a person can do or see in Gmail on the web or the phone. **API**: a function calls Google's Gmail API. **Another route**: built (the function works) or planned (the function refuses with `NotOffered` and names the route). **Not possible**: nothing a function could do.

| Capability (57) | Through the API (40) | Through another route (18: 4 built, 14 planned) | Not possible (3) |
| --- | --- | --- | --- |
| **Mail** |  |  |  |
| List the inbox, a label, a search | `gmail::messages::list`, `gmail::threads::list` |  |  |
| Search with Gmail's operators, every account at once | `gmail::messages::search` |  |  |
| Open a message: text, headers, attachments | `gmail::messages::read`, `gmail::messages::get` |  |  |
| Open a conversation | `gmail::threads::read` |  |  |
| Open or download an attachment | `gmail::attachments::get` (bytes up to `maxAttachmentMegabytes`) |  |  |
| Show original | `gmail::messages::original` (as UTF-8 text) |  |  |
| See labels and unread counts | `gmail::labels::list` |  |  |
| Print |  |  | Printing is the browser's own; the text is `gmail::messages::read` |
| Translate a message |  |  | Gmail's Translate is Google Translate inside the page; the text is `gmail::messages::read` |
| **Writing** |  |  |  |
| Compose and send | `gmail::messages::send` (**asks**; or `email::send`); with files or formatting `gmail::drafts::create` + `gmail::drafts::send` (**asks**) |  |  |
| Reply, reply all | `gmail::messages::send` (`reply_to_message_id`; **asks**), or `gmail::drafts::create` (`reply_to_message_id`, `reply_all`) |  |  |
| Forward, with its files | `gmail::drafts::create` (`forward_message_id`) |  |  |
| Send from another address | `gmail::drafts::create` (`from`) |  |  |
| Attach files, up to Gmail's 25 MB | `gmail::drafts::create` (`attachments`; over 5 MiB by Gmail's upload endpoint; up to the `maxMessageMegabytes` setting) |  |  |
| Rich text | `gmail::drafts::create` (`html`) |  |  |
| Save, edit, open, delete drafts | `gmail::drafts::create`, `::update`, `::get`, `::list`; `::update-any` where a file or picture goes, `::delete` (both **ask**) |  |  |
| Schedule send, see and cancel scheduled mail |  | built: `gmail::scheduled::create` (**asks**), `::list`, `::cancel` (durable wait, then the draft is sent) |  |
| Undo send |  | built: `gmail::scheduled::create` a few seconds ahead, `gmail::scheduled::cancel` within them |  |
| Confidential mode |  | planned: `gmail::messages::send-confidential` (browser) |  |
| Templates |  | planned: `gmail::templates::list`, `gmail::templates::save` (browser) |  |
| **Organising** |  |  |  |
| Archive, move to inbox | `gmail::messages::modify`, `gmail::threads::modify` (`archive`) |  |  |
| Mark read or unread | `… ::modify` (`read`) |  |  |
| Star | `… ::modify` (`starred`); Gmail's other star kinds are display settings |  |  |
| Mark important or not | `… ::modify` (`important`) |  |  |
| Move to a tab | `… ::modify` (`category`) |  |  |
| Label, move to a label | `… ::modify` (`add_labels`, `remove_labels`, by id or name) |  |  |
| Delete, restore from trash | `… ::modify` (`trash`) |  |  |
| Report spam | `gmail::spam::report` (**asks**) |  |  |
| Not spam | `… ::modify` (`spam: false`) |  |  |
| Select all that match and act | `gmail::messages::search` or `::list`, then `gmail::messages::modify` |  |  |
| Delete forever, empty trash, empty spam |  | planned: `gmail::messages::delete-forever`, `gmail::trash::empty`, `gmail::spam::empty` (not built yet) |  |
| Report phishing |  | planned: `gmail::messages::report-phishing` (browser) |  |
| Mute a conversation |  | planned: `gmail::threads::mute` (browser) |  |
| Snooze, unsnooze, see snoozed |  | built: `gmail::snoozed::create`, `::cancel`, `::list` (archive, durable wait, back unread) |  |
| Block, unblock a sender |  | built: `gmail::senders::block` (**asks**), `::unblock`, `::blocked` (a filter to Spam) |  |
| Unsubscribe | `gmail::messages::how-to-unsubscribe`, then `gmail::messages::unsubscribe` (List-Unsubscribe by email; **asks**) | planned for web-only lists: `gmail::messages::how-to-unsubscribe` answers the link; following it needs iii's http or browser worker |  |
| **Labels and filters** |  |  |  |
| Create, rename, colour, nest, show or hide a label | `gmail::labels::create`, `gmail::labels::update` |  |  |
| Delete a label | `gmail::labels::delete` (**asks**) |  |  |
| Create, see, delete filters | `gmail::filters::create`, `::list`, `::delete` |  |  |
| A filter that forwards, bins or marks as Spam | `gmail::filters::create-any` (**asks**; `forward` to an address already verified), `gmail::filters::delete-forwarding` (**asks**) | planned for a new address: `gmail::settings::forwarding-addresses::create` (browser) |  |
| **Settings** |  |  |  |
| Vacation responder | `gmail::settings::vacation::get`, `::update` (**asks**), `::turn-off` |  |  |
| Signature | `gmail::send-as::update` (`signature`, the account's own address; **asks**) | planned for other send-as addresses: `gmail::send-as::update` refuses (administrator only; browser) |  |
| Send-as addresses: see them; change the account's own name, reply-to, default | `gmail::send-as::list`, `::get`, `::update` (**asks**) | planned for changing other send-as addresses: `gmail::send-as::update` refuses (administrator only; browser) |  |
| Send-as addresses: add, remove, verify again |  | planned: `gmail::send-as::create`, `::delete`, `::verify` (Google allows them only to an administrator's service account; browser) |  |
| See forwarding and forwarding addresses | `gmail::settings::auto-forwarding::get`, `gmail::settings::forwarding-addresses::list`, `::get` |  |  |
| Turn forwarding on or off; add or remove a forwarding address |  | planned: `gmail::settings::auto-forwarding::update`, `gmail::settings::forwarding-addresses::create`, `::delete` (administrator only; browser) |  |
| IMAP and POP access | `gmail::settings::imap::get`, `::update`, `gmail::settings::pop::get`, `::update`; `::update-any` of each where mail would be lost (**asks**) |  |  |
| Language | `gmail::settings::language::get`, `::update` |  |  |
| Grant access to the account (delegates) |  | planned: `gmail::settings::delegates::list`, `::create`, `::delete` (administrator only; browser) |  |
| Check mail from other accounts, import mail and contacts |  |  | `gmail::settings::accounts::check-mail-from` refuses: Gmail [takes no new ones](https://support.google.com/mail/answer/17101213) and stops in January 2027 |
| S/MIME certificates | `gmail::send-as::smime::list`, `::get`, `::insert`, `::delete` (**asks**), `::set-default` |  |  |
| Client-side encryption identities and keys | `gmail::cse::identities::list`, `::get`, `::create`, `::update`, `::delete`, `gmail::cse::keypairs::list`, `::get`, `::create`, `::enable`, `::disable`, `::obliterate` (**asks**) |  |  |
| Display and behaviour: inbox type and tabs, reading pane, density, conversation view, undo-send period, smart compose and reply, nudges, shortcuts, stars, notifications, auto-advance, theme |  | planned: `gmail::settings::display::get`, `::update` (browser) |  |
| **The mailbox** |  |  |  |
| Message and conversation counts | `gmail::profile::get` |  |  |
| Storage used |  | planned: `gmail::profile::storage` (Google Drive's storage quota, which counts Gmail's share) |  |
| What changed since a point | `gmail::history::list` |  |  |
| New mail as it arrives, mail read, archived, labelled or deleted | `gmail::on-message-received`, `gmail::on-message-changed` ([events](#events)); `gmail::watch::start` (**asks**), `gmail::watch::stop` (to a Pub/Sub topic) |  |  |
| Put a message in without sending it | `gmail::messages::import` (**asks**), `gmail::messages::insert` |  |  |

A **browser** route is iii's stock `browser` worker driving Gmail's own page behind the same function, so a caller cannot tell the difference. It needs the Google account signed in once in the browser worker's profile by a person; nothing here signs in to anything, and none of these routes is built yet.

## What asks the person first

A change that reaches someone or decides who gets the person's mail is a send (`onBehalf: "sends"`), and one that takes something from the person that nothing gives back, now or later, a deletion for good (`"deletes_for_good"`); both are marked **asks** above. Such a change runs only after the person approves exactly that call in approval-gate ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), and otherwise fails with `NeedsPersonApproval` and does nothing. Put these functions in approval-gate's `always_ask`:

| Asks | Why |
| --- | --- |
| `gmail::messages::send`, `gmail::drafts::send`, `gmail::scheduled::create`, `gmail::messages::unsubscribe` | They send mail |
| `gmail::spam::report` | Google gets a copy, files too |
| `gmail::settings::vacation::update` | It answers whoever writes, by itself. The person reads the whole reply as it will be, what the call leaves as it is included, where its links lead, and first of all when it reaches more people than now |
| `gmail::send-as::update` | A reply-to address sends other people's answers elsewhere, and a signature with its links goes to everybody the person writes to |
| `gmail::filters::create-any`, `gmail::filters::delete-forwarding` | They decide who gets later mail, or bin it |
| `gmail::settings::imap::update-any`, `gmail::settings::pop::update-any` | Mail is then deleted for good, or binned, later: with POP sent mail too |
| `gmail::drafts::delete`, `gmail::labels::delete` | A draft does not go to the bin; nothing says any more which mail had the label |
| `gmail::drafts::update-any` | A file, a picture, a signature, a quoted mail, links or formatting goes out of a draft, of which Gmail keeps no old version |
| `gmail::senders::block` | The sender's later mail goes to Spam or the bin, where Gmail deletes it after 30 days |
| `gmail::send-as::smime::delete`, `gmail::cse::keypairs::obliterate` | The key goes too: mail encrypted with a destroyed key pair can never be read again |
| `gmail::messages::import` | Google does not say whether filters that forward, or the vacation reply, act on it |
| `gmail::cse::identities::create`, `gmail::cse::identities::update` | Whoever holds the key can read the mail encrypted with it |
| `gmail::watch::start` | Whoever reads the topic learns when the mailbox changes |

The functions that refuse with `NotOffered` and would reach somebody or delete for good are marked the same and ask nobody. Every other marked write runs. Where one function would sometimes do the one and sometimes the other there are two: the one that runs refuses with `AsksFirst`, naming the one that asks, before anything is changed.

- **The person reads a summary line.** For mail sent now or scheduled for later, the person also reads the [whole call](#a-mail-to-many-people). The gate shows 256 characters of the summary, so a long text or subject is shortened, with its length; people, addresses, files and labels never are. An entry of a header that could be read as more than one address stands whole. A call that does not fit is refused, with two exceptions: [a mail to many](#a-mail-to-many-people), and the line for deleting a draft, which reaches nobody and names as many of its people as fit, each whole, and says how many more there are.
- **A call says what the thing is now**, and the worker checks it against Gmail after the approval and before the change: `NotWhatWasApproved` when it is otherwise. For a draft that is `sendable` of `gmail::drafts::get`, given as it is with the `id`. For deleting a draft it is `deletable` of `gmail::drafts::list` or `::get`. The other deletions take what `gmail::labels::list`, `gmail::send-as::smime::list` or `gmail::cse::keypairs::get` says of the thing beside its id. In a filter or an import that asks, labels go by name, never by id.
- **Where the links of a vacation reply and of a signature lead** is in the line, since the words of a link can name another place: `LINKS TO other.example.net (SHOWN AS "login.example.com"), example.org and 2 more`. First come the places nobody could tell from their link:
  - one whose words, title, button or picture's text name another host or mail address. Where there is no room for the names, or there are more than three, the line says how many: `click.example.net (SHOWN AS 7 OTHER ADDRESSES)`;
  - everybody a mail link also writes to whom its words do not say, a web address with a name before its host, and a `<base>`, which decides where other links lead.

  Then come those with an odd address: a letter of another alphabet, one that opens an app, one nobody can read. All of these are named, or the call is refused. Of the others as many are named as have room, hosts before phone numbers, and the rest is counted. Where several places are shown as others and there is no room to say it of each, it is said once: `LINKS SHOWN AS OTHERS TO a.example.net, b.example.net`, and several hosts below one other as `2 HOSTS AT go.example.net`. The place is the host alone, not what it sends on to, but for `google.com/url`, which Google's own pages put around a link: that leads where its `q` or `url` says, when it holds one target alone. HTML with parts only some mail programs show, such as a comment for Outlook, is said to have them, and a link in such a part is not named.

  **What is not seen, or said too often:** words that CSS writes (`content:`) or puts on one line (`display:inline` on a `div`), a `<meta>` that sends on, words beside a link instead of in it, and `·` or `⋅` in place of a dot. Of one link whose words name two other places the first is said, and where names are only counted the call itself has them. Words that end like a host are taken for one: `M.Sc`, `ASP.NET`, `St.Gallen`, `@ada.lovelace`.

- **approval-gate's card shows strings up to 256 characters.** A call with a longer one, such as a vacation text or a `raw` message, needs an allow from where the whole call is shown (person-approval's README, "What the person sees").
- **A change hands back what it replaced** as `before`: give it back to undo it. It comes once Gmail confirms the change. When Gmail's answer is lost or an error of its own (`ServiceUnavailable`, `UnexpectedAnswer`, `ServiceRefused` with a 5xx status) the change may have been made and `before` is lost, except in the functions that answer `unknown` ([Changing messages](#changing-messages)): look before trying again, and read the thing first when it matters. `gmail::drafts::update` hands back the old text and headers, and takes no file out for good, nor a signature, a quoted mail, links or formatting that a new text leaves out; `gmail::drafts::update-any` does, and hands back only the names of the files. `gmail::labels::delete` hands back how the label looked, not which mail had it.
- **A field a write does not take** is refused by its name (`FieldNotTaken`), never ignored.

## Running it

Every function takes `account`, the name of a connected Google account, and uses the default account without it. `gmail::messages::search` and `gmail::labels::list` instead ask every connected account with Gmail on, name the account on each result, and list in `missed` the accounts they could not ask. The settings, send-as, S/MIME, client-side encryption, profile, history and watch functions pass Google's own fields under Google's names.

Scheduled sends and snoozes run on [`iii-effect-workflow`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-workflow): the engine needs iii's `state` and `cron` workers. The wait survives the worker's restart: on a local engine, sends due while the worker was killed (`kill -9`) went out on its first sweep after it came back (the pull request has the run). Use file-backed state. Gmail claims the existing `gmail.scheduled` and `gmail.snoozed` scopes and saves each row before continuing. The workflow checks these rows when it wakes. Keep the same worker name when upgrading. Older Gmail builds using public state calls cannot read these scopes once claimed.

```sh
pnpm --filter connect dev
pnpm --filter gmail dev
pnpm call gmail::messages::search '{"query":"is:unread newer_than:2d"}'
pnpm call gmail::drafts::create '{"account":"work","to":["ada@example.com"],"subject":"Hi","body":"Tomorrow"}'
```

### Reading

A message's text is its plain-text part; a message with only HTML has it turned into text (paragraphs, lists, line breaks, link targets kept). Every part is decoded from Gmail's base64url and from the character set it names, through nested multiparts. Each message lists its attachments with file name, type (with its character set), size and the attachment id `gmail::attachments::get` takes. That function returns the file's bytes as base64, up to `maxAttachmentMegabytes`, and a text file's text too. Gmail gives an attachment a new id each time the message is read; every one stays valid.

### Drafts, replies and forwards

`gmail::drafts::create` and `gmail::drafts::update` build the message themselves (RFC 5322: CRLF line ends, RFC 2047 encoded words for any header beyond ASCII, base64 MIME parts, RFC 2231 file names, lines of at most 78 characters but where an address, an id, a file's name or a quoted name does not fit in one) and hand it to Gmail as `raw`. An address or another mail's id in letters beyond ASCII goes as UTF-8, as it is; one with a control character is refused (`InvalidMessage`), and a `mailto:` link with one is not taken. A reply takes nobody out in silence. It goes to the Reply-To of the mail answered, or to its sender where Reply-To names nobody or only this account. A group (`Friends: ada@example.com, bo@example.com;`) is everyone in it, one like `undisclosed-recipients:;` is nobody, and a semicolon after the last address means nothing (`src/groups.ts`). Where a header of the mail answered has an entry that cannot be read as one address, it fails with `InvalidMessage`, which names the header and says to give `to` or `cc`. `gmail::messages::original` shows all headers of that mail; `::read` gives Reply-To as `reply_to`; `::get` leaves it out, and both leave out a second To or Cc. Names and subjects of a mail answered or forwarded are written anew as people read them.

- `gmail::drafts::update` changes a draft in place. Gmail replaces its whole message, so the worker reads the one there as it is written (`raw`) and takes over, byte for byte, what the call does not name: recipients, copies, blind copies, sender, subject, other headers such as `Reply-To`, the text and the files (`src/redraft.ts`). It asks Gmail to keep the draft in its conversation; with a new subject Gmail may move it to another, and `thread_id` in the answer says where it is. A list given is all of that field; `body` or `html` given is all of the text. `body` alone takes the place of plain lines, and a draft with HTML gets HTML made of the new text. Where the new text leaves out more than wording, the call fails with `FormattingGoes`, which names it ([below](#what-a-new-text-leaves-out)). `attachments` given are all its files, wherever in the message one stood. A picture inside the text stays with the text, or where the new HTML shows it by its `cid:`. What could not be taken over, such as a picture the new text does not show or a signed or encrypted mail, fails with `NotKept`, which names what to give, before anything is changed. A file somebody adds in Gmail while the change is on its way is lost all the same: Gmail takes no condition with a change.
- **A file or a picture that a change takes out of a draft is gone for good:** Gmail keeps no old version of a draft, and the worker hands back only its name. `gmail::drafts::update` then changes nothing and fails with `AsksFirst`, whose `goes` says which of `files` in `gmail::drafts::get` would go. `gmail::drafts::update-any` makes the change on the person's approval.
  - The call names all that goes: `files_gone` and `pictures_gone` (each `name` as given there, in the second those with `in_text: true`, the pictures the draft's HTML shows), and which draft it is, by `subject_now` and `message_id`.
  - The line names each file and picture with its size, since each may be the only one there is. It says how many files are given for afterwards, some of which may have been there before, what else changes, and what is emptied. A call that names more than fits is refused: take them out in several calls, each giving again what stays, or the person does it in Gmail.
  - What a new text leaves out goes the same way. `gmail::drafts::update` fails with `FormattingGoes`: `goes` names it ("a signature", "2 links") and `files` says which files and pictures would go too. The call then gives `drop_formatting: true` and that list as `formatting_gone`, with the same `body` or `html`. The line names all of it. Where it has no room even alone, keep some of it in the new text.
  - After the approval the worker looks again and changes nothing when something else would go (`NotWhatWasApproved`). It looks a last time when the new message is ready, and changes nothing when the draft is another by then (`NotHandedBack`). What somebody adds in Gmail while the change itself is on its way, seconds for a large draft, is lost all the same: Gmail takes no condition with it.
  - A file given again with the same type and bytes stays, under any name. One of another type counts as going, as does one written in a way the worker does not know, and an invitation (`text/calendar` with a `method`), since nothing here writes that. Several parts attached under one name are one file, which stays or goes whole.
  - Every part of the draft has to be one of its `files` or a text that `before` gives to the letter. Where that is not so, a change of its text or files fails with `NotHandedBack` (`src/goes.ts`, `src/draft-changes.ts`).
- A reply (`reply_to_message_id`) joins the original's conversation (`threadId`, `In-Reply-To`, `References`), goes to its `Reply-To` or sender (to whom it was sent, when the original is the account's own), comes from the send-as alias the original was sent to, and takes `Re: ` once. `reply_all` adds everyone in the original's To and Cc except the account's own addresses. `to`, `cc` and `from`, when given, are used instead. A `subject` given instead starts a new conversation: Gmail keeps a reply in its conversation only when the subjects match.
- A forward (`forward_message_id`) puts the original's headers and text below `body`, attaches its files again, and takes `Fwd: ` once.
- `from` must be the account's own address or a verified send-as alias; anything else is refused with the ones it may use in `allowed`.
- A message may be as large as the `maxMessageMegabytes` setting (10 unless changed; Gmail takes up to 25); a larger one fails with `TooLarge` before anything is sent. A message crosses the engine and connect as base64, a third larger, within connect's 30-second call, so raise the setting only where the uplink to Google is fast. Up to 5 MiB encoded it travels as `raw` in JSON; a larger one goes to Gmail's upload endpoint as `multipart/related` (the thread a reply stays in, then the message), as bytes through connect. `gmail::messages::import` and `::insert` do the same.

### Sending in one call

`gmail::messages::send` writes and sends a mail in one call, which the person approves once. The call holds all they have to read: `to`, `cc`, `bcc`, `subject` and the whole `body`. No draft is made.

```json
{
  "account": "work",
  "from": "bo@example.com",
  "to": ["ada@example.com"],
  "subject": "Plants",
  "body": "They arrived. Thank you!\n\nBo"
}
```

> Send "They arrived. Thank you!\\n\\nBo" to "ada@example.com", subject "Plants", from "bo@example.com", answers go where Gmail's settings say for that address. As account "work"

- **The line shows how a long text begins, the call holds all of it:** up to 50,000 characters, so that whoever allows it can read it to the end. A longer one is refused before anybody is asked.
- **`from` has to be given,** so that the person reads that too: the account's own address or a verified send-as alias (`gmail::send-as::list`). Through Google's tools only the default sending address works. Without a name it goes out with the name that address has in Gmail's settings. A reply-to address there is Gmail's to add, and the line says so where there is room.
- **An answer** names the mail it answers in `reply_to_message_id` and joins its conversation. It goes to those the call names and to nobody else, so that the person reads everybody. `gmail::messages::read` has them: everyone in `reply_to`, or `from` where that is null or only the person, and `to` where the person wrote that mail themself. Google's tools cannot show Reply-To, so check the reply address in Gmail on that route. Give the same `subject`, with `Re: ` before it unless it has that already, or Gmail starts a new conversation.
- **The text is plain,** so it goes out as the person read it, and they never have to open Gmail first. Gmail adds no signature to it.
- **Files, formatting and forwards** go through a draft: the call could not show them. A field it does not take is refused by its name.
- **Like every send** it runs only when the person was shown the whole call ([A mail to many people](#a-mail-to-many-people)). An entry that is not surely one address, a line break in the subject or a name, and a mail to nobody are refused before anybody is asked.
- **It is never sent twice.** On the API route, while connect certainly took none of it, it is tried up to three times in ten seconds. Through Google's tools the worker makes one send attempt. After a lost answer, a redirect or an error of Gmail's own (5xx) it is not sent again, and the failure says to look under Sent.

### Sending a draft

Read the draft with `gmail::drafts::get`. Give its id and every field of `sendable` to `gmail::drafts::send` or `gmail::scheduled::create`. Both calls include **the whole text** in `text`, up to 50,000 characters, even for a formatted draft. The summary line still shows how a long text begins and how long it is. The person reads the full call before approving it. A longer draft has no `sendable` and `not_sendable` says `text_too_long`. Send it in Gmail.

`message.text` prefers the plain-text part. When it duplicates `sendable.text`, the worker repeats at most the first 500 characters. A different text or one without a `sendable` keeps the usual `maxBodyChars` limit. To keep the answer within 80,000 bytes where possible, the worker keeps `sendable` whole, includes the editable HTML if it fits and gives as much of `message.text` as still fits. Check `html_left_out` and `message.truncated` before editing. The approval fields and other details alone can exceed that size.

`sendable` also names who the mail is from and to, where answers go, the subject, pictures, files with their sizes, unusual headers and the `message_id`, which Gmail changes with every edit. How a mail looks is not worked out. One made only of paragraphs, headings, lists, links, bold and the like, with no style, class, colour or size, is said by its text, with the numbers of its lists; a link always says where it leads, unless its text is exactly that address. Of a mail with links in its HTML, honest ones and others, the line says every time where they lead: "LINKS TO example.com, drive.google.com", each host once and whole, as a browser takes it (punycode for unusual letters, the real host behind a name and an `@`). Of more than three it names the first three and says how many more there are. A place nobody could tell from its link comes first and never goes for want of room, told apart [as for a signature](#what-asks-the-person-first): `LINKS TO other.example.net (SHOWN AS "login.example.com")` (`links_shown_as`). Many links through one host, as a newsletter has them, are said once: `click.example.net (SHOWN AS 7 OTHER ADDRESSES)`. Only a mail with more such places than one line holds is refused, and the person sends it in Gmail. A mail set for later before the worker knew this goes out as it was approved. The name of a file, such as `report.pdf`, is no host. A `mailto:` link is said by everybody it writes to, blind copies included, a `tel:` link whole, and a link of any other kind whole after "OPENS AN APP:"; one that cannot be read, or of these two kinds with more than 60 characters, makes the mail formatted and is said as "A LINK NOBODY CAN READ" (`google-suite/link-places`). An address that stands in the mail only as text, which many programs turn into a link, is not among them. `links_to` holds them all, and the send is held to them. Where there is little room for all this the texts are shortened first, then the wording, then names go and addresses stay, and at last only the first place is named with how many more there are; an address or a file is never shortened. A mail sent now says it a little otherwise ([below](#a-mail-to-many-people)). A mail that is still too much for one line is [said by its numbers](#a-mail-to-many-people). Of any other mail (a style, a colour, a table, a picture, a title with text in it, text set from right to left) the line begins with "FORMATTED: open the draft in Gmail before you say yes", or "FORMATTED: open the draft first" where there is little room, since what its text says may not be what whoever gets it sees. That holds for Gmail's own quotes and signatures too. The HTML is read by [parse5](https://parse5.js.org), which follows the HTML standard (`google-suite/html-text`). What this worker itself writes into a reply or a forward has no style, so it is plain when the caller's own HTML is. Of a plain mail whose plain text beside the HTML is another, however little, the line says that programs without HTML show other words; of a formatted one it does not compare them, so whoever reads only plain text may be shown other words than the person sees in Gmail, and the line does not say so. An address with letters not every keyboard has, which may look like others, is followed by "ADDRESS WITH UNUSUAL LETTERS" and the same address in usual ones (punycode for its host). A part made of several parts that has a name or is attached is listed as a file with what is in it. Gmail does not say whether it adds the send-as setting's reply-to to a draft that sets none, so the line then says only that the draft sets none, where there is room. The worker reads the draft again just before it sends and refuses when anything differs. No other call of the worker changes a draft between the two; Gmail takes no condition with a send, so what the person edits in Gmail in that moment would still go out.

A draft within the text limit can also have a null `sendable`. The reason in `not_sendable` tells whether the mail has a place for something only some mail programs show (`has_hidden_parts`, below), Gmail leaves part of the text out of its answer (`text_left_out`), does not say what is in a file (`file_unclear`), or a header such as Bcc is there twice (`repeated_header`). The person sends such a draft in Gmail. It fails with `DraftNotFound` when the draft is gone, which Gmail answers with 404; every other refusal stays `ServiceRefused` with Gmail's status.

**Parts only some mail programs show** are not read: nobody could be sure to have read all of them, and the draft in Gmail does not show them either. A draft that has a place for one is not sent here. That is a comment or a condition for Outlook (any `<!` but the document type, and what a browser takes for a comment), `template`, `iframe`, `frame`, `frameset`, `object`, `embed`, `noembed`, `noframes`, `xmp`, `plaintext`, `textarea`, `select`, `srcdoc`, tags inside a `title`, `style` or `script`, and an alternative beside one plain text and one HTML, such as an AMP part (`src/hidden-parts.ts`). `svg` and `math` count too, since a tag in them can lead a link elsewhere than it says, and so does HTML nobody writes and that takes long to read: a tag with more than 1000 attributes, tags more than 512 deep in each other, or more than 250,000 of them as a browser opens them. A received mail with tags that deep or that many is still read, as its text without its links. They are looked for in the source and generously, so a mail that only looks as if it had one is refused too. `gmail::drafts::get` names them in `hidden_parts`, and `gmail::drafts::create` and `::update` refuse such HTML at once with `HasHiddenParts`: take them out, or the person sends the mail in Gmail. What this worker writes itself has none.

#### What a new text leaves out

A caller that writes a draft's text anew easily leaves out what it did not look at, and Gmail keeps no old version. So `gmail::drafts::update` holds the new text against the old one and fails with `FormattingGoes` where one of these would be gone (`src/content-goes.ts`):

- **A signature:** by the marks Gmail, Outlook, Proton and Thunderbird leave in the HTML, or what follows a line of two hyphens.
- **A quoted or forwarded mail:** by the marks of mail programs, lines that begin with `>` with the line that says who wrote them, or, without that sign, what follows a line that says who wrote and when, or one such as `---------- Forwarded message ---------`, which this worker writes itself. An indented text of the HTML counts too.
- **A link:** where a link leads, or a web or mail address in the text.
- **A picture that is no file of the mail,** by its address. One that is a file is held with the files.

What is taken over stays, though it is written otherwise: with other tags and attributes, lines broken elsewhere, an answer between two lines of a quote, an address without its scheme or behind other words. A signature or a quote of which a line is missing or reworded counts as gone. Where nobody can tell it is refused: a line that begins with `>` is a quote, but for a single one with a figure that nothing introduces (`> 5 people`).

`html` says how the text looks, so fonts, bold words, lists and tables are the caller's to change, and the old ones come back in `before`. `body` alone says nothing about it: where the draft's HTML has any of that, it is refused as well (`src/formatting.ts`). Take over what should stay from `html` of `gmail::drafts::get` (null, with `html_left_out`, where it is longer than `maxBodyChars`), or from its text where the draft has no HTML, or let `gmail::drafts::update-any` take it out, which asks the person.

A signature without any mark (`Best, Bo`) is wording like any other. Where a mail has a plain text and an HTML of the same, the HTML counts: the plain one is not compared, also where the two say different things, and comes back whole in `before`.

### A mail to many people

`gmail::messages::send` and `gmail::drafts::send` send a mail to more people than the line has room for. The person then reads how many there are and that there is more to read:

> 40 people, 8 cc, 2 BCC, 3 link places. 47 at example.com, 3 elsewhere. Send "Dear all,…" (1084) to them, re "What we t…" (32), from bo@example.com, as an answer, with "Minutes of the meeting.pdf (48213 bytes)". More: open the whole call. As account "work"

- **Sending now or scheduling for later requires the person to see the whole call**, including every address and the entire text, even for a short mail to one person. That takes an approval-gate that signs its answers and says so, a place that shows calls whole, such as Inbox's [decision page](https://github.com/JustYannicc/iii-workers/tree/main/workers/inbox#deciding-a-held-call), and the gate's [receipt key](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#signed-receipts) in this worker. A mail allowed anywhere else, or in a worker without the key, is refused with `not_shown_in_full`. Without such a gate the reason is `no_gate` or `gate_without_receipts`, and `receipt_unsigned` for an answer it did not sign.
- **The numbers count people:** somebody named several times counts once, in the first of To, Cc and Bcc that names them.
- **Every entry has to be surely one address,** alone or as `name <address>`. The name may say that address again, as some programs write it (`'ada@example.com' <ada@example.com>`, `Ada (ada@example.com) <ada@example.com>`), but holds no other one, and no semicolon. Some programs write headers in which several people stand in one entry, with semicolons between them for example. A mail with such an entry is sent only when the line has room for the entry whole; otherwise it is refused, and the person sends it in Gmail.
- **`47 at example.com, 3 elsewhere` goes by the domain the mail is sent from:** elsewhere is everybody whose address is not at exactly that one, a subdomain of it or another domain of the same company too (`googlemail.com` beside `gmail.com`). A domain with letters such as ü is the same as its form with `xn--`. A draft without a sender, or with more than one, does not tell the domain, and the line then leaves this out. Where there is room it says "47 people at example.com", "Everybody at …" or "Nobody at …", else "47 at …", "All at …" or "None at …".
- **`WITH UNUSUAL LETTERS` counts the addresses that may look like others.** After `Some of it` they come first, each such letter by its number: `ada@ex[U+0430]mple.com`. A long address is cut there before its `@`, never in its domain.
- **What a mail is always said to be:** its subject, who it is from, that it is an answer, where answers go, that it is to be opened in Gmail first, that some programs show other words, that it has links and files, and any unusual header. These stand in every length of the line. So do the people: each by their address, or, where they are counted, how many there are, copies and blind copies as such, how many are elsewhere and how many have unusual letters.
- **Where room is short, what the call holds goes, and the line ends with `More: open the whole call`:** first the names beside addresses, the pictures of a formatted mail, that no reply-to is set and the places links lead to after the first; then how the text begins, and files go by their number. Beside the number of people the places are counted too (`3 link places`). So a mail to one person with many files is sent this way as well. The whole call names every file with its size and every place.
- **What looks like a credential in the mail takes the way to allow it away on Inbox's page:** the person sends such a mail in Gmail, for one written in the call once `gmail::drafts::create` has made a draft of it.
- **After `Some of it` addresses with unusual letters are named first, then the places outside the sender's domain,** and the line says the rest in fewer words where one of them then fits. A host below that domain counts as inside; a link that opens an app or that nobody can read is outside, and so is every one of a draft without one sender. When no link leads outside and no address has unusual letters, whoever is elsewhere is named first.
- **A draft's whole text is in `sendable.text`** even when the summary has no room for its opening words.
- What else does not fit beside the numbers is refused, and the person sends the mail in Gmail. So is a `gmail::scheduled::create` whose people do not fit: it has no such line.
- A field it does not take is refused by its name, not as `FieldNotTaken`, and nothing is sent.

### Google's own tools

When an account uses [Google's Gmail tools](https://developers.google.com/workspace/gmail/api/reference/mcp) for agents, the reads below use those tools throughout. Other accounts use the API. A refusal ends the read. `ToolRefused` says who refused or which limit was reached. A function still waiting for its tool fails with `ServiceUnavailable`. A function for which Google offers no tool (`src/without-tool.ts`) uses the API where the account allows it.

- `messages::get` and `messages::read` take message ids, except for drafts. Use `drafts::get` with the draft id for those. As in `messages::search`, `date` is in UTC, `received_at` uses the message date if Google leaves out its internal time and `from` and `to` use the names Google supplies. Missing headers are null, missing `label_ids` an empty list and a missing `snippet` empty text. A message without an id, conversation or readable time fails the read.
- In a message or conversation, Google supplies `text` as plain text, sometimes converted from HTML. `truncated` says when the worker cut it at `maxBodyChars` or Google left out the body. `cc` uses the same names as `to`. `reply_to` is null and `reply_to_unknown` is `true`, because the tools do not show that header: **check the reply address in Gmail.** Google gives no file sizes and does not say whether its attachment ids work with `attachments::get`. So `attachments` is empty and `attachments_without_size`, when present, lists the files by `filename`, `mime_type` and `part_id`, each null where unknown. Open them in Gmail.
- `threads::read` lists messages oldest first. `drafts_excluded` says that Google skips drafts. When Google counts more messages than it shows, `messages_left_out` gives the difference.
- `threads::list` takes a `limit` of at most 50 conversations per page. A larger value is refused. Each `snippet` comes from the most recent message and `history_id` is null. Google takes label names in `query`, so `label_id` is refused. It cannot include Spam and Trash together, so `include_spam_trash: true` is refused too.
- `messages::list` refuses because Google searches conversations and gives up to five related messages each. This can include neighbours of the match and leave out matches. `messages::search` gives those results, with `incomplete` naming accounts where Google reported omissions or more results remain. A conversation search costs ten of the day's 5,000 calls per page. Message search reads up to four pages per account.
- In `threads::list` and `drafts::list`, `left_out` gives the reported omissions on this page by reason, with counts where known. These are lower bounds. Follow `next_page_token` even after an empty page.
- `labels::list` returns `messages_total` and `messages_unread` only with `counts: true` and only where Google supplies them. An unknown label type fails that account's read.
- `drafts::list` and `drafts::get` give plain addresses, use the draft date for `received_at` and return null for `deletable`. The list reads a draft separately if it needs the message id, conversation or date. In `drafts::get`, `html` is whole or null and `html_left_out` says when it was too long. `hidden_parts` covers only the HTML Google shows. The tools show no files, so `files` and `message.attachments` are empty. With headers and files missing the worker cannot show the person everything they would send. `sendable` is null and `not_sendable` is `not_shown_whole`. Check and send the draft in Gmail.
- `filters::list` reads every page. `incomplete` warns that `forward` and `criteria.exclude_chats` are unknown and returned as null. Check forwarding in Gmail. Google gives matching and excluded keywords separately from searches. The worker writes them as quoted alternatives in `query` and `negated_query` and fails if it cannot write them safely. `size_comparison` is lowercase or null when unspecified.

`messages::send` uses the account's default sending address on this route. Give that address as `from`. A different address or sender name fails with `InvalidMessage`. To use another address, send the mail in Gmail. Before sending, the worker calls `gmail::send-as::list` through the engine. Google has no tool for this read, so it asks the API only where the account allows it. If the list is refused, unreadable or has no single default, nothing is sent. After a question from Google, the worker checks the default again. Gmail can still change the default between the check and the send.

Google's `send_message` takes the addresses in `to`, `cc` and `bcc` without the names beside them. It sends the approved subject and plain text with no added signature. A reply names the original message and uses only the recipients given. The answer has an empty `label_ids` when Google gives none. If the answer is unclear the worker never sends again. Look under Sent in Gmail first.

**New draft sends and schedules are unavailable on this route.** The tools do not show a draft's reply address, its other headers or its files, so it cannot be held against what the person read: `gmail::drafts::send` and `gmail::scheduled::create` refuse there with `NotShownWhole`, before Gmail is asked for anything. A mail scheduled before the account was set to them still goes out: its approval was held against the whole draft then, and Google's tools say which message the draft holds, which changes with every edit. One that Google wants the person's own yes for is not sent, and they are told so. Right after an update connect may not know a tool yet (`ToolNotListed`): a scheduled mail is then tried again like after any brief failure. After an answer that leaves open whether it went out, it is not sent again.

### Sending later and undo send

`gmail::scheduled::create` takes what `gmail::drafts::send` takes and a `send_at` with its offset, and asks the person once, for that mail at that time. The worker checks the whole text and the other fields against Gmail before scheduling. It keeps the approved message id while the draft stays in Gmail. At send time it checks that id again. This also works for drafts scheduled before approval calls included the whole text.

- sent: listed as `sent` with the message id.
- another message in the draft than the one approved: listed as `changed`, nothing sent, and the draft is still there. So is a send scheduled by a version that did not keep which message was approved. Schedule it again, or dismiss it with `gmail::scheduled::cancel`.
- `changed` and `failed` reach the person through [notify](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) (`notify::send`), with the reason, and without the subject or an address. `SignInRequired` alone does not say whether a sign-in is needed or Gmail is turned off for the account, so the notice says which of the two the account's record at connect shows when it is given; observers learn of it through `gmail::on-scheduled-not-sent`. A notice that does not arrive is given again: after the time their chat asks for when it was too fast, else after a minute, five, thirty, two hours, eight, and then each day for a month, until it arrives or the send is dismissed. In a chat, one whose answer was lost may arrive twice. One that `notify` has for the person's device is `notify`'s to finish and is not given again. `person_told` on the row says whether it arrived or `notify` has it. Dismissing the send takes its notice back. Without notify on the engine nobody is told, and the list is the only place it shows. A send that an earlier version left as `failed` is told of too, at the first look after the update; where that version could not know, the notice says that the mail may have gone out.
- `DraftNotFound`: the person sent or deleted the draft by hand; listed as `gone`, nothing sent, the run ends quietly.
- any other refusal: listed as `failed` with the failure and Gmail's status, and the draft is still there. On the way through Google's tools it may not have been seen in the last try: `draft_unseen` says so, and the notice says to look in Gmail and under Sent first.
- Gmail asking to slow down (429), or not answering when the worker first looks at the draft: nothing was sent, so it is tried again, five times over about half a minute, then `failed`.
- the worker was stopped while the mail was being scheduled, after its row was written and before its run began: the worker looks for such a row when it starts, when the engine is back and every hour, and begins the run. Found more than ten minutes after its time, the mail is not sent any more: whoever scheduled it got no answer and may have sent it since. It is `failed` with `NotBegun`, and the person is told. A snooze begins however late it is found.
- connect certainly never took the request, as when the engine does not say who asked, or right after connect restarted and does not know Gmail yet: nothing was sent, so the draft is looked at again and then sent, never sent without that look, and after the fifth try it is `failed`. `gmail::drafts::send` does the same, up to three times in all and without a wait of its own between them, and begins no new try after ten seconds. A send that is not a request connect takes was not sent either, nor one for which connect found nobody at Gmail's address (`not_sent` in its failure). Neither is made again by itself: a scheduled one is `failed` without `may_have_gone_out`, and the person is told that the draft is still there.
- an answer to the send itself that is lost (any other `ServiceUnavailable`, `UnexpectedAnswer`, a call that timed out), a redirect or an error of Gmail's own (5xx): the mail may have gone out, so it is not sent again. The worker looks at the draft for about half a minute: gone, it counts as `sent`; still there, it is `failed` with `may_have_gone_out`, and the person is told to look in Gmail. The row says `may_have_gone_out` before Gmail is asked, so a worker that crashed meanwhile does the same when it is back.

When the time comes the run moves the row from `waiting` to `sending` (stamping `sending_since`) before it asks Gmail, and `gmail::scheduled::cancel` moves it from `waiting` to `cancelled`: both by compare-and-set against the stored row, so exactly one of them wins, and a cancel interrupts only a run still waiting. A cancel that comes too late answers `sending`, `sent` or `gone`, as it is. While iii's state worker is away the row stays as it is, and the run asks until it is back, then writes how the send ended and tells the person if it did not go out. A send still `sending` ten minutes after it began may have gone out, and cancelling dismisses it. `gmail::scheduled::list` shows waiting, sending, failed and changed sends, and with `all` every one; cancelling a failed one dismisses it and leaves the draft. Undo send is the same: schedule a few seconds ahead and cancel within them. Scheduled sends do not show in Gmail's own Scheduled folder.

### Snooze

`gmail::snoozed::create` writes its row, archives the conversation and puts it back in the inbox, unread, at `until`. If Gmail refuses the archive the row is taken back out; if the answer was lost the row stays `failed`, and cancelling it puts the conversation back. At the time the run moves the row `waiting` to `returning` before it puts the conversation back, and `gmail::snoozed::cancel` moves it to `returning` too, stops the run, puts the conversation back at once and only then says `cancelled`. A run that wakes at that moment leaves it to the cancel. When Gmail refuses, it becomes `failed` instead: it stays listed, and can be cancelled again. A conversation Gmail no longer has (404) leaves nothing to put back, so cancelling ends as `cancelled`. Whose the account's name is is compared before and after Gmail is asked: when another Google account has it by then, the snooze is `failed` with `AccountChanged`, whatever that mailbox answered. They do not show in Gmail's own Snoozed folder.

### What is kept, and when it goes

For a scheduled send or a snooze the worker keeps a row in iii's `state`: the account's name in connect, its id and when it was connected, the draft's, message's or conversation's id, the times and the status. Never a subject, an address or a text. Beside it is the history of its run (`workflow.gmail/…`): the same ids and times. For each mailbox an event is watched in, it keeps how far that event has read (scope `changes`): Gmail's history id, the ids of messages and changes still being worked through, a hash of Google's id of the person, and the account's name, id and time in connect.

- **Removing the account on Connections** cancels what still waits and deletes the rows, their history and how far its mail was read at once, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts). A mail Gmail is being asked to send at that moment is not stopped and never called cancelled: it goes out at most once, its row says what became of it, and both are deleted at a look soon after. If the worker missed the removal, it notices by itself and deletes after about a day; so do the rows of a Gmail that has moved to another suite since.
- **Snoozed conversations go back to the inbox first,** except where the account's agents use Google's tools: there they stay archived for now. Once the person has agreed to the removal, connect calls `gmail::accounts::before-removal`, for connect alone, while the account can still be asked: every conversation that waits, or whose snooze failed or was left stuck, is put back in the inbox, unread, as a cancel does it. It has 12 seconds and starts five conversations at a time, a slow one going on beside the next. It asks Gmail again when it is briefly unwell; one that its own run is putting back, or that is still being snoozed, is waited for. What is not back by then is counted, and the Connections page says how many stay archived, or may still be archived where the snooze had failed before. A request cut off at the end may still have reached Gmail, so one counted as archived can be back. When Gmail is off for the account or it needs a new sign-in, nothing can be put back, and the dialog says beforehand that they stay archived.
- **Before the person agrees**, connect's Remove dialog says how many planned mails this cancels, how many snoozed conversations go back to the inbox or stay archived, how many iii tries again to put back because their snooze failed, and how many mails did not go out, or may not have, of which no notice has reached the person: after the removal none comes any more. One that is being put back at that moment isn't mentioned. `gmail::accounts::removal-costs` counts them, for connect alone. When a waiting row from before the worker noted which account it belongs to is among them, that kind isn't counted, and the dialog says iii couldn't find out; a failed snooze or a mail that did not go out stays listed then whatever is removed, so it isn't counted and nothing is said of it. Rows that cannot be read aren't counted either, and the dialog doesn't say so.
- **Turning Gmail off while the account stays** (unticked under "What it may do" on Connections) deletes nothing. What comes due while it is off ends as `failed` with `SignInRequired` and is not tried again: the mail isn't sent, its draft stays and the person is told, the conversation stays archived until its snooze is cancelled with Gmail on. What is due only after Gmail is on again goes ahead. The dialog says how many planned mails and snoozed conversations that may concern before the person saves; a snooze that already failed and a mail that already did not go out are the same with Gmail on or off, so they aren't mentioned.
- **Finished ones** (a send that was sent, gone, changed, failed or cancelled, a snooze that came back or was cancelled) are deleted with their history `keepFinishedDays` after they ended, once that setting has been read. Until then the lists show them as before. A send that did not go out stays until a notice is known to have reached the person, or until every notice of about a month was given, however long the worker was off in between. One that was cut short while it was sent is ended and told of first.
- **A failed snooze stays** until it is cancelled or its account is removed: its row is the only sign that a conversation may still be archived. One that has been `returning` for more than ten minutes with no run under way becomes `failed` (`OutcomeUnknown`) at the next look.
- **A rename or a new sign-in deletes nothing.** But a send or a snooze keeps the name its account had, and ends as `failed` when it is due after a rename (`AccountNotFound`, or `AccountChanged` when another account has the name since). Plan it again under the new name.
- **Nothing is ever done as another account.** Before its draft is looked at, and again right before a mail is sent or a conversation put back, the account of that name is compared with the one it was planned for. Another one: nothing is sent or changed, and it ends as `failed` with `AccountChanged`. When Gmail says that a draft or a conversation is gone, the account is compared once more, since in another mailbox it never was: a mail is then not called `sent` or `gone`, nor a snooze `cancelled`.
- **A row that cannot be deleted** (its history does not decode, state does not answer) stays, is named once in the log, and holds up no other. One that cannot be read at all is neither listed nor deleted; how many there are is said once in the log.
- Rows from before the worker noted which account they belong to are not deleted with the account; they go `keepFinishedDays` after they finish, except a failed snooze, which stays until it is cancelled.

### Blocking and unsubscribing

`gmail::senders::block`, once the person approved it, adds a filter that takes the sender's mail out of the inbox into Spam, or into the trash where Gmail refuses Spam in a filter (`to` says which; Spam in a filter is not yet tried against Google itself); `gmail::senders::blocked` lists exactly those filters and `gmail::senders::unblock` deletes them. Gmail's own list of blocked addresses is not reachable through its API, so these show under Filters in Gmail. `gmail::messages::how-to-unsubscribe` reads the message's `List-Unsubscribe`: the mail to send when it names an address, and its web link (`one_click` when the sender takes RFC 8058 one-click), for the person to open. `gmail::messages::unsubscribe` takes that mail with the `message_id`, asks the person and sends it, unless the message says otherwise.

### Changing messages

`gmail::messages::modify` changes labels on up to 100 messages in one request; `gmail::threads::modify` does so for up to 100 conversations, one request each, for the messages they held when it looked: one that comes in meanwhile stays as it is. For more, call again. Archive, read, star, importance, tabs, not spam and the trash are label changes (`INBOX`, `UNREAD`, `STARRED`, `IMPORTANT`, `CATEGORY_*`, `SPAM`, `TRASH`; [Google lists](https://developers.google.com/workspace/gmail/api/guides/labels) them as labels that can be applied by hand). Label names are resolved first, so an unknown one changes nothing (`LabelNotFound`), and changes that would add and remove the same label (`archive: true` with `spam: false`) are refused (`ConflictingChanges`). Each message is looked at before anything is changed, so one that is not there refuses the call. [Drafts take no labels](https://developers.google.com/workspace/gmail/api/guides/labels): a conversation's drafts are left as they are, and an id that is a draft, or a conversation of drafts alone, is in `not_changed` as `OnlyDrafts`.

`before` says which messages had each label that changed, which undoing it needs. Google does not say what else the trash does to labels, so the worker looks again afterwards and `before` also has every other label that came or went, such as `INBOX`; when that look fails it has every label they had. The answer says of each id whether it is in `changed`, in `not_changed` (Gmail refused it) or in `unknown`: Gmail had an error of its own (5xx), or its answer was lost or took too long. The call fails only when nothing changed on any. `gmail::senders::unblock` answers the same way about its filters.

### Reporting spam

[Google receives a copy](https://support.google.com/mail/answer/1366858) of mail that is reported as spam or moved to Spam, and may analyze it. So `gmail::messages::modify` and `gmail::threads::modify` refuse Spam, as `spam: true` or as a label by its id or name in any case, with `AsksFirst`, and change nothing. Google does not say whether adding the label through the API counts, so it is taken to.

`gmail::spam::report` does it, once the person approved it. It takes up to 1000 messages and 100 conversations. The person reads how many, and that Google gets a copy. For up to five together the call names every sender in `senders`, the line shows them whole, and the worker reads each mail's From, changes nothing when they are others (`NotWhatWasApproved`), and reports exactly the mails it read, not one that came into the conversation since, and no draft in it. More than 1000 messages go to Gmail in several requests: `message_ids` are those reported, `not_changed` and `unknown` those that were not or may not have been. For more than five the line says that it does not name the senders. `spam: false` on the two functions above takes mail back out of Spam.

## Waiting for a reply

Observe `gmail::thread::on-event` filtered on `input.watch_id` before calling `gmail::thread::watch` with that `watch_id`, `thing: { account, thread_id }` and an RFC 3339 `expires_at` up to 30 days ahead. The first answer sets the baseline. Use `gmail::thread::watch-status` with the id to check progress and `gmail::thread::unwatch` to stop silently.

- `answered` means somebody else replied. Several replies between looks count once. The snapshot names the latest reply in `answer_id` and lists current message ids. Drafts, sent mail (even in the inbox), spam, trash and label changes do not trigger it.
- `gone` means Gmail no longer shows the conversation. The watch ends and `gone_at` says when the worker noticed.

Act once per item’s `event_id`. Check `final_event` and `stopped_because` even with no items. A watch ends after an hour without an observer. Removing the account removes its watches.

Starting costs a profile read and a thread read. At the default 30 seconds, one or twenty observed threads at the same mailbox history id share 120 history reads an hour, in addition to any mailbox events. Separate accounts or cursors need separate reads until caught up. Adding or deleting messages costs one more read per affected thread per look. If Gmail drops history, the worker reads the profile and conversation again and compares message ids. A reply already deleted by then can be missed.

## Events

| Event | Reports |
| --- | --- |
| `gmail::on-message-received` | A message that arrived: `account`, `message_id`, `thread_id`, `at` (when Gmail took it in; for mail moved in from elsewhere it can be the message's own date), `place` (`inbox`, `spam`, or `elsewhere`, as when a filter archived it), `label_ids` and `event_id` |
| `gmail::on-message-changed` | A message changed: `kind` `relabelled` (read, archived, starred, moved to the trash or spam, a label of the person's own) with `labels_added` and `labels_removed`, or `deleted` for good; `account`, `message_id`, `thread_id` and `event_id`. Gmail does not say when a change was made, so there is no `at` |
| `gmail::on-scheduled-not-sent` | A scheduled mail did not go out: `account`, `draft_id`, `send_at`, `reason` (`changed` or `failed`) and `may_have_gone_out`. Never a subject, a text or an address |

None carries an address, a subject or text. `gmail::on-scheduled-not-sent` is raised at least once for each such send; `event_id`, the scheduled send's id, is the same each time, so drop one seen before. An observer that is away does not get it later.

Read the message with `gmail::messages::read`, or its sender and subject alone with `gmail::messages::get`. Labels are Gmail's ids (`UNREAD`, `CATEGORY_PROMOTIONS`, `Label_12`); `gmail::labels::list` names them.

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

Gmail pushes changes only to a Google Cloud Pub/Sub topic, so the worker reads each mailbox's [history](https://developers.google.com/workspace/gmail/api/guides/sync) from the last id it saw: one request per account every `pollSeconds`, only while something observes that event. One request costs 2 of the 6,000 quota units Google gives an account a minute, so two events at the default 30 seconds use 8. The history has no times, so each message that arrived is one more request for its time and labels alone (20 units), half a second apart and 20 to a look, the next look going on where it stopped (a message Gmail gives no readable time for goes out without `at`; one it refuses to answer for at all holds that mailbox's new mail until it does): a long backlog uses about a third of the account's units a minute while it is read. `gmail::on-message-received::poll` and `gmail::on-message-changed::poll` are those looks; call one to look now. When Google refuses (429, 5xx), that account waits, for each of the two events by itself, as long as Google asked, and longer after each refusal in a row, up to 30 minutes; the others go on.

What a subscriber may rely on:

- **At least once.** The history id in `state` moves only after every change behind it was sent: act once per `event_id`. It is the account, the message and Gmail's id of the change, the same in every copy of the worker. One change of Gmail's can be both an arrival and a relabelling, so a function that observes both events keeps their ids apart.
- **What is not reported as received.** A message deleted for good before its event went out, drafts, and messages the person sent, unless they sent them to themselves. `gmail::on-message-changed` does report changes to sent mail, and a draft's old version may come as `deleted` when Gmail does not say it was one. A first look starts from now.
- **Without Google's judgement on an account whose agents use Google's own tools.** `IMPORTANT` and the `CATEGORY_…` labels, which Gmail sets by what a message says, are left out there, and a change of those alone is no event. A filter that requires one of those labels stops matching this account's mail. Gmail uses [notify](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) to suggest a new filter when it finds one. Filter on `place` or a label of your own instead.
- **While nothing observes, nothing is lost** as long as Gmail keeps the history, which Google says is typically a week or longer and in rare cases only hours: the first subscriber back gets what changed meanwhile; one that wants only what is new compares `at`. After that Gmail answers 404, and the event starts again from now (`token_dropped` on the look's wide event); search the mailbox to catch up. While others observe, one that is away misses what they got.
- **An account is a mailbox.** When its name is given to another Google account, or the same one is removed and connected again, the event starts from now there (`account_changed` when the removal was not noticed before): what arrived in between is not reported. Renamed, it starts from now under its new name. One that needs a person to sign in is left out until they did, then goes on from where it stood.
- **Bounded.** An event the engine refused stays due until it goes out (a message deleted for good meanwhile is dropped); one that may have been sent is tried `eventAttempts` times, then passed over with `gave_up`. While `dueLimit` events wait, the look is held and says `due_full`.

`live/events.ts` proves it on a scratch engine: new mail in two accounts, a message read, and mail that arrived around a restart of the worker, each once, with no word of a message in an event or in the engine's logs.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Gmail is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google, connect or iii's state worker could not be reached; the sign-in is kept. Or the account's agents use Google's tools and this does not go through them | Read its `reason`: try again later, unless it says that this does not help |
| `ServiceRefused` | Gmail answered with an error, such as 404 for an unknown message | Read its `reason` and `status` |
| `UnexpectedAnswer` | Gmail answered with something this worker cannot read; a change may have happened | Look before trying again |
| `InvalidMessage` | A draft could not be written: an address, an entry that may name more than one person, a file, a `from` that is not the account's, or a reply to a mail whose header (`reason` names it) has an entry that cannot be read as one address | Read its `reason` and `allowed`; for a reply, read that mail's headers with `gmail::messages::original` and give `to` or `cc` |
| `HasHiddenParts` | The HTML has a place for something only some mail programs show (`parts`); nothing was changed | Take it out, or the person sends the mail in Gmail |
| `TooLarge` | A message is over the `maxMessageMegabytes` setting | Send a link instead, or raise the setting (Gmail takes up to 25 MB) |
| `DraftNotFound` | The draft was sent or deleted | Nothing left to do |
| `LabelNotFound` | A label named (in `label`) is not the account's; nothing was changed | `gmail::labels::list` |
| `OnlyDrafts` | The message is a draft, or the conversation holds drafts alone, which take no labels; nothing was changed | Send, change or delete the draft instead |
| `AsksFirst` | The change belongs to a function that asks; nothing was changed | Call the function in `function_id`, which asks the person |
| `NeedsPersonApproval` | A function that asks was called without the person's approval of exactly that call; nothing was done | Ask again in a way the person can approve |
| `NotWhatWasApproved` | The draft, filter, label, certificate, key pair, senders or unsubscribe address are not as the call says; nothing was changed | Read it again and ask with what it says now |
| `FieldNotKnown` | `gmail::settings::imap::update` or `::pop::update` leaves a field out (`fields`) that Gmail does not say the present value of, and every field is sent, since Google does not say what leaving one out does; nothing was changed | Give that field too |
| `FieldNotTaken` | A write was given a field it does not take, by name in `fields`; nothing was changed | Leave it out, or use the function that takes it |
| `FormattingGoes` | A new text would take a signature, a quoted mail, links or, given as `body` alone, formatting out of a draft (`goes`, such as a signature or 2 links); nothing was changed | Give the text again with what should stay, as `html` where `gmail::drafts::get` gives one, or let `gmail::drafts::update-any` take it out, which asks; `files` says which files and pictures would go too |
| `NotKept` | The draft holds something the call does not name and that could not be kept as it is (`fields`); nothing was changed | Give those fields too, or change the draft in Gmail |
| `NotHandedBack` | The draft could not be read whole, or changed while it was read, so nobody can say what a change would lose; nothing was changed | Read it again, change it in Gmail, or `gmail::drafts::create` |
| `ConflictingChanges` | The changes would add and remove the same label (`label_ids`); nothing was changed | Ask for one or the other |
| `InvalidTime` | A time without its offset, or not a time | Give an ISO 8601 time with its offset |
| `ScheduleNotFound` | No scheduled send or snooze has that id | `gmail::scheduled::list`, `gmail::snoozed::list` |
| `NotOffered` | Google's API does not offer it to a person's own sign-in; `route` names what will. The function already takes the input it will keep | Do it in Gmail for now |

Wide events carry ids, counts and account names, never subjects, text, addresses or file names: a failure's message names the field at fault and leaves what it held in the failure's own fields. Gmail's own refusal reason (`ServiceRefused`) is passed on as Gmail wrote it.

## Permissions

What the reads return is a person's mail and settings, so no read is open to agents without approval. The functions marked **asks** refuse without it by themselves; their `::describe` functions are the lines the person reads, and change nothing. Whether an agent's call of any other write waits is the deployment's gate to say. `gmail::on-config-change` is denied: only the configuration worker runs it. The events' polls are denied. The events have no rule: they are private, so an agent can observe one and never call it. The sweep that wakes scheduled sends and snoozes (the worker's name, then ::workflow::sweep) is registered by `iii-effect-workflow` rather than by a contract here, so `iii-permissions.yaml` cannot name it. Deny it with the [`agent-guard`](https://github.com/JustYannicc/iii-workers/tree/main/workers/agent-guard) worker on the engine: add the line gmail::workflow::sweep (as it is, without quotes) to the `deny` setting of its entry `agent-guard` (`<namespace>-agent-guard` under Compose; the worker's README, "Settings"), keeping the defaults already there. Only cron and the worker's own clocks need to call it.

## Signalbox tools → where

Signalbox's Gmail had 95 tools: 11 written by hand, 84 generated from Google's API. **69 are ported** to a function of their own (the media uploads are the upload endpoint the draft, import and insert functions use above 5 MiB), **13 are covered** by another function (a get by its list, update by patch, trash by modify, `gmail.send` and `messages.send` by drafts or `email::send`), and **13 are planned routes** whose functions refuse with `NotOffered` (permanent deletes are not built yet; delegates, adding, removing and verifying send-as and forwarding addresses, and changing auto-forwarding are open only to an administrator's service account). None is dropped. The pull request lists every tool.
