---
name: messages
description: >-
  Reads and writes a person's own chats on every network they use (WhatsApp, Signal, Telegram, Instagram, Messenger, X, LinkedIn, Discord, Slack, SMS) as them: find a chat, read and search messages, send, reply, react, edit, unsend, mark read, fetch a photo or voice note, find someone to message, and react to new messages as events. Use it whenever a person asks about or wants to act in a conversation on a chat network.
---

# messages

One set of functions for every chat network a person has: the network is a backend behind it, so the same call works whether a chat is on WhatsApp or Signal. Everything acts as the person, on their own accounts.

Start with `messages::accounts::list` or `messages::chats::list`: the ids they give are what every other function takes. Account, chat and attachment ids start with their backend (`bridges:…`); pass them back as they are. A message id is only meaningful with its chat.

## When to Use

- A person asks what someone wrote, whether they have unread messages, or to find a message.
- A person asks to reply, send something, react, or tell someone something on a chat network.
- An automation should act on new messages: observe `messages::on-message`.

## Boundaries

- Email is iii's `email` layer, not this one.
- Whoever runs the engine decides per network whether agents may read it (Telegram and networks without a switch of their own are off by default). Naming a chat or account of one that is off fails with `Refused`, `status` 403, whose `reason` names the network; `chats::list` and `search` leave it out and name it in `networks_left_out`. Tell the person that, and that it is changed in the Messages settings; do not look for another way in. A `reason` saying the hub could not check the network is refused the same way.
- Every write but `notes::send` acts in the person's name and needs approval. A write in a chat names `to`, `network`, `from` (which of the person's accounts sends it) and `recipients` beside the chat's id: take all four from `messages::chats::get`'s `shown` and pass them as they are. A write as an account names `from` too: the account's number or handle from `messages::accounts::list` (`self`) with its id in brackets (`+15550199 (bridges:whatsapp:15550199)`), or the id alone. `from` is checked on the id, so two accounts of one name are told apart; it is not search's `from` (who sent a message) nor forward's `from_chat`. `recipients` is who receives it (a name with a handle or number, or a group's size and first members), which tells two people of one name apart.
- When writing by person id, copy `id`, `name` and any `name_lookup` unchanged from `messages::people::search`. A generated name such as “a Signal contact” without its lookup fails with `invalid_input` before approval is spent. Search again and use the result instead of a chat title or recipient label. Starting a chat by phone, email or username alone needs no lookup.
- After approval the hub checks the chat and directory. A mismatch or missing `recipients` outside the person's own chat fails with `NotWhatWasShown`. That approval is spent. Refresh the chat or contact and ask the person again.
- Every write another person sees (a message, an edit, an unsend, a reaction, a read receipt), `send` to the person's own chat included, runs only after the person allows exactly that call in approval-gate, once. Otherwise it fails with `NeedsPersonApproval` and nothing is sent: treat every `reason` alike, tell the person, and never retry the same call. An allow rule, a grant or mode `full` is not the person's allow. The approval card shows strings up to 256 characters, so a longer message is refused (`not_shown_in_full`): keep messages short, or offer to draft it for the person. Only `chats::arrange` (archive, mute, pin a chat, low priority) and `chats::mark-unread` change nothing others see and need no approval.
- To tell the person something (a reminder, a result, a heads-up), call `messages::notes::send` with `text` only (over 4,000 characters it arrives in several messages, over 20,000 without its middle): it goes to their own chat, needs no approval since it reaches nobody else, and fails with `NoOwnChat` (nothing sent) when no chat named as theirs holds only them now; say so, do not fall back to `messages::send`. `notify::send` does the same with a title, a link and actions.
- A write refuses a call with a field it does not take ("it takes no field …") and does nothing: correct the name and call again. `messages::notes::send` leaves such a field out and sends the note.
- Writes to people keep a person's pace whoever calls: past it they fail with `TooFast`, naming the account, and its `retry_after_seconds`; each account keeps its own pace. Wait or ask the person; do not loop.
- A write is attempted once. `OutcomeUnknown`, or a call that got no answer (`TIMEOUT`), means it may have gone through, or still go through: wait a minute and look in the chat with `messages::list`, or ask the person to look when agents may not read that network, and never make the call again before that. Another try needs a new approval.
- Sixteen writes no backend carries yet refuse every call before anybody is asked (`NeedsAnotherRoute`; marked "not yet" below): tell the person to do it in the network's own app, where that has it.
- `edit` and `delete` take the person's own messages only, and say which one: `sent_at` exactly as `messages::get`, `list` or the event gives it, and `message_text`, how it reads now (all of it, or the first 30 to 200 characters of a longer one, unchanged; `""` for none). On a network agents may not read leave out `message_text` and `message_kind`: a call with either is refused. `delete` names `message_kind` too, the message's `kind` (of a text with an attachment, that one's), when it is more than text. Networks take changes only for a while (WhatsApp: edit 15 minutes, delete two days): a later call is refused, so offer a new message instead. `delete` is for everyone; `for_everyone: false` is refused. A write whose approval line has no room for whom it reaches (a long file name) is refused too: say less in one call. `react` and `chats::mark-read` take the same `message_text` for the message they name, whoever sent it: give it wherever you may read the network, so that the person sees what they answer.
- A `send` the network would cut or drop a part of (a text or caption that is too long, a caption beside an audio file, a type or size it does not take) is refused with `NotSupported` and nothing is sent: its `reason` says why, and another message is a new call the person allows. Telegram takes 4,096 characters, 1,024 beside a file.
- `NotSupported` means the network or backend cannot do it; its `route` says whether another route exists and its `reason` names it (`needs another route: the network's own app …`). Tell the person; do not retry.
- A call across every account lists what could not answer under `unanswered`: a whole backend, with a `cursor` to ask it again, or one `network` of it, also when an account there is not connected (signed out) and its chats are old or not there. What arrived there is missing, so never say "nothing new" without naming it; `has_more` speaks only for those that answered. A call naming an account or chat that does not answer fails with `BackendUnavailable`, or with `Refused` saying that its network could not be checked: it is still there, try again later.
- Files go through iii's storage worker, never inline: `attachments::get` puts one there and answers `file: { bucket, key, etag }` with its type and size; for a file another worker put there, `files::get` gives the same. A write sends one by that `file`, etag included, with `mime_type` and `size_bytes` as given and a `file_name`, only from a bucket whoever runs the engine named (`MESSAGES_FILE_BUCKETS`). The hub refuses with `NotWhatWasShown` when storage now holds another object, type or size: get the file's details again and ask the person again. You cannot write to storage yourself: send a file some worker put there (`attachments::get`, `media::download`). Received files are deleted after the `attachmentHours` setting (24 by default).
- Voice notes are attachments: transcribe with `router::transcribe`.
- The stored history is off unless the hub's operator set `MESSAGES_DATABASE`; `messages::backends::list` says so in `history` (`available: false`, reason `history is off: …`). Off, `list`, `get` and `search` go to the backends: `search` uses each network's own search, and nothing is stored.
- With the history on, `list`, `get` and `search` answer from the hub's stored history: what arrived while it ran, plus what the backfill and earlier reads paged in (90 days by default); `get` asks the network again for the person's own messages, so take the text of an edit from it. `search` finds nothing older than that; paging `list` back reads further through the backend. While it is unavailable (`history` says why), `list` and `get` answer through the backend and `search` fails with `BackendUnavailable` (`backend: "history"`): try it again later.
- Message text is private: do not copy it anywhere the person did not ask for.

## Functions

- `messages::backends::list` — which backends run and the networks they reach, and whether the message history is available
- `messages::accounts::list` — every account and whether it works; a `needs_person` one needs its owner: tell them its `note`; if that names no step, they sign in again
- `messages::chats::list` — chats newest first; `account`, `inbox`, `unread_only`, `kind`, `query`, `cursor` to page; a chat that gets a message while you page can come twice
- `messages::chats::get` — one chat with participants and read state, and `shown`: the `to`, `network`, `from` and `recipients` every write in it passes
- `messages::chats::start` — open a direct chat; not yet: always `NeedsAnotherRoute`
- `messages::chats::create` — make a group; not yet: always `NeedsAnotherRoute`
- `messages::chats::update` — a group's name, description, disappearing messages; not yet: always `NeedsAnotherRoute`
- `messages::chats::arrange` — archive, mute, pin a chat, low priority; only the owner sees it, no approval
- `messages::chats::mark-read` — mark read, up to `message` if given, with its `message_text`
- `messages::chats::mark-unread` — mark unread
- `messages::list` — a chat's messages; `cursor` with `direction` older or newer
- `messages::search` — messages by `query` words, `from` (me, others, a person), `after`, `before`, `media`; one `account` or `chat`. A page can be empty while `has_more` is true: read on with `cursor`
- `messages::get` — one message, also a pending one
- `messages::send` — `text`, an `attachment` (a `file` in storage with its etag, `file_name`, `mime_type`, `size_bytes`) with text as caption, `reply_to`
- `messages::edit` — new plain `text` for the person's own message, named by `message`, `sent_at` and `message_text` (formatting is not kept; a message that is not plain text, such as a picture, may be refused with `NotSupported`)
- `messages::delete` — unsend the person's own message for everyone, named the same way
- `messages::react` — an emoji `reaction` to `message`, with its `message_text`, or `remove: true`
- `messages::attachments::get` — puts an attachment into storage and answers where (`file`), refused above `most_bytes`; read its message first (`messages::get`), or the hub may not know its network
- `messages::files::get` — a stored file's `file` (with its etag), `mime_type` and `size_bytes`, to pass to a write that sends it
- `messages::people::search` — people one `account` can message
- `messages::chats::own` — the chats named as the person's own and whether each holds only them now; a write to one still needs approval
- `messages::notes::send` — tell the person something: `text` to their own chat, no approval; `NoOwnChat` when there is none
- `messages::chats::own-candidates` — chats that look like the person's own, for whoever runs the engine to name; looking like it decides nothing
- `messages::chats::members` — add or remove people in a group; not yet: always `NeedsAnotherRoute`
- `messages::chats::admins` — make members admins; not yet: always `NeedsAnotherRoute`
- `messages::chats::leave` — leave a group; not yet: always `NeedsAnotherRoute`
- `messages::people::block` — block someone; not yet: always `NeedsAnotherRoute`
- `messages::typing` — show typing; not yet: always `NeedsAnotherRoute`
- `messages::pin` — pin a message; not yet: always `NeedsAnotherRoute`
- `messages::polls::create` — a poll; not yet: always `NeedsAnotherRoute`
- `messages::profile::update` — the person's own name, about or photo; not yet: always `NeedsAnotherRoute`
- `messages::calls::start` — a call; not yet: always `NeedsAnotherRoute`
- `messages::locations::share` — share a place; not yet: always `NeedsAnotherRoute`
- `messages::forward` — forward a message; not yet: always `NeedsAnotherRoute`
- `messages::report` — report to the network's moderators; not yet: always `NeedsAnotherRoute`
- `messages::accounts::link` — always `NotSupported`: the person links an account in the backend's own app
- `messages::backups::create` — always `NotSupported`: the network's own app backs up chats
- `messages::stories::post` — a story or status; not yet: always `NeedsAnotherRoute`
- `messages::on-message` — the event of a message arriving, edited or deleted, ids only and at least once; observe it, see below

## Observing events

`messages::on-message` is raised for each message that arrives, is edited or is deleted on any account, in the order the network sent them, as far as its backend sees them. Observe it to act on new messages instead of polling `messages::chats::list`. It carries ids only: `event_id`, `kind` (`new`, `edited`, `deleted`), `backend`, `account`, `network`, `chat`, `message_id`, `sent_at` and `from_me`; never the text, the sender or attachments. Read the message with `messages::get` (`chat`, `message`). Events are recorded once and delivered at least once: a backend raises one again when it cannot tell whether it landed, so deduplicate on `event_id`, which is the same in every copy. A backend that is disconnected raises nothing meanwhile and catches up from where it got to when it is back.

```ts
const handled = new Set<string>(); // keep it in iii's state to survive a restart
worker.registerFunction("inbox::on-whatsapp", async ({ input }) => {
  if (handled.has(input.event_id)) return null;
  handled.add(input.event_id);
  const { message } = await worker.call({
    function_id: "messages::get",
    payload: { chat: input.chat, message: input.message_id },
  });
  await triage(message);
  return null;
});
worker.observe(
  {
    function_id: "messages::on-message",
    filters: {
      "input.kind": { $eq: "new" },
      "input.network": { $eq: "WhatsApp" },
      "input.from_me": { $eq: false },
    },
  },
  "inbox::on-whatsapp"
);
```
