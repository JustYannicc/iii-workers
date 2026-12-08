# gmail

A person's Gmail as functions on the engine, in Gmail's own terms: its search language across every connected Google account, messages and conversations read as text, labels (archive, read, star, trash are label changes), drafts with send-as addresses and replies kept in their conversation, and filters. Any Google account connected through [`signalbox-connect`](../connect) serves it; the worker holds no token.

Gmail is a service of the Google suite. One Google sign-in serves Gmail, [Google Drive](../google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds.

## Gmail and the `email` worker

iii's stock [`email`](https://github.com/iii-hq/workers/tree/main/email) worker is the layer for mail: a worker that wants to send a message, list a folder or react to new mail uses `email::send`, `email::list`, `email::get` and `email::on-new-mail`, whatever the mailbox. This worker does not repeat those under a Gmail name; it carries what only Gmail has:

| Goes to `email` | Is Gmail's, here |
| --- | --- |
| Sending a message now (`email::send`) | Gmail's search language, across every connected account at once |
| Listing and reading a folder by IMAP uid | Reading a message or a conversation by its Gmail id, as a search answers it |
| Flags and moving between folders | Labels: archive, read, star, trash, a person's own labels, by id or name |
| New mail as it arrives (`email::on-new-mail`, IMAP IDLE) | Drafts: new or a reply kept in its conversation, from a send-as alias; sent now or later |
|  | Filters |

A Gmail account becomes an `email` account on Gmail's own IMAP and SMTP servers (`imap.gmail.com:993`, `smtp.gmail.com:587`). Today that is an [app password](https://support.google.com/accounts/answer/185833) in `email`'s configuration, beside the sign-in connect holds. With connect, the same sign-in will serve both once two things exist, neither of which does yet:

- `email` logs in with an OAuth access token (`AUTHENTICATE XOAUTH2` for IMAP, `XOAUTH2` for SMTP), taking `{ type: "oauth2", username, access_token }` from `auth::get_token` under `email::<account>` (proposed upstream, see `docs/upstream.md`).
- connect answers that call with a fresh access token for the Google account, with the scope `https://mail.google.com/` that Gmail's IMAP and SMTP require. That is a third Gmail scope, the widest one, asked only of accounts that turn mail-by-IMAP on.

## Connect an account

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once (connect's README, "An OAuth app for a suite") and turns on the Gmail API in its Google Cloud project. After that, a person opens `<public_url>/connect`, ticks Gmail under **Google**, presses **Connect Google** and agrees at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"gmail","account":"work"}'   # the link to open
```

Gmail asks Google for two scopes, besides who signed in:

| Scope | For |
| --- | --- |
| `https://www.googleapis.com/auth/gmail.modify` | Reading, labels, trash, drafts, sending a draft, the send-as addresses. Not deleting a message for good, which nothing here does |
| `https://www.googleapis.com/auth/gmail.settings.basic` | Creating and deleting filters |

An account connected before these scopes (with `gmail.readonly`) signs in again.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it. `gmail::messages::search` and `gmail::labels::list` instead ask every connected account with Gmail on, name the account on each result, and list in `missed` the accounts they could not ask.

| Function | Does | Changes |
| --- | --- | --- |
| `gmail::messages::search` | Gmail search across accounts: each message's account, sender, recipients, subject, date, labels, first words |  |
| `gmail::messages::list` | Message ids, newest first, by Gmail search or label, in one account, page by page |  |
| `gmail::messages::get` | One message's sender, recipients, subject, date, labels and first words |  |
| `gmail::messages::read` | One message as text: headers, body, attachments |  |
| `gmail::threads::read` | A whole conversation as text, oldest first |  |
| `gmail::attachments::get` | A text attachment's text; another file's type only |  |
| `gmail::messages::modify` | Archive, read/unread, star, trash, labels on messages (up to 1000) | yes |
| `gmail::threads::modify` | The same on whole conversations (up to 100) | yes |
| `gmail::labels::list` | Labels, with message and unread counts when asked |  |
| `gmail::drafts::create` | A draft: new, or a reply (to all) kept in its conversation; HTML, copies, files, a send-as address | yes |
| `gmail::drafts::list` | Drafts with their recipients, subject and first words |  |
| `gmail::drafts::send` | Sends a draft as it is | yes |
| `gmail::drafts::delete` | Deletes a draft for good | yes |
| `gmail::filters::list` | Filters: what each matches and which labels it changes |  |
| `gmail::filters::create` | A filter that archives, marks read, stars or labels arriving mail | yes |
| `gmail::filters::delete` | Deletes a filter | yes |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter gmail dev
pnpm call gmail::messages::search '{"query":"is:unread newer_than:2d"}'
pnpm call gmail::messages::read '{"account":"work","id":"<id from the search>"}'
```

### Reading

A message's text is its plain-text part; a message with only HTML has it turned into text (paragraphs, lists, line breaks, link targets kept). Every part is decoded from Gmail's base64url and from the character set it names, through nested multiparts. Each message lists its attachments with file name, type, size and the attachment id `gmail::attachments::get` takes. Gmail gives an attachment a new id each time the message is read; every one stays valid.

An attachment's `mime_type` carries the character set its part names (`text/csv; charset=ISO-8859-1`), so `gmail::attachments::get` reads it in that set. It returns a text file (`text/*`, JSON, XML, CSV, YAML) as text. Any other file is not fetched: its bytes cannot travel until connect carries binary answers.

### Drafts, replies and sending

`gmail::drafts::create` builds the message itself (RFC 5322: CRLF line ends, RFC 2047 encoded words for any header beyond ASCII, base64 MIME parts, RFC 2231 file names) and hands it to Gmail as `raw`.

- A reply (`reply_to_message_id`) joins the original's conversation (`threadId`, `In-Reply-To`, `References`), goes to its `Reply-To` or sender (to whom it was sent, when the original is the account's own), comes from the send-as alias the original was sent to, and takes `Re: ` before the original subject unless that already starts with it. `reply_all` adds everyone in the original's To and Cc except the account's own addresses. `to`, `cc` and `from`, when given, are used instead of the ones worked out. A `subject` given instead starts a new conversation: Gmail keeps a reply in its conversation only when the subjects match.
- `from` must be the account's own address or one of its verified send-as aliases in Gmail's settings (`users.settings.sendAs`); anything else is refused with the ones it may use in `allowed`.
- A long name, subject or file name is folded (encoded words, RFC 2231 pieces), so no line of the message passes 78 characters.
- Files come inline as base64. The whole message, encoded, may be at most 5 MiB (5,242,880 bytes), so about 2.7 MiB of files together (each file is base64 inside the message, and the message base64 again): that is what a JSON request to Gmail carries. Larger messages need Gmail's upload endpoint, which connect cannot reach yet (it sends JSON bodies only); a larger message fails with `TooLarge` before anything is sent.

`gmail::drafts::send` sends the draft as it is then. It fails with `DraftNotFound` when the draft is gone, which Gmail answers with 404; every other refusal stays `ServiceRefused` with Gmail's status.

### Sending later

Gmail's API cannot schedule a message, so this worker has no scheduled send; sending later belongs to the automations worker's durable wait, which is not built yet. What it needs from Gmail is here:

1. The person's draft, kept with `gmail::drafts::create`: Gmail holds the message, and the person can still change it in Gmail.
2. A run that waits until the time, then calls `gmail::drafts::send {account, id}`.
3. `DraftNotFound` from that call means the person sent or deleted the draft by hand: the run ends quietly.
4. `ServiceRefused`, `SignInRequired` or `AccountNotFound`: Gmail did not send it and the draft is still there. The run asks the person, in the Inbox, whether to try again or keep the draft.
5. `ServiceUnavailable` or `UnexpectedAnswer`: the answer was lost, and Gmail may have sent it. The run calls `gmail::drafts::send` again: `DraftNotFound` then means it went out (step 3), and anything else goes on as above. Sending a draft consumes it, so a second send never sends twice.

### Changing messages

`gmail::messages::modify` changes labels on up to 1000 messages in one request, then moves each to or out of the trash; `gmail::threads::modify` changes and trashes each conversation in turn. Label names are resolved first, so an unknown one changes nothing (`LabelNotFound`). A failure after that (a 404 for one id, Gmail away) can leave some ids changed: call again, as each change is safe to repeat. Do not add and remove the same label in one call.

### Settings

| Setting | Default | For |
| --- | --- | --- |
| `maxBodyChars` | 20000 | Characters of each message's text, and of a text attachment, returned; longer ones are cut and say `truncated` |
| `searchLimit` | 20 | Messages a search returns from each account when the caller gives no `limit` |

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Gmail is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Gmail answered with an error, such as 404 for an unknown message | Read its `reason` and `status` |
| `UnexpectedAnswer` | Gmail answered with something this worker cannot read; a change may have happened | Look before trying again |
| `InvalidMessage` | A draft could not be written: an address, a file, a `from` that is not the account's | Read its `reason` (the field) and `allowed` |
| `TooLarge` | A draft is over 5 MiB encoded | Send a link instead |
| `DraftNotFound` | The draft was sent or deleted | Nothing left to do |
| `LabelNotFound` | A label named (in `label`) is not the account's; nothing was changed | `gmail::labels::list` |

Wide events carry ids, counts and account names, never subjects, text, addresses or file names: a failure's message names the field at fault and leaves what it held in the failure's own fields. Gmail's own refusal reason (`ServiceRefused`) is passed on as Gmail wrote it.

## Not here, and why

- Sending a message straight away: `email::send` (above). Send now through Gmail with `gmail::drafts::create` and `gmail::drafts::send`.
- Scheduled sending, listing and cancelling scheduled mail: Gmail's API has none; see Sending later.
- Deleting a message for good: needs Gmail's widest scope (`https://mail.google.com/`); the trash empties itself after 30 days.
- A filter that forwards: needs `gmail.settings.sharing` and a verified forwarding address; set it in Gmail. `gmail::filters::list` shows it.
- Attachments beyond text, and messages over 5 MiB: connect carries neither bytes nor uploads yet.
- The rest of Gmail's API (history, watch, settings for IMAP, POP, vacation, delegates, S/MIME, client-side encryption, import and insert): generated, never called; not carried over (no generated-tool importer is planned). Add by hand when wanted.

## Permissions

Reading is a person's mail and every other function changes it, so none is open to agents without approval. A rule may later let an agent read unattended.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Gmail in the Google suite: its address, scopes and who is signed in |
| `src/settings.ts` | What a person can tune |
| `src/contracts.ts`, `src/compose-contracts.ts`, `src/modify-contracts.ts`, `src/filter-contracts.ts` | The functions' contracts and failures |
| `src/google.ts` | Gmail's answers, as Google documents them |
| `src/body.ts` | A message's MIME tree as text and attachments; HTML as text |
| `src/mime.ts` | A message built as RFC 5322 |
| `src/messages.ts`, `src/compose.ts`, `src/drafts.ts`, `src/modify.ts`, `src/labels.ts`, `src/filters.ts` | The handlers |
| `tests/` | The handlers against a stand-in for connect; the message builder and reader on their own |
| `live/fake.ts` | Gmail in memory, for a proof on a local engine (`packages/google-suite`) |
